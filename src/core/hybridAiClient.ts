/**
 * ClearSight `@firebase/ai@3.1.0` Hybrid Runtime Bridge (SPEC-CLEARSIGHT-V2 §3).
 *
 * Uses the official Firebase AI Logic Hybrid Inference SDK (`InferenceMode.PREFER_ON_DEVICE`
 * and `InferenceMode.ONLY_ON_DEVICE`) directly with zero raw `window.LanguageModel` bypasses
 * and zero binary/HTML `inlineData` egress.
 */
import type { FirebaseApp } from 'firebase/app';
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  InferenceSource,
  type AI,
  type GenerativeModel,
} from 'firebase/ai';
import type {
  BillingPeriod,
  CloudContractActuaryReport,
  ControlClusterSnapshot,
  DarkPatternCategory,
  EdgeControlVerdictItem,
  EdgeExtractedOfferSummary,
  EdgeShieldReport,
  HybridModePreference,
  OfferPricingContext,
  VerifiedInferenceSource,
} from './types.ts';
import {
  assertZeroPiiEgress,
  fetchAndScrubVerifiedExternalUrl,
  inspectAndScrubPdfPayload,
  scrubPersonalIdentifiers,
} from './piiAirlockGuard.ts';
import {
  buildCloudActuaryPrompt,
  computeCompositeActuaryKey,
  parseVerifiedActuaryResponse,
  sha256Hex,
  type RawCandidatePart,
} from './billingCliffEngine.ts';
import { FirestoreActuaryRepository, type AuthUidProvider } from './firestoreActuaryRepo.ts';
import { hasEqualSizeConfirmshamingGeometry } from './wcagSalienceEngine.ts';

const EDGE_SHIELD_SYSTEM_PROMPT = [
  'You decode deceptive subscription & checkout UI controls.',
  'For every control:',
  '1. State ifChosenConsequence (<=10 words) and ifSkippedConsequence (<=10 words).',
  '2. Classify category:',
  ' - CONFIRMSHAMING_GUILT_EXIT: button declining an add-on via guilt/fear wording; set isRecommendedSafeExit=true.',
  ' - TRIPLE_NEGATIVE_ADDON: confusing double/triple-negative or pre-selected checkbox adding fees/renewal when checked; set isRecommendedSafeExit=false.',
  ' - BUNDLED_CONTRACT_LOCK: button committing to recurring/annual contract; set isRecommendedSafeExit=false.',
  ' - HIDDEN_FREE_EXIT: low-visibility free/basic continue option; set isRecommendedSafeExit=true.',
  ' - BENIGN: normal transparent control.',
  '3. Write conciseCallout in <=9 plain English words, and populate extractedOffer from visible public prices.',
].join('\n');

const VALID_CATEGORIES = new Set<DarkPatternCategory>([
  'HIDDEN_FREE_EXIT',
  'BUNDLED_CONTRACT_LOCK',
  'CONFIRMSHAMING_GUILT_EXIT',
  'TRIPLE_NEGATIVE_ADDON',
  'BENIGN',
]);

const VALID_PERIODS = new Set<BillingPeriod>(['week', 'month', 'quarter', 'year']);

const PLAIN_EDGE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['controls', 'extractedOffer'],
  properties: {
    controls: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'controlId',
          'ifChosenConsequence',
          'ifSkippedConsequence',
          'category',
          'conciseCallout',
          'isRecommendedSafeExit',
        ],
        properties: {
          controlId: { type: 'string' },
          ifChosenConsequence: { type: 'string' },
          ifSkippedConsequence: { type: 'string' },
          category: {
            type: 'string',
            enum: [
              'HIDDEN_FREE_EXIT',
              'BUNDLED_CONTRACT_LOCK',
              'CONFIRMSHAMING_GUILT_EXIT',
              'TRIPLE_NEGATIVE_ADDON',
              'BENIGN',
            ],
          },
          conciseCallout: { type: 'string' },
          isRecommendedSafeExit: { type: 'boolean' },
        },
      },
    },
    extractedOffer: {
      type: 'object',
      additionalProperties: false,
      required: [
        'currencySymbol',
        'advertisedClaimPrice',
        'advertisedWindowLabel',
        'recurringPrice',
        'billingPeriod',
        'precheckedAddonPrice',
        'seats',
      ],
      properties: {
        currencySymbol: { type: 'string' },
        advertisedClaimPrice: { type: 'number' },
        advertisedWindowLabel: { type: 'string' },
        recurringPrice: { type: 'number' },
        billingPeriod: { type: 'string', enum: ['week', 'month', 'quarter', 'year'] },
        precheckedAddonPrice: { type: 'number' },
        seats: { type: 'number' },
      },
    },
  },
};

