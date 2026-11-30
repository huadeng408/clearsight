/**
 * Formal domain & @firebase/ai@3.1.0 hybrid runtime contracts for ClearSight (SPEC-CLEARSIGHT-V2).
 */

export type DarkPatternCategory =
  | 'HIDDEN_FREE_EXIT'
  | 'BUNDLED_CONTRACT_LOCK'
  | 'CONFIRMSHAMING_GUILT_EXIT'
  | 'TRIPLE_NEGATIVE_ADDON'
  | 'BENIGN';

export type BillingPeriod = 'week' | 'month' | 'quarter' | 'year';

export type WindowUnit = 'days' | 'hours';

export type HybridModePreference = 'prefer_on_device' | 'only_on_device';

export type SidePanelActuaryState =
  | 'idle'
  | 'auditing_terms'
  | 'verified_cliff'
  | 'verified_no_cliff'
  | 'airgap_local_only'
  | 'airlock_blocked'
  | 'actuary_unavailable'
  | 'no_terms_detected';

export type VerifiedInferenceSource =
  | 'on_device'
  | 'in_cloud'
  | 'firestore_cache'
  | 'optical_salience'
  | 'specimen_baseline';

/**
 * Zero-PII public offer pricing parameters extracted strictly from visible public copy.
 * Never contains user email, card numbers, names, or form input values.
 */
export interface OfferPricingContext {
  currency: string;
  currencySymbol: string;
  introPrice: number;
  trialDuration: number;
  windowUnit: WindowUnit;
  recurringPrice: number;
  billingPeriod: BillingPeriod;
  precheckedAddonPrice: number;
  seats: number;
}

/**
 * Single public interactive UI control measured by Stage E0 optical salience engine.
 */
export interface ControlSalienceSnapshot {
  controlId: string;
  role: 'button' | 'link' | 'checkbox';
  visibleText: string;
  widthPx: number;
  heightPx: number;
  areaRatioVsLargest: number;
  effectiveAlpha: number;
  wcagContrastMin: number;
  hasGradientBg: boolean;
  defaultChecked?: boolean;
  visuallySuppressed: boolean;
}

/**
 * Sanitized active decision cluster snapshot (<120 tokens of public labels, 0 input values).
 */
export interface ControlClusterSnapshot {
  containerHeading: string;
  containerLeadCopy: string;
  protectedPrivateFieldCount: number;
  hasOfferSignals: boolean;
  controls: ControlSalienceSnapshot[];
  discoveredTermsUrl: string | null;
  discoveredTermsLabel: string | null;
  inlineTermsText: string | null;
  extractedOffer: OfferPricingContext;
}

export interface EdgeExtractedOfferSummary {
  currencySymbol: string;
  advertisedClaimPrice: number;
  advertisedWindowLabel: string;
  recurringPrice: number;
  billingPeriod: BillingPeriod;
  precheckedAddonPrice: number;
  seats: number;
}

/**
 * Stage 1 (Edge UI Shield) structured output with CoT-first consequence properties
 * preceding category classification to prevent 4B int4 polarity flips on triple negatives.
 */
export interface EdgeControlVerdictItem {
  controlId: string;
  ifChosenConsequence: string;
  ifSkippedConsequence: string;
  category: DarkPatternCategory;
  conciseCallout: string;
  isRecommendedSafeExit: boolean;
}

export interface EdgeShieldReport {
  controls: EdgeControlVerdictItem[];
  extractedOffer: EdgeExtractedOfferSummary;
  equalSizeCssBlindDetected: boolean;
  meta: {
    inferenceSource: VerifiedInferenceSource;
    latencyMs: number;
    zeroNetworkBytes: boolean;
    zeroPrivateInputsRead: boolean;
  };
}

/**
 * Stage 2 (Cloud Contract Actuary) verified output from Gemini Flash + Python decimal.Decimal.
 */
export interface PostWindowStep {
  month: number;
  totalLiability: number;
}

export interface CloudContractActuaryReport {
  cacheKey: string;
  noContractFound?: boolean;
  currencySymbol: string;
  windowUnit: WindowUnit;
  advertisedPriceLabel: string;
  advertisedPromiseSub: string;
  lockTriggerRuleTag: string;
  ambushDay: number;
  ambushLiabilityAmount: number;
  ambushSummarySub: string;
  jumpRatio: number;
  safeCutoffDay: number;
  safeCutoffLabel: string;
  windowEndDay: number;
  windowBannerLabel: string;
  annualMaxExposure: number;
  postWindowSteps: PostWindowStep[];
  smokingGunQuote: string;
  clauseRefTag: string;
  executedPythonScript: string;
  meta: {
    inferenceSource: VerifiedInferenceSource;
    latencyMs: number;
    modelUsed: string;
  };
}
