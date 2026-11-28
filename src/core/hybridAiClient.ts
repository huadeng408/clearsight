/**
 * ClearSight `@firebase/ai@3.1.0` Hybrid Runtime Bridge (SPEC-CLEARSIGHT-V2 §3).
 *
 * Platform-neutral core: contains ZERO `firebase/app-check` or web `firebase/auth` imports so
 * Chrome MV3 Side Panel bundles contain zero remote script URLs (`apis.google.com` / `recaptcha`).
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
  type Part,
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
} from './types.ts';
import {
  assertZeroPiiEgress,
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
  ' - TRIPLE_NEGATIVE_ADDON: confusing double/triple-negative checkbox adding fees/renewal when checked; set isRecommendedSafeExit=false.',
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

interface ChromePromptSession {
  prompt: (input: string, options?: Record<string, unknown>) => Promise<string>;
  clone?: () => Promise<ChromePromptSession>;
  destroy?: () => void;
}

interface ChromeLanguageModelGlobal {
  availability?: (opts?: unknown) => Promise<string>;
  create: (opts?: unknown) => Promise<ChromePromptSession>;
}

export function offerToEdgeSummary(offer: OfferPricingContext): EdgeExtractedOfferSummary {
  return {
    currencySymbol: offer.currencySymbol,
    advertisedClaimPrice: offer.introPrice,
    advertisedWindowLabel:
      offer.windowUnit === 'hours' ? `First ${offer.trialDuration}h Window` : `${offer.trialDuration}-Day Trial`,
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
      const hasDoubleNeg = /\b(do not uncheck|prefer not|unless you|opt out|retain)\b/i.test(
        ctrl.visibleText,
      );
      return {
        controlId: ctrl.controlId,
        ifChosenConsequence: 'Keeps recurring add-on or auto-renewal active',
        ifSkippedConsequence: 'Removes pre-selected extra charge ($0 add-on)',
        category: hasDoubleNeg ? 'TRIPLE_NEGATIVE_ADDON' : 'BUNDLED_CONTRACT_LOCK',
        conciseCallout: 'Decoded: Checked adds extra recurring fee',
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
  modelResolver?: () => { primary: string; fallback: string };
}

export class ClearSightHybridClient {
  private readonly ai: AI | null = null;
  private warmNanoRootSession: ChromePromptSession | null = null;
  private readonly inFlightByKey = new Map<string, Promise<EdgeShieldReport>>();
  public readonly repository: FirestoreActuaryRepository;
  private readonly modelResolver: () => { primary: string; fallback: string };

  public constructor(config: HybridClientConfig) {
    if (config.app) {
      this.ai = getAI(config.app, { backend: new GoogleAIBackend() });
    }
    this.repository = new FirestoreActuaryRepository(config.app, config.authUidProvider);
    this.modelResolver =
      config.modelResolver ??
      (() => ({ primary: 'gemini-3.5-flash-lite', fallback: 'gemini-3.8-flash' }));
  }

  private getChromeLanguageModel(): ChromeLanguageModelGlobal | null {
    const g = globalThis as unknown as {
      LanguageModel?: ChromeLanguageModelGlobal;
      ai?: { languageModel?: ChromeLanguageModelGlobal };
    };
    return g.LanguageModel ?? g.ai?.languageModel ?? null;
  }

  private async runWarmLocalNano(
    promptPayload: string,
    fallbackOffer: OfferPricingContext,
  ): Promise<{ controls: EdgeControlVerdictItem[]; extractedOffer: EdgeExtractedOfferSummary } | null> {
    const lm = this.getChromeLanguageModel();
    if (!lm || typeof lm.create !== 'function') return null;

    if (!this.warmNanoRootSession) {
      this.warmNanoRootSession = await lm.create({
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
        initialPrompts: [
          { role: 'system', content: [{ type: 'text', value: EDGE_SHIELD_SYSTEM_PROMPT }] },
        ],
      });
    }

    const session =
      typeof this.warmNanoRootSession.clone === 'function'
        ? await this.warmNanoRootSession.clone()
        : this.warmNanoRootSession;

    try {
      const raw = await session.prompt(promptPayload, {
        responseConstraint: PLAIN_EDGE_JSON_SCHEMA,
        omitResponseConstraintInput: true,
      });
      return parseAndValidateEdgeJson(raw, fallbackOffer);
    } finally {
      if (session !== this.warmNanoRootSession && typeof session.destroy === 'function') {
        session.destroy();
      }
    }
  }

  /**
   * Stage 1: On-Device UI Shield (`PREFER_ON_DEVICE` default + `ONLY_ON_DEVICE` air-gap).
   */
  public async runEdgeUiShield(
    cluster: ControlClusterSnapshot,
    modePref: HybridModePreference = 'prefer_on_device',
  ): Promise<EdgeShieldReport> {
    const compactControls = cluster.controls.map((c) => ({
      controlId: c.controlId,
      role: c.role,
      text: scrubPersonalIdentifiers(c.visibleText).sanitizedText,
      areaRatio: c.areaRatioVsLargest,
      contrast: c.wcagContrastMin,
      checked: c.defaultChecked,
    }));
    const promptPayload = `Offer heading: ${scrubPersonalIdentifiers(cluster.containerHeading).sanitizedText}\nControls:\n${JSON.stringify(compactControls)}`;
    const dedupeKey = `${modePref}:${promptPayload}`;

    const existing = this.inFlightByKey.get(dedupeKey);
    if (existing) return existing;

    const task = (async (): Promise<EdgeShieldReport> => {
      const t0 = performance.now();
      const equalSizeCssBlind = hasEqualSizeConfirmshamingGeometry(cluster.controls);

      // 1. Warm cloned Chrome Gemini Nano session (0 network bytes)
      try {
        const localOut = await this.runWarmLocalNano(promptPayload, cluster.extractedOffer);
        if (localOut) {
          return {
            controls: localOut.controls,
            extractedOffer: localOut.extractedOffer,
            equalSizeCssBlindDetected: equalSizeCssBlind,
            meta: {
              inferenceSource: 'on_device',
              latencyMs: Math.max(1, Math.round(performance.now() - t0)),
              zeroNetworkBytes: true,
              zeroPrivateInputsRead: true,
            },
          };
        }
      } catch {
        this.warmNanoRootSession = null;
      }

      // 2. Official @firebase/ai PREFER_ON_DEVICE / ONLY_IN_CLOUD fallback when modePref === 'prefer_on_device'
      if (modePref === 'prefer_on_device' && this.ai) {
        assertZeroPiiEgress(promptPayload);
        const { primary } = this.modelResolver();
        try {
          const preferModel: GenerativeModel = getGenerativeModel(this.ai, {
            mode: InferenceMode.PREFER_ON_DEVICE,
            onDeviceParams: {
              createOptions: {
                expectedInputs: [{ type: 'text', languages: ['en'] }],
                expectedOutputs: [{ type: 'text', languages: ['en'] }],
                initialPrompts: [
                  { role: 'system', content: [{ type: 'text', value: EDGE_SHIELD_SYSTEM_PROMPT }] },
                ],
              },
              promptOptions: {
                responseConstraint: PLAIN_EDGE_JSON_SCHEMA,
                ...({ omitResponseConstraintInput: true } as Record<string, unknown>),
              },
            },
            inCloudParams: {
              model: primary,
              systemInstruction: EDGE_SHIELD_SYSTEM_PROMPT,
              generationConfig: {
                responseMimeType: 'application/json',
                responseJsonSchema: PLAIN_EDGE_JSON_SCHEMA,
              },
            },
          });
          const res = await preferModel.generateContent(promptPayload);
          const validated = parseAndValidateEdgeJson(res.response.text(), cluster.extractedOffer);
          if (validated) {
            const isLocal = res.response.inferenceSource === InferenceSource.ON_DEVICE;
            return {
              controls: validated.controls,
              extractedOffer: validated.extractedOffer,
              equalSizeCssBlindDetected: equalSizeCssBlind,
              meta: {
                inferenceSource: isLocal ? 'on_device' : 'in_cloud',
                latencyMs: Math.max(1, Math.round(performance.now() - t0)),
                zeroNetworkBytes: isLocal,
                zeroPrivateInputsRead: true,
              },
            };
          }
        } catch {
          // If Chrome's local Nano crashed with NotSupportedError inside PREFER_ON_DEVICE, retry pure cloud
          try {
            const cloudModel: GenerativeModel = getGenerativeModel(this.ai, {
              mode: InferenceMode.ONLY_IN_CLOUD,
              inCloudParams: {
                model: primary,
                systemInstruction: EDGE_SHIELD_SYSTEM_PROMPT,
                generationConfig: {
                  responseMimeType: 'application/json',
                  responseJsonSchema: PLAIN_EDGE_JSON_SCHEMA,
                },
              },
            });
            const res = await cloudModel.generateContent(promptPayload);
            const validated = parseAndValidateEdgeJson(res.response.text(), cluster.extractedOffer);
            if (validated) {
              return {
                controls: validated.controls,
                extractedOffer: validated.extractedOffer,
                equalSizeCssBlindDetected: equalSizeCssBlind,
                meta: {
                  inferenceSource: 'in_cloud',
                  latencyMs: Math.max(1, Math.round(performance.now() - t0)),
                  zeroNetworkBytes: false,
                  zeroPrivateInputsRead: true,
                },
              };
            }
          } catch {
            // Offline fallback below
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
   * Supports 4-tier Terms acquisition: inline text, cross-origin HTML `inlineData`, scrubbed PDF `inlineData`, and `urlContext`.
   */
  public async runCloudContractActuary(params: {
    offer: OfferPricingContext;
    rawTermsText: string;
    externalTermsUrl?: string | null;
    pdfBase64NoPrefix?: string | null;
    htmlBase64NoPrefix?: string | null;
    forceFreshCloud?: boolean;
  }): Promise<CloudContractActuaryReport> {
    const {
      offer,
      rawTermsText,
      externalTermsUrl,
      pdfBase64NoPrefix,
      htmlBase64NoPrefix,
      forceFreshCloud,
    } = params;

    const scrubbedText = scrubPersonalIdentifiers(rawTermsText);
    let combinedScrubbedTerms = scrubbedText.sanitizedText;
    const allRedactedSpans = [...scrubbedText.redactedSpans];
    let safePdfInlineBase64: string | null = null;

    if (pdfBase64NoPrefix) {
      const pdfAudit = inspectAndScrubPdfPayload(pdfBase64NoPrefix);
      allRedactedSpans.push(...pdfAudit.redactedSpans);
      if (pdfAudit.allowRawPdfInlineData) {
        safePdfInlineBase64 = pdfBase64NoPrefix;
      } else {
        combinedScrubbedTerms = `${combinedScrubbedTerms}\n${pdfAudit.scrubbedExtractedText}`.trim();
      }
    }

    const fullBinaryDigest = pdfBase64NoPrefix
      ? await sha256Hex(`pdf:${pdfBase64NoPrefix}`)
      : htmlBase64NoPrefix
        ? await sha256Hex(`html:${htmlBase64NoPrefix}`)
        : '';

    const keyBasis = fullBinaryDigest
      ? `${fullBinaryDigest}:${combinedScrubbedTerms}`
      : combinedScrubbedTerms || externalTermsUrl || 'empty';
    const cacheKey = await computeCompositeActuaryKey(keyBasis, offer);

    if (!forceFreshCloud) {
      const cached = await this.repository.getCachedActuaryReport(cacheKey);
      if (cached) return cached;
    }

    if (!this.ai) {
      throw new Error('Firebase AI Logic is not configured; check VITE_FIREBASE_* keys.');
    }

    const promptText = buildCloudActuaryPrompt(offer, combinedScrubbedTerms, externalTermsUrl);
    assertZeroPiiEgress(promptText, allRedactedSpans);

    const tools = externalTermsUrl
      ? [{ urlContext: {} }, { codeExecution: {} }]
      : [{ codeExecution: {} }];

    const requestParts: Array<string | Part> = [promptText];
    if (safePdfInlineBase64) {
      requestParts.push({
        type: 'inlineData',
        inlineData: {
          mimeType: 'application/pdf',
          data: safePdfInlineBase64,
        },
      });
    } else if (htmlBase64NoPrefix) {
      requestParts.push({
        type: 'inlineData',
        inlineData: {
          mimeType: 'text/html',
          data: htmlBase64NoPrefix,
        },
      });
    }

    const { primary, fallback } = this.modelResolver();

    const invokeWithModel = async (modelName: string): Promise<CloudContractActuaryReport> => {
      const t0 = performance.now();
      const model = getGenerativeModel(this.ai!, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: modelName,
          tools,
        },
      });
      const result = await model.generateContent(requestParts);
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

    void this.repository.saveVerifiedActuaryReport(verifiedReport);
    return verifiedReport;
  }
}