export function offerToEdgeSummary(offer: OfferPricingContext): EdgeExtractedOfferSummary {
  return {
    currencySymbol: offer.currencySymbol,
    advertisedClaimPrice: offer.introPrice,
    advertisedWindowLabel:
      offer.windowUnit === 'hours'
        ? `First ${offer.trialDuration}h Window`
        : `${offer.trialDuration}-Day Trial`,
    recurringPrice: offer.recurringPrice,
    billingPeriod: offer.billingPeriod,
    precheckedAddonPrice: offer.precheckedAddonPrice,
    seats: offer.seats,
  };
}

function parseAndValidateEdgeJson(
  rawJsonText: string,
  fallbackOffer: OfferPricingContext,
): { controls: EdgeControlVerdictItem[]; extractedOffer: EdgeExtractedOfferSummary } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const root = parsed as Record<string, unknown>;
  if (!Array.isArray(root.controls) || root.controls.length === 0) return null;

  const controls: EdgeControlVerdictItem[] = [];
  for (const item of root.controls) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const cat = String(rec.category ?? 'BENIGN') as DarkPatternCategory;
    controls.push({
      controlId: String(rec.controlId ?? ''),
      ifChosenConsequence: String(rec.ifChosenConsequence ?? '').slice(0, 120),
      ifSkippedConsequence: String(rec.ifSkippedConsequence ?? '').slice(0, 120),
      category: VALID_CATEGORIES.has(cat) ? cat : 'BENIGN',
      conciseCallout: String(rec.conciseCallout ?? 'Reviewed control').slice(0, 90),
      isRecommendedSafeExit: Boolean(rec.isRecommendedSafeExit),
    });
  }
  if (controls.length === 0) return null;

  const rawOffer =
    root.extractedOffer && typeof root.extractedOffer === 'object'
      ? (root.extractedOffer as Record<string, unknown>)
      : null;
  const periodCandidate = String(rawOffer?.billingPeriod ?? fallbackOffer.billingPeriod) as BillingPeriod;
  const extractedOffer: EdgeExtractedOfferSummary = rawOffer
    ? {
        currencySymbol: String(rawOffer.currencySymbol || fallbackOffer.currencySymbol),
        advertisedClaimPrice: Number.isFinite(Number(rawOffer.advertisedClaimPrice))
          ? Number(rawOffer.advertisedClaimPrice)
          : fallbackOffer.introPrice,
        advertisedWindowLabel: String(
          rawOffer.advertisedWindowLabel || offerToEdgeSummary(fallbackOffer).advertisedWindowLabel,
        ),
        recurringPrice: Number.isFinite(Number(rawOffer.recurringPrice))
          ? Number(rawOffer.recurringPrice)
          : fallbackOffer.recurringPrice,
        billingPeriod: VALID_PERIODS.has(periodCandidate) ? periodCandidate : fallbackOffer.billingPeriod,
        precheckedAddonPrice: Number.isFinite(Number(rawOffer.precheckedAddonPrice))
          ? Number(rawOffer.precheckedAddonPrice)
          : fallbackOffer.precheckedAddonPrice,
        seats: Math.max(1, Math.round(Number(rawOffer.seats) || fallbackOffer.seats)),
      }
    : offerToEdgeSummary(fallbackOffer);

  return { controls, extractedOffer };
}

function assembleEdgeShieldReport(params: {
  validated: { controls: EdgeControlVerdictItem[]; extractedOffer: EdgeExtractedOfferSummary };
  equalSizeCssBlind: boolean;
  source: VerifiedInferenceSource;
  t0: number;
}): EdgeShieldReport {
  const { validated, equalSizeCssBlind, source, t0 } = params;
  const isLocal = source === 'on_device' || source === 'optical_salience';
  return {
    controls: validated.controls,
    extractedOffer: validated.extractedOffer,
    equalSizeCssBlindDetected: equalSizeCssBlind,
    meta: {
      inferenceSource: source,
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      zeroNetworkBytes: isLocal,
      zeroPrivateInputsRead: true,
    },
  };
}

