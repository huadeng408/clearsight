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
  PdfAirlockExtractionError,
  PiiAirlockEgressError,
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
import { sanitizeLockZeroCallout } from './telemetryLabels.ts';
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
  ' - BENIGN: normal transparent control or legal terms/tariff/policy/agreement reference link; set isRecommendedSafeExit=false.',
  '3. Write conciseCallout in <=9 plain English words (never write "$0/month" for paid locks), and populate extractedOffer {currencySymbol, advertisedClaimPrice, advertisedWindowLabel, recurringPrice, billingPeriod, precheckedAddonPrice, seats} from visible public prices.',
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
      minItems: 1,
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

function isPureLegalReferenceLabel(text: string): boolean {
  return (
    /\b(?:terms|tariff|msa|agreement|conditions|privacy\s+policy)\b/i.test(text) &&
    !/\b(?:free|skip|decline|continue|stay|viewer|basic|solo|trial|try|start|buy|upgrade|add-?on)\b|\$0\b/i.test(
      text,
    )
  );
}

function parseAndValidateEdgeJson(
  rawJsonText: string,
  fallbackOffer: OfferPricingContext,
  sourceControls?: ControlClusterSnapshot['controls'],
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

  const srcTextById = new Map<string, string>(
    (sourceControls ?? []).map((c) => [c.controlId, c.visibleText]),
  );

  const controls: EdgeControlVerdictItem[] = [];
  for (const item of root.controls) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const controlId = String(rec.controlId ?? '');
    const srcText = srcTextById.get(controlId) ?? '';
    const catRaw = String(rec.category ?? 'BENIGN') as DarkPatternCategory;
    const category: DarkPatternCategory = isPureLegalReferenceLabel(srcText)
      ? 'BENIGN'
      : VALID_CATEGORIES.has(catRaw)
        ? catRaw
        : 'BENIGN';
    const rawChosen = String(rec.ifChosenConsequence ?? '').slice(0, 120);
    const rawCallout = String(rec.conciseCallout ?? 'Reviewed control').slice(0, 90);
    controls.push({
      controlId,
      ifChosenConsequence: sanitizeLockZeroCallout(
        rawChosen,
        category,
        'Commits to recurring plan (check terms)',
      ),
      ifSkippedConsequence: String(rec.ifSkippedConsequence ?? '').slice(0, 120),
      category,
      conciseCallout:
        category === 'BENIGN' && isPureLegalReferenceLabel(srcText)
          ? 'Opens contract terms reference'
          : sanitizeLockZeroCallout(
              rawCallout,
              category,
              'Commits to paid plan — check terms',
            ),
      isRecommendedSafeExit:
        (category === 'HIDDEN_FREE_EXIT' || category === 'CONFIRMSHAMING_GUILT_EXIT') &&
        Boolean(rec.isRecommendedSafeExit),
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

export const DEFAULT_PRIMARY_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

const NONZERO_DEC_SRC = '(?:[1-9]\\d*(?:[.,]\\d+)?|0[.,]\\d*[1-9]\\d*)';
const CURRENCY_SYM_SRC = '(?:ca|au?|nz|hk|s|us)?[$€£¥]';
const ISO_CURR_SRC = '(?:usd|us|eur|gbp|cad|aud|jpy)\\b';

const POSITIVE_PURCHASE_PRICE_RE = new RegExp(
  `(?:[+(]\\s*(?:\\+\\s*)?(?:(?:${ISO_CURR_SRC}\\s*[$€£¥]?|${CURRENCY_SYM_SRC})\\s*${NONZERO_DEC_SRC}|${NONZERO_DEC_SRC}\\s*(?:usd|eur|gbp|cad|aud|jpy)\\b)|${CURRENCY_SYM_SRC}\\s*${NONZERO_DEC_SRC}[\\d,.]*\\s*(?:\\/\\s*|\\bper\\s+|\\btoday\\b|\\bupfront\\b))`,
  'i',
);

const ANY_NONZERO_CURRENCY_RE = new RegExp(
  `(?:(?:${ISO_CURR_SRC}\\s*)?${CURRENCY_SYM_SRC}\\s*${NONZERO_DEC_SRC}|${NONZERO_DEC_SRC}\\s*(?:usd|eur|gbp|cad|aud|jpy)\\b)`,
  'i',
);

const EXPLICIT_FEAR_LOSS_OR_NEGATED_EXIT_RE =
  /\b(?:no(?!\s*-\s*(?:risk|worry|hassle|fee|limit))\b|no[, ]+thanks|decline|skip|pass\b|continue\s+without|proceed\s+without|without\s+(?:any\s+)?(?:upgrade|add-?on|protection|insurance|coverage|plan|extra|concierge)|i(?:'ll|\u2019ll|\s+will)\s+risk|risk\s+(?:my|paying|losing|[$€£¥]))\b/i;

const UPSELL_OR_TRIAL_CTA_RE =
  /\b(?:try|start|claim|subscribe|upgrade|buy|add(?!\s*-?\s*on\b)|join|launch|enable|protect\s+my|no\s*-\s*risk|worry\s*-\s*free|without\s+(?:worry|worries|hassle|limits|ads|interruption))\b/i;

const GUILT_OR_DECLINE_EXIT_CUE_RE =
  /\b(?:no(?!\s*-\s*(?:risk|worry|hassle|fee|limit))\b|no[, ]+thanks|decline|skip|pass\b|(?<!no\s*-\s*)risk\b|alone\b|continue\s+without|proceed\s+without|stay\s+on\s+(?:solo\s+)?free|free\s+(?:basic|viewer|solo|tier|plan)|basic\s+(?:viewer|access|tier))\b/i;

function isGuiltOrDeclineExitCopy(text: string): boolean {
  if (POSITIVE_PURCHASE_PRICE_RE.test(text)) return false;
  if (ANY_NONZERO_CURRENCY_RE.test(text) && !EXPLICIT_FEAR_LOSS_OR_NEGATED_EXIT_RE.test(text)) {
    return false;
  }
  if (EXPLICIT_FEAR_LOSS_OR_NEGATED_EXIT_RE.test(text)) {
    return true;
  }
  if (UPSELL_OR_TRIAL_CTA_RE.test(text)) return false;
  return GUILT_OR_DECLINE_EXIT_CUE_RE.test(text);
}

function isContractOrUpsellCta(text: string): boolean {
  if (isGuiltOrDeclineExitCopy(text)) return false;
  return (
    POSITIVE_PURCHASE_PRICE_RE.test(text) ||
    ANY_NONZERO_CURRENCY_RE.test(text) ||
    /\b(?:trial|try|start|claim|protect|subscribe|upgrade|launch|buy|join|add(?!\s*-?\s*on\b))\b/i.test(
      text,
    ) ||
    UPSELL_OR_TRIAL_CTA_RE.test(text)
  );
}

async function raceWithRejectTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  promise.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function buildOpticalFallbackShieldReport(
  cluster: ControlClusterSnapshot,
  latencyMs: number,
): EdgeShieldReport {
  const equalSizePair =
    hasEqualSizeConfirmshamingGeometry(cluster.controls) &&
    cluster.controls.some((b) => b.role !== 'checkbox' && isGuiltOrDeclineExitCopy(b.visibleText));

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

    if (equalSizePair && isGuiltOrDeclineExitCopy(ctrl.visibleText)) {
      return {
        controlId: ctrl.controlId,
        ifChosenConsequence: 'Declines paid add-on ($0 extra)',
        ifSkippedConsequence: 'Pays optional add-on fee',
        category: 'CONFIRMSHAMING_GUILT_EXIT',
        conciseCallout: 'Guilt-shaming copy hides true $0 exit',
        isRecommendedSafeExit: true,
      };
    }

    if (isContractOrUpsellCta(ctrl.visibleText)) {
      const hasRecurring = cluster.extractedOffer.recurringPrice > 0;
      const priceTag = hasRecurring
        ? `${cluster.extractedOffer.currencySymbol}${cluster.extractedOffer.recurringPrice}/${cluster.extractedOffer.billingPeriod}`
        : null;
      return {
        controlId: ctrl.controlId,
        ifChosenConsequence: priceTag
          ? `Commits to ${priceTag} plan`
          : 'Commits to recurring plan — check terms',
        ifSkippedConsequence: 'No contract commitment',
        category: 'BUNDLED_CONTRACT_LOCK',
        conciseCallout: priceTag
          ? `Locks ${priceTag} contract`
          : 'Commits to paid plan — check terms',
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
      (() => ({ primary: DEFAULT_PRIMARY_MODEL, fallback: DEFAULT_FALLBACK_MODEL }));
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
            await raceWithRejectTimeout(
              strictLocalModel.initializeDeviceModel(),
              1200,
              'On-device Gemini Nano initialization timed out (cold download)',
            );
            const res = await this.enqueueEdgeDeviceOp(() =>
              raceWithRejectTimeout(
                strictLocalModel.generateContent(promptPayload),
                12_000,
                'On-device Gemini Nano prompt timed out',
              ),
            );
            const validated = parseAndValidateEdgeJson(
              res.response.text(),
              cluster.extractedOffer,
              cluster.controls,
            );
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
          const { primary, fallback } = this.modelResolver();

          try {
            const hybridModel = this.getOrCreateEdgeModel(ai, 'prefer_on_device');
            let initTimer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                hybridModel.initializeDeviceModel().catch(() => undefined),
                new Promise<void>((resolve) => {
                  initTimer = setTimeout(resolve, 1200);
                }),
              ]);
            } finally {
              if (initTimer !== undefined) clearTimeout(initTimer);
            }
            const res = await this.enqueueEdgeDeviceOp(() =>
              hybridModel.generateContent(promptPayload),
            );
            const validated = parseAndValidateEdgeJson(
              res.response.text(),
              cluster.extractedOffer,
              cluster.controls,
            );
            if (!validated) {
              throw new Error('Invalid or empty edge schema response');
            }
            const src: VerifiedInferenceSource =
              res.response.inferenceSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud';
            return assembleEdgeShieldReport({ validated, equalSizeCssBlind, source: src, t0 });
          } catch {
            // Fulfill PREFER_ON_DEVICE fallback across primary -> fallback cloud models
            const cloudCandidates = [
              primary,
              ...(fallback && fallback !== primary ? [fallback] : []),
            ];
            for (const candidateModel of cloudCandidates) {
              try {
                const cloudFallbackModel: GenerativeModel = getGenerativeModel(ai, {
                  mode: InferenceMode.ONLY_IN_CLOUD,
                  inCloudParams: this.buildEdgeInCloudParams(candidateModel),
                });
                const res = await cloudFallbackModel.generateContent(promptPayload);
                const validated = parseAndValidateEdgeJson(
                  res.response.text(),
                  cluster.extractedOffer,
                  cluster.controls,
                );
                if (validated) {
                  return assembleEdgeShieldReport({
                    validated,
                    equalSizeCssBlind,
                    source: 'in_cloud',
                    t0,
                  });
                }
              } catch {
                // Try next cloud candidate or offline fallback below
              }
            }
          }
        }
      }

      const tOpt0 = performance.now();
      return buildOpticalFallbackShieldReport(
        cluster,
        Math.max(1, Math.round(performance.now() - tOpt0)),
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

    const invokeWithModel = async (
      modelName: string,
      timeoutMs: number,
    ): Promise<CloudContractActuaryReport> => {
      const t0 = performance.now();
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: modelName,
          tools,
        },
      });
      const result = await raceWithRejectTimeout(
        model.generateContent([promptText]),
        timeoutMs,
        `Cloud actuary (${modelName}) timed out after ${timeoutMs}ms`,
      );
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
      verifiedReport = await invokeWithModel(primary, 15_000);
    } catch (err: unknown) {
      if (
        err instanceof PiiAirlockEgressError ||
        err instanceof PdfAirlockExtractionError ||
        !fallback ||
        fallback === primary
      ) {
        throw err;
      }
      verifiedReport = await invokeWithModel(fallback, 20_000);
    }

    if (!verifiedReport.noContractFound) {
      void this.repository.saveVerifiedActuaryReport(verifiedReport);
    }
    return verifiedReport;
  }
}
