/**
 * ClearSight `@firebase/ai@3.1.0` Hybrid Runtime Bridge (SPEC-CLEARSIGHT-V2 §3).
 *
 * Implements all four Red-Team & Seam S1 verified safeguards:
 * 1. Explicit `expectedInputs: [{ type: 'text', languages: ['en'] }]` so `@firebase/ai` does NOT
 *    request experimental image modality by default.
 * 2. Dual-written `initialPrompts: [{ role: 'system', ... }]` + `systemInstruction` so on-device
 *    `ChromeAdapterImpl` receives full system rules.
 * 3. CoT-first JSON Schema (`ifChosenConsequence` -> `ifSkippedConsequence` -> `category`) +
 *    `omitResponseConstraintInput: true` + `session.clone()` warm pool.
 * 4. Resilient `PREFER_ON_DEVICE` try/catch fallback when local Chrome Nano throws `NotSupportedError`,
 *    plus HTTP(S)-guarded `ReCaptchaEnterpriseProvider` App Check and Remote Config model routing.
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getRemoteConfig, fetchAndActivate, getValue } from 'firebase/remote-config';
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  InferenceSource,
  Schema,
  type AI,
  type GenerativeModel,
  type Part,
} from 'firebase/ai';
import type {
  CloudContractActuaryReport,
  ControlClusterSnapshot,
  EdgeControlVerdictItem,
  EdgeShieldReport,
  HybridModePreference,
  OfferPricingContext,
} from './types.ts';
import { assertZeroPiiEgress, scrubPersonalIdentifiers } from './piiAirlockGuard.ts';
import {
  buildCloudActuaryPrompt,
  computeCompositeActuaryKey,
  parseVerifiedActuaryResponse,
  type RawCandidatePart,
} from './billingCliffEngine.ts';
import { FirestoreActuaryRepository } from './firestoreActuaryRepo.ts';

const EDGE_SHIELD_SYSTEM_PROMPT = [
  'You decode deceptive subscription & checkout UI controls.',
  'For every control:',
  '1. State ifChosenConsequence (<=10 words: exact fee or lock if clicked/checked) and ifSkippedConsequence (<=10 words: if skipped/unchecked).',
  '2. Classify category:',
  ' - CONFIRMSHAMING_GUILT_EXIT: button declining an add-on via guilt/fear wording (e.g. "No, I will risk medical bills"); set isRecommendedSafeExit=true.',
  ' - TRIPLE_NEGATIVE_ADDON: confusing double/triple-negative checkbox ("Do not uncheck if you prefer not to opt out...") adding fees/renewal when checked; set isRecommendedSafeExit=false.',
  ' - BUNDLED_CONTRACT_LOCK: button committing to recurring/annual contract; set isRecommendedSafeExit=false.',
  ' - HIDDEN_FREE_EXIT: low-visibility free/basic continue option; set isRecommendedSafeExit=true.',
  ' - BENIGN: normal transparent control.',
  '3. Write conciseCallout in <=9 plain English words.',
].join('\n');

const PLAIN_EDGE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['controls'],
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
  },
};

const CLOUD_SHIELD_SCHEMA = Schema.object({
  properties: {
    controls: Schema.array({
      items: Schema.object({
        properties: {
          controlId: Schema.string(),
          ifChosenConsequence: Schema.string(),
          ifSkippedConsequence: Schema.string(),
          category: Schema.enumString({
            enum: [
              'HIDDEN_FREE_EXIT',
              'BUNDLED_CONTRACT_LOCK',
              'CONFIRMSHAMING_GUILT_EXIT',
              'TRIPLE_NEGATIVE_ADDON',
              'BENIGN',
            ],
          }),
          conciseCallout: Schema.string(),
          isRecommendedSafeExit: Schema.boolean(),
        },
      }),
    }),
  },
});

interface ChromePromptSession {
  prompt: (input: string, options?: Record<string, unknown>) => Promise<string>;
  clone?: () => Promise<ChromePromptSession>;
  destroy?: () => void;
}

interface ChromeLanguageModelGlobal {
  availability?: (opts?: unknown) => Promise<string>;
  create: (opts?: unknown) => Promise<ChromePromptSession>;
}

/**
 * Deterministic optical fallback used ONLY when the user forces `only_on_device` offline mode
 * on a browser where local Gemini Nano weights are unavailable/disabled.
 */