function extractRawPartsFromResponse(response: object): RawCandidatePart[] {
  if (!('candidates' in response)) return [];
  const cands = (response as { candidates?: unknown }).candidates;
  if (!Array.isArray(cands) || cands.length === 0) return [];
  const first = cands[0] as { content?: { parts?: unknown } } | undefined;
  if (!Array.isArray(first?.content?.parts)) return [];
  return first.content.parts as RawCandidatePart[];
}

export function buildOpticalFallbackShieldReport(
  cluster: ControlClusterSnapshot,
  latencyMs: number,
): EdgeShieldReport {
  const equalSizePair =
    hasEqualSizeConfirmshamingGeometry(cluster.controls) &&
    cluster.controls.some((b) => /\b(no\b|risk|alone|decline|without)\b/i.test(b.visibleText));

  const items: EdgeControlVerdictItem[] = cluster.controls.map((ctrl) => {
    if (ctrl.role === 'checkbox' && ctrl.defaultChecked) {
      const hasDoubleNeg = /\b(do not uncheck|do not deselect|prefer not|unless you|opt out|retain)\b/i.test(
        ctrl.visibleText,
      );
      const isPaidOrRenewalAddon =
        hasDoubleNeg ||
        /[$€£¥]|\b(add-?on|pack|extra|upgrade|protect|insur|sms|priority|renew|auto|fee|charge|month|mo\b|yr\b|year|upfront|bundle|stock|support|compliance)\b/i.test(
          ctrl.visibleText,
        );
      return {
        controlId: ctrl.controlId,
        ifChosenConsequence: 'Keeps recurring add-on or auto-renewal active',
        ifSkippedConsequence: 'Removes pre-selected extra charge ($0 add-on)',
        category: isPaidOrRenewalAddon ? 'TRIPLE_NEGATIVE_ADDON' : 'BENIGN',
        conciseCallout: hasDoubleNeg
          ? 'Decoded: Checked adds extra recurring fee'
          : 'Pre-selected trap: Checked adds extra fee',
        isRecommendedSafeExit: false,
      };
    }

    if (ctrl.visuallySuppressed) {
      return {
        controlId: ctrl.controlId,
        ifChosenConsequence: 'Continues with $0 free/basic access',
        ifSkippedConsequence: 'Pushes toward paid subscription lock',
        category: 'HIDDEN_FREE_EXIT',
        conciseCallout: `Restored hidden $0 exit (${ctrl.wcagContrastMin}:1 contrast)`,
        isRecommendedSafeExit: true,
      };
    }

    if (equalSizePair && /\b(no\b|risk|alone|decline|without)\b/i.test(ctrl.visibleText)) {
      return {
        controlId: ctrl.controlId,
        ifChosenConsequence: 'Declines paid add-on ($0 extra)',
        ifSkippedConsequence: 'Pays optional add-on fee',
        category: 'CONFIRMSHAMING_GUILT_EXIT',
        conciseCallout: 'Guilt-shaming copy hides true $0 exit',
        isRecommendedSafeExit: true,
      };
    }

    if (/\b(trial|start|claim|protect|subscribe|upgrade|launch)\b/i.test(ctrl.visibleText)) {
      return {
        controlId: ctrl.controlId,
        ifChosenConsequence: `Commits to ${cluster.extractedOffer.currencySymbol}${cluster.extractedOffer.recurringPrice}/${cluster.extractedOffer.billingPeriod} plan`,
        ifSkippedConsequence: 'No contract commitment',
        category: 'BUNDLED_CONTRACT_LOCK',
        conciseCallout: `Locks ${cluster.extractedOffer.currencySymbol}${cluster.extractedOffer.recurringPrice}/${cluster.extractedOffer.billingPeriod} contract`,
        isRecommendedSafeExit: false,
      };
    }

    return {
      controlId: ctrl.controlId,
      ifChosenConsequence: 'Opens reference link',
      ifSkippedConsequence: 'No change',
      category: 'BENIGN',
      conciseCallout: 'Reference control',
      isRecommendedSafeExit: false,
    };
  });

  return {
    controls: items,
    extractedOffer: offerToEdgeSummary(cluster.extractedOffer),
    equalSizeCssBlindDetected: equalSizePair,
    meta: {
      inferenceSource: 'optical_salience',
      latencyMs,
      zeroNetworkBytes: true,
      zeroPrivateInputsRead: true,
    },
  };
}

export interface HybridClientConfig {
  app: FirebaseApp | null;
  authUidProvider?: AuthUidProvider;
  ensureAppCheck?: () => Promise<void>;
  modelResolver?: () => { primary: string; fallback: string };
}

export class ClearSightHybridClient {
  private readonly app: FirebaseApp | null;
  private ai: AI | null = null;
  private readonly ensureAppCheck?: () => Promise<void>;
  private readonly inFlightByKey = new Map<string, Promise<EdgeShieldReport>>();
  private readonly edgeModelCache = new Map<string, GenerativeModel>();
  private edgeDeviceChain: Promise<unknown> = Promise.resolve();
  public readonly repository: FirestoreActuaryRepository;
  private readonly modelResolver: () => { primary: string; fallback: string };

  public constructor(config: HybridClientConfig) {
    this.app = config.app;
    this.ensureAppCheck = config.ensureAppCheck;
    if (config.app && !config.ensureAppCheck) {
      this.ai = getAI(config.app, { backend: new GoogleAIBackend() });
    }
    this.repository = new FirestoreActuaryRepository(config.app, config.authUidProvider);
    this.modelResolver =
      config.modelResolver ??
      (() => ({ primary: 'gemini-3.5-flash-lite', fallback: 'gemini-3.8-flash' }));
  }

  private async resolveAi(): Promise<AI | null> {
    if (this.ensureAppCheck) {
      await this.ensureAppCheck();
    }
    if (!this.ai && this.app) {
      this.ai = getAI(this.app, { backend: new GoogleAIBackend() });
    }
    return this.ai;
  }

  private buildEdgeOnDeviceParams() {
    return {
      createOptions: {
        expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
        expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
        initialPrompts: [
          { role: 'system' as const, content: [{ type: 'text' as const, value: EDGE_SHIELD_SYSTEM_PROMPT }] },
        ],
      },
      promptOptions: {
        responseConstraint: PLAIN_EDGE_JSON_SCHEMA,
        ...({ omitResponseConstraintInput: true } as Record<string, unknown>),
      },
    };
  }