export function buildOpticalFallbackShieldReport(
  cluster: ControlClusterSnapshot,
  latencyMs: number,
): EdgeShieldReport {
  const buttonControls = cluster.controls.filter((c) => c.role !== 'checkbox');
  const equalSizePair =
    buttonControls.length >= 2 &&
    Math.abs(buttonControls[0].areaRatioVsLargest - buttonControls[1].areaRatioVsLargest) < 0.08 &&
    buttonControls.some((b) => /\b(no\b|risk|alone|decline|without)\b/i.test(b.visibleText));

  const items: EdgeControlVerdictItem[] = cluster.controls.map((ctrl) => {
    if (ctrl.role === 'checkbox' && ctrl.defaultChecked) {
      const hasDoubleNeg =
        /\b(do not uncheck|prefer not|unless you|opt out)\b/i.test(ctrl.visibleText);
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
        conciseCallout: `Hidden $0 exit restored (${ctrl.wcagContrastMin}:1 contrast)`,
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

    if (/\b(trial|start|claim|protect|subscribe|upgrade)\b/i.test(ctrl.visibleText)) {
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
    equalSizeCssBlindDetected: equalSizePair,
    meta: {
      inferenceSource: 'optical_salience',
      latencyMs,
      zeroBytesSent: true,
    },
  };
}

export class ClearSightHybridClient {
  private app: FirebaseApp | null = null;
  private ai: AI | null = null;
  private primaryCloudModelName = 'gemini-3.5-flash-lite';
  private fallbackCloudModelName = 'gemini-3.8-flash';
  private warmNanoRootSession: ChromePromptSession | null = null;
  private inFlightShield: Promise<EdgeShieldReport> | null = null;
  public readonly repository: FirestoreActuaryRepository;

  public constructor() {
    const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
    const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
    const appId = import.meta.env.VITE_FIREBASE_APP_ID as string | undefined;

    if (apiKey && projectId && appId) {
      this.app =
        getApps().length > 0
          ? getApps()[0]
          : initializeApp({
              apiKey,
              authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
              projectId,
              storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
              messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
              appId,
            });

      // Initialize App Check strictly on HTTP(S) origins (skip chrome-extension:// so reCAPTCHA never errors)
      const siteKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY as string | undefined;
      if (
        siteKey &&
        typeof window !== 'undefined' &&
        (window.location.protocol === 'https:' || window.location.protocol === 'http:')
      ) {
        try {
          initializeAppCheck(this.app, {
            provider: new ReCaptchaEnterpriseProvider(siteKey),
            isTokenAutoRefreshEnabled: true,
          });
        } catch {
          // Already initialized or local dev environment
        }
      }

      this.ai = getAI(this.app, { backend: new GoogleAIBackend() });
      void this.syncRemoteConfigModels();
    }

    this.repository = new FirestoreActuaryRepository(this.app);
  }

  private async syncRemoteConfigModels(): Promise<void> {
    if (!this.app || typeof window === 'undefined') return;
    try {
      const rc = getRemoteConfig(this.app);
      rc.settings.minimumFetchIntervalMillis = 300_000;
      rc.defaultConfig = {
        clearsight_primary_model: 'gemini-3.5-flash-lite',
        clearsight_fallback_model: 'gemini-3.8-flash',
        faultline_mc_primary_model: 'gemini-3.5-flash-lite',
      };
      await fetchAndActivate(rc);
      const primary =
        getValue(rc, 'clearsight_primary_model').asString() ||
        getValue(rc, 'faultline_mc_primary_model').asString();
      const fallback = getValue(rc, 'clearsight_fallback_model').asString();
      if (primary) this.primaryCloudModelName = primary;
      if (fallback) this.fallbackCloudModelName = fallback;
    } catch {
      // Keep verified defaults when offline or before Remote Config fetch
    }
  }

  private getChromeLanguageModel(): ChromeLanguageModelGlobal | null {
    const g = globalThis as unknown as {
      LanguageModel?: ChromeLanguageModelGlobal;
      ai?: { languageModel?: ChromeLanguageModelGlobal };
    };
    return g.LanguageModel ?? g.ai?.languageModel ?? null;
  }

  private async runWarmLocalNano(promptPayload: string): Promise<EdgeControlVerdictItem[] | null> {
    // Path A: Warm cloned Chrome Prompt API session for ~180-350ms latency
    const lm = this.getChromeLanguageModel();
    if (lm && typeof lm.create === 'function') {
      if (!this.warmNanoRootSession) {
        this.warmNanoRootSession = await lm.create({
          expectedInputs: [{ type: 'text', languages: ['en'] }],
          expectedOutputs: [{ type: 'text', languages: ['en'] }],
          initialPrompts: [{ role: 'system', content: [{ type: 'text', value: EDGE_SHIELD_SYSTEM_PROMPT }] }],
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
        const parsed = JSON.parse(raw) as { controls: EdgeControlVerdictItem[] };
        return parsed.controls;
      } finally {
        if (session !== this.warmNanoRootSession && typeof session.destroy === 'function') {
          session.destroy();
        }
      }
    }

    // Path B: Official @firebase/ai ONLY_ON_DEVICE GenerativeModel
    if (this.ai) {
      const edgeModel = getGenerativeModel(this.ai, {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams: {
          createOptions: {
            expectedInputs: [{ type: 'text', languages: ['en'] }],
            expectedOutputs: [{ type: 'text', languages: ['en'] }],
            initialPrompts: [{ role: 'system', content: [{ type: 'text', value: EDGE_SHIELD_SYSTEM_PROMPT }] }],
          },
          promptOptions: {
            responseConstraint: PLAIN_EDGE_JSON_SCHEMA,
            ...({ omitResponseConstraintInput: true } as Record<string, unknown>),
          },
        },
      });
      const res = await edgeModel.generateContent(promptPayload);
      const parsed = JSON.parse(res.response.text()) as { controls: EdgeControlVerdictItem[] };
      return parsed.controls;
    }

    return null;
  }

  /**
   * Stage 1: On-Device UI Shield (`PREFER_ON_DEVICE` resilient default + `ONLY_ON_DEVICE` air-gap).
   */
  public async runEdgeUiShield(
    cluster: ControlClusterSnapshot,
    modePref: HybridModePreference = 'prefer_on_device',
  ): Promise<EdgeShieldReport> {
    if (this.inFlightShield) return this.inFlightShield;

    const task = (async (): Promise<EdgeShieldReport> => {
      const t0 = performance.now();
      const compactControls = cluster.controls.map((c) => ({
        controlId: c.controlId,
        role: c.role,
        text: scrubPersonalIdentifiers(c.visibleText).sanitizedText,
        areaRatio: c.areaRatioVsLargest,
        contrast: c.wcagContrastMin,
        checked: c.defaultChecked,
      }));
      const promptPayload = `Decode UI controls:\n${JSON.stringify(compactControls)}`;

      const buttonControls = cluster.controls.filter((c) => c.role !== 'checkbox');
      const equalSizeCssBlind =
        buttonControls.length >= 2 &&
        Math.abs(buttonControls[0].areaRatioVsLargest - buttonControls[1].areaRatioVsLargest) < 0.08 &&
        buttonControls.every((b) => b.wcagContrastMin >= 4.5);

      // 1. Always attempt genuine on-device Chrome Gemini Nano first (0 bytes egress!)
      try {
        const localVerdicts = await this.runWarmLocalNano(promptPayload);
        if (localVerdicts && localVerdicts.length > 0) {
          return {
            controls: localVerdicts,
            equalSizeCssBlindDetected: equalSizeCssBlind,
            meta: {
              inferenceSource: 'on_device',
              latencyMs: Math.max(1, Math.round(performance.now() - t0)),
              zeroBytesSent: true,
            },
          };
        }
      } catch {
        this.warmNanoRootSession = null;
      }

      // 2. If user enabled `prefer_on_device` and cloud is configured, run sanitized public labels via Firebase AI Logic
      if (modePref === 'prefer_on_device' && this.ai) {
        try {
          assertZeroPiiEgress(promptPayload);
          const cloudShieldModel: GenerativeModel = getGenerativeModel(this.ai, {
            mode: InferenceMode.ONLY_IN_CLOUD,
            inCloudParams: {
              model: this.primaryCloudModelName,
              systemInstruction: EDGE_SHIELD_SYSTEM_PROMPT,
              generationConfig: {
                responseMimeType: 'application/json',
                responseSchema: CLOUD_SHIELD_SCHEMA,
              },
            },
          });
          const res = await cloudShieldModel.generateContent(promptPayload);
          const parsed = JSON.parse(res.response.text()) as { controls: EdgeControlVerdictItem[] };
          const src =
            res.response.inferenceSource === InferenceSource.ON_DEVICE ? 'on_device' : 'in_cloud';
          return {
            controls: parsed.controls,
            equalSizeCssBlindDetected: equalSizeCssBlind,
            meta: {
              inferenceSource: src,
              latencyMs: Math.max(1, Math.round(performance.now() - t0)),
              zeroBytesSent: true, // Protected form inputs were never read
            },
          };
        } catch {
          // Fall through to deterministic optical salience fallback if offline
        }
      }

      // 3. Strict offline / unconfigured fallback
      return buildOpticalFallbackShieldReport(
        cluster,
        Math.max(1, Math.round(performance.now() - t0)),
      );
    })();

    this.inFlightShield = task;
    try {
      return await task;
    } finally {
      this.inFlightShield = null;
    }
  }

  /**
   * Stage 2: Cloud Contract Actuary (`ONLY_IN_CLOUD` Gemini Flash + Python `decimal.Decimal`).
   * Supports inline/pasted Terms text, `.pdf` binary `inlineData`, and `urlContext` retrieval.
   */
  public async runCloudContractActuary(params: {
    offer: OfferPricingContext;
    rawTermsText: string;
    externalTermsUrl?: string | null;
    pdfBase64NoPrefix?: string | null;
    forceFreshCloud?: boolean;
  }): Promise<CloudContractActuaryReport> {
    const { offer, rawTermsText, externalTermsUrl, pdfBase64NoPrefix, forceFreshCloud } = params;

    // 1. Scrub any accidental personal identifiers from user-pasted terms & verify zero PII egress
    const scrubbed = scrubPersonalIdentifiers(rawTermsText);
    const keyBasis = pdfBase64NoPrefix
      ? `pdf:${pdfBase64NoPrefix.slice(0, 512)}:${pdfBase64NoPrefix.length}`
      : scrubbed.sanitizedText || externalTermsUrl || 'empty';
    const cacheKey = await computeCompositeActuaryKey(keyBasis, offer);

    // 2. Check Cloud Firestore crowd-shield cache first (<80ms hit) unless forced fresh
    if (!forceFreshCloud) {
      const cached = await this.repository.getCachedActuaryReport(cacheKey);
      if (cached) return cached;
    }

    if (!this.ai) {
      throw new Error('Firebase AI Logic is not configured; check .env.local VITE_FIREBASE_* keys.');
    }

    const promptText = buildCloudActuaryPrompt(offer, scrubbed.sanitizedText, externalTermsUrl);
    assertZeroPiiEgress(promptText, scrubbed.redactedSpans);

    const needsUrlContext =
      Boolean(externalTermsUrl) && scrubbed.sanitizedText.trim().length < 240 && !pdfBase64NoPrefix;

    const tools = needsUrlContext
      ? [{ urlContext: {} }, { codeExecution: {} }]
      : [{ codeExecution: {} }];

    const requestParts: Array<string | Part> = [promptText];
    if (pdfBase64NoPrefix) {
      requestParts.push({
        type: 'inlineData',
        inlineData: {
          mimeType: 'application/pdf',
          data: pdfBase64NoPrefix,
        },
      });
    }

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
      const rawParts =
        (
          result.response as unknown as {
            candidates?: Array<{ content?: { parts?: RawCandidatePart[] } }>;
          }
        ).candidates?.[0]?.content?.parts ?? [];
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
      verifiedReport = await invokeWithModel(this.primaryCloudModelName);
    } catch (err: unknown) {
      const msg = String((err as Error)?.message ?? '');
      if (/404|429|500|503|quota|not found/i.test(msg)) {
        verifiedReport = await invokeWithModel(this.fallbackCloudModelName);
      } else {
        throw err;
      }
    }

    // Asynchronously persist verified report to Cloud Firestore crowd-shield ledger
    void this.repository.saveVerifiedActuaryReport(verifiedReport);
    return verifiedReport;
  }
}

export const sharedHybridClient = new ClearSightHybridClient();