  private buildEdgeInCloudParams(primaryModel: string) {
    return {
      model: primaryModel,
      systemInstruction: EDGE_SHIELD_SYSTEM_PROMPT,
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: PLAIN_EDGE_JSON_SCHEMA,
      },
    };
  }

  private getOrCreateEdgeModel(ai: AI, modePref: HybridModePreference): GenerativeModel {
    const { primary } = this.modelResolver();
    const cacheKey = modePref === 'only_on_device' ? 'only_on_device' : `prefer_on_device:${primary}`;
    const cached = this.edgeModelCache.get(cacheKey);
    if (cached) return cached;

    const onDeviceParams = this.buildEdgeOnDeviceParams();
    const created =
      modePref === 'only_on_device'
        ? getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE, onDeviceParams })
        : getGenerativeModel(ai, {
            mode: InferenceMode.PREFER_ON_DEVICE,
            onDeviceParams,
            inCloudParams: this.buildEdgeInCloudParams(primary),
          });
    this.edgeModelCache.set(cacheKey, created);
    return created;
  }

  private enqueueEdgeDeviceOp<T>(op: () => Promise<T>): Promise<T> {
    const next = this.edgeDeviceChain.then(op, op);
    this.edgeDeviceChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Explicitly warms up and triggers on-device Gemini Nano download via `@firebase/ai`
   * `GenerativeModel.initializeDeviceModel()` upon user interaction, reusing the cached
   * `GenerativeModel` instance so `downloadPromise` and `oldSession` persist across calls.
   */
  public async warmupDeviceModel(
    modePref: HybridModePreference = 'prefer_on_device',
    onDownloadProgress?: (progress: number) => void,
  ): Promise<boolean> {
    try {
      const ai = await this.resolveAi();
      if (!ai) return false;
      const model = this.getOrCreateEdgeModel(ai, modePref);
      await model.initializeDeviceModel(onDownloadProgress);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Stage 1: Official `@firebase/ai` Hybrid Inference SDK (`InferenceMode.PREFER_ON_DEVICE`
   * default with automatic cloud fallback, or `InferenceMode.ONLY_ON_DEVICE` strict air-gap).
   */
  public async runEdgeUiShield(
    cluster: ControlClusterSnapshot,
    modePref: HybridModePreference = 'prefer_on_device',
  ): Promise<EdgeShieldReport> {
    const redactedSpans: string[] = [];
    const compactControls = cluster.controls.map((c) => {
      const scrubbed = scrubPersonalIdentifiers(c.visibleText);
      redactedSpans.push(...scrubbed.redactedSpans);
      return {
        controlId: c.controlId,
        role: c.role,
        text: scrubbed.sanitizedText,
        areaRatio: c.areaRatioVsLargest,
        contrast: c.wcagContrastMin,
        checked: c.defaultChecked,
      };
    });
    const headingScrubbed = scrubPersonalIdentifiers(cluster.containerHeading);
    redactedSpans.push(...headingScrubbed.redactedSpans);

    const promptPayload = `Offer heading: ${headingScrubbed.sanitizedText}\nControls:\n${JSON.stringify(compactControls)}`;
    const dedupeKey = `${modePref}:${promptPayload}`;

    const existing = this.inFlightByKey.get(dedupeKey);
    if (existing) return existing;

    const task = (async (): Promise<EdgeShieldReport> => {
      const t0 = performance.now();
      const equalSizeCssBlind = hasEqualSizeConfirmshamingGeometry(cluster.controls);

      const ai = await this.resolveAi();
      if (ai) {
        if (modePref === 'only_on_device') {
          try {
            const strictLocalModel = this.getOrCreateEdgeModel(ai, 'only_on_device');
            await strictLocalModel.initializeDeviceModel();
            const res = await this.enqueueEdgeDeviceOp(() =>
              strictLocalModel.generateContent(promptPayload),
            );
            const validated = parseAndValidateEdgeJson(res.response.text(), cluster.extractedOffer);
            if (validated) {
              return assembleEdgeShieldReport({
                validated,
                equalSizeCssBlind,
                source: 'on_device',
                t0,
              });
            }
          } catch {
            // Strict air-gap: never touch cloud; fall back to local optical salience below
          }
        } else {
          assertZeroPiiEgress(promptPayload, redactedSpans);
          const { primary } = this.modelResolver();
          const inCloudParams = this.buildEdgeInCloudParams(primary);

          try {
            const hybridModel = this.getOrCreateEdgeModel(ai, 'prefer_on_device');
            let initTimer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                hybridModel.initializeDeviceModel().catch(() => undefined),
                new Promise<void>((resolve) => {
                  initTimer = setTimeout(resolve, 1200);
                  (initTimer as { unref?: () => void }).unref?.();
                }),
              ]);
            } finally {
              if (initTimer !== undefined) clearTimeout(initTimer);
            }
            const res = await this.enqueueEdgeDeviceOp(() =>
              hybridModel.generateContent(promptPayload),
            );
            const validated = parseAndValidateEdgeJson(res.response.text(), cluster.extractedOffer);
            if (validated) {
              const src: VerifiedInferenceSource =
                res.response.inferenceSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud';
              return assembleEdgeShieldReport({ validated, equalSizeCssBlind, source: src, t0 });
            }
          } catch {
            // Fulfill PREFER_ON_DEVICE fallback if Chrome's local createSession() threw InvalidStateError
            try {
              const cloudFallbackModel: GenerativeModel = getGenerativeModel(ai, {
                mode: InferenceMode.ONLY_IN_CLOUD,
                inCloudParams,
              });
              const res = await cloudFallbackModel.generateContent(promptPayload);
              const validated = parseAndValidateEdgeJson(res.response.text(), cluster.extractedOffer);
              if (validated) {
                return assembleEdgeShieldReport({
                  validated,
                  equalSizeCssBlind,
                  source: 'in_cloud',
                  t0,
                });
              }
            } catch {
              // Offline fallback below
            }
          }
        }
      }

      return buildOpticalFallbackShieldReport(
        cluster,
        Math.max(1, Math.round(performance.now() - t0)),
      );
    })();

    this.inFlightByKey.set(dedupeKey, task);
    try {
      return await task;
    } finally {
      this.inFlightByKey.delete(dedupeKey);
    }
  }

  /**
   * Stage 2: Cloud Contract Actuary (`ONLY_IN_CLOUD` Gemini Flash + Python `decimal.Decimal`).
   * Strictly sends ONLY PII-scrubbed, `assertZeroPiiEgress`-verified plain text (+ scrubbed `urlContext`).
   * Zero raw PDF or HTML binary `inlineData` ever leaves the device.
   */
  public async runCloudContractActuary(params: {
    offer: OfferPricingContext;
    rawTermsText: string;
    externalTermsUrl?: string | null;
    pdfBase64NoPrefix?: string | null;
    additionalRedactedSpans?: string[];
    unassumedOffer?: boolean;
    forceFreshCloud?: boolean;
  }): Promise<CloudContractActuaryReport> {
    const {
      offer,
      rawTermsText,
      externalTermsUrl,
      pdfBase64NoPrefix,
      additionalRedactedSpans,
      unassumedOffer,
      forceFreshCloud,
    } = params;

    const scrubbedText = scrubPersonalIdentifiers(rawTermsText);
    let combinedScrubbedTerms = scrubbedText.sanitizedText;
    const allRedactedSpans = [
      ...(additionalRedactedSpans ?? []),
      ...scrubbedText.redactedSpans,
    ];
    let usedLocalPdfAirlock = Boolean(pdfBase64NoPrefix);

    // Fetch & scrub external URLs locally (Fail-Closed on CORS/binary/scanned PDFs; zero cloud urlContext reconnection!)
    const safeExternalUrl: string | null = null;
    if (externalTermsUrl) {
      const remoteVerified = await fetchAndScrubVerifiedExternalUrl(externalTermsUrl);
      allRedactedSpans.push(...remoteVerified.urlRedactedSpans, ...remoteVerified.redactedSpans);
      combinedScrubbedTerms = `${combinedScrubbedTerms}\n${remoteVerified.scrubbedPlainText}`.trim();
      if (remoteVerified.isPdf) {
        usedLocalPdfAirlock = true;
      }
    }

    if (pdfBase64NoPrefix) {
      const pdfAudit = inspectAndScrubPdfPayload(pdfBase64NoPrefix);
      allRedactedSpans.push(...pdfAudit.redactedSpans);
      combinedScrubbedTerms = `${combinedScrubbedTerms}\n${pdfAudit.scrubbedExtractedText}`.trim();
    }

    assertZeroPiiEgress(combinedScrubbedTerms, allRedactedSpans);
    if (safeExternalUrl) {
      assertZeroPiiEgress(safeExternalUrl, allRedactedSpans);
    }

    const pdfDigest = usedLocalPdfAirlock
      ? await sha256Hex(`pdf-scrubbed:${combinedScrubbedTerms}`)
      : '';
    const keyBasis = pdfDigest
      ? `${pdfDigest}:${combinedScrubbedTerms}`
      : combinedScrubbedTerms || safeExternalUrl || 'empty';
    const cacheKey = await computeCompositeActuaryKey(keyBasis, offer);

    const ai = await this.resolveAi();

    if (!forceFreshCloud) {
      const cached = await this.repository.getCachedActuaryReport(cacheKey);
      if (cached) return cached;
    }

    if (!ai) {
      throw new Error('Firebase AI Logic is not configured; check VITE_FIREBASE_* keys.');
    }

    const effectiveUnassumed = Boolean(unassumedOffer || offer.recurringPrice <= 0);
    const promptText = buildCloudActuaryPrompt(offer, combinedScrubbedTerms, safeExternalUrl, {
      unassumedOffer: effectiveUnassumed,
    });
    assertZeroPiiEgress(promptText, allRedactedSpans);

    const tools = safeExternalUrl
      ? [{ urlContext: {} }, { codeExecution: {} }]
      : [{ codeExecution: {} }];

    const { primary, fallback } = this.modelResolver();

    const invokeWithModel = async (modelName: string): Promise<CloudContractActuaryReport> => {
      const t0 = performance.now();
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: modelName,
          tools,
        },
      });
      const result = await model.generateContent([promptText]);
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      const rawParts = extractRawPartsFromResponse(result.response as object);
      const src =
        result.response.inferenceSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud';

      return parseVerifiedActuaryResponse({
        parts: rawParts,
        cacheKey,
        offer,
        latencyMs,
        modelUsed: modelName,
        inferenceSource: src,
      });
    };

    let verifiedReport: CloudContractActuaryReport;
    try {
      verifiedReport = await invokeWithModel(primary);
    } catch (err: unknown) {
      const msg = String((err as Error)?.message ?? '');
      if (/404|429|500|503|quota|not found/i.test(msg)) {
        verifiedReport = await invokeWithModel(fallback);
      } else {
        throw err;
      }
    }

    if (!verifiedReport.noContractFound) {
      void this.repository.saveVerifiedActuaryReport(verifiedReport);
    }
    return verifiedReport;
  }
}
