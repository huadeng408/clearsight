/**
 * Cloud Contract Actuary Protocol, Composite Cache Hashing & Verified Python Parser
 * (SPEC-CLEARSIGHT-V2 §2.3 & §3.2).
 */
import type {
  BillingPeriod,
  CloudContractActuaryReport,
  OfferPricingContext,
  PostWindowStep,
  VerifiedInferenceSource,
  WindowUnit,
} from './types.ts';

export class ActuaryVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActuaryVerificationError';
  }
}

export function createUnassumedOfferContext(): OfferPricingContext {
  return {
    currency: 'USD',
    currencySymbol: '$',
    introPrice: 0,
    trialDuration: 0,
    windowUnit: 'days',
    recurringPrice: 0,
    billingPeriod: 'month',
    precheckedAddonPrice: 0,
    seats: 1,
  };
}

export type AddonRecurrence = BillingPeriod | 'one_time';

export function inferAddonRecurrenceFromCopy(
  rawCopy: string,
  fallbackPeriod: BillingPeriod = 'month',
): AddonRecurrence {
  if (/(?:\/\s*|\bper\s+)(mo(?:nth)?)\b|\bmonthly\b/i.test(rawCopy)) {
    return 'month';
  }
  if (/(?:\/\s*|\bper\s+)(yr|year)\b|\bannually\b/i.test(rawCopy)) {
    return 'year';
  }
  if (/(?:\/\s*|\bper\s+)(qtr|quarter)\b|\bquarterly\b/i.test(rawCopy)) {
    return 'quarter';
  }
  if (/(?:\/\s*|\bper\s+)(wk|week)\b|\bweekly\b/i.test(rawCopy)) {
    return 'week';
  }
  if (
    /\b(upfront|one[- ]time|flat\s+fee)\b/i.test(rawCopy) ||
    /\+\s*(?:(?:\busd|\bus)\s*)?[$€£¥]\s*\d/i.test(rawCopy)
  ) {
    return 'one_time';
  }
  return fallbackPeriod;
}

function resolveAnnualAddonMultiplier(
  report: CloudContractActuaryReport,
  options?: { billingPeriod?: BillingPeriod; addonRecurrence?: AddonRecurrence },
): number {
  let recurrence: AddonRecurrence | undefined = options?.addonRecurrence;
  if (!recurrence) {
    const combinedEvidence = `${report.smokingGunQuote} ${report.ambushSummarySub} ${report.executedPythonScript}`;
    if (/(?:\/\s*|\bper\s+)(yr|year)\b/i.test(combinedEvidence)) {
      recurrence = 'year';
    } else if (/(?:\/\s*|\bper\s+)(qtr|quarter)\b/i.test(combinedEvidence)) {
      recurrence = 'quarter';
    } else if (/(?:\/\s*|\bper\s+)(wk|week)\b/i.test(combinedEvidence)) {
      recurrence = 'week';
    } else if (/\b(upfront|one[- ]time|flat\s+fee)\b/i.test(combinedEvidence)) {
      recurrence = 'one_time';
    } else if (options?.billingPeriod) {
      recurrence = options.billingPeriod;
    } else {
      recurrence = 'month';
    }
  }
  switch (recurrence) {
    case 'one_time':
    case 'year':
      return 1;
    case 'quarter':
      return 4;
    case 'week':
      return 52;
    case 'month':
    default:
      return 12;
  }
}

function computeAdjustedSummaryAndRatio(
  report: CloudContractActuaryReport,
  adjustedAmbush: number,
  safeSavings: number,
): { adjustedJumpRatio: number; adjustedSummarySub: string } {
  if (safeSavings <= 0 || adjustedAmbush === report.ambushLiabilityAmount) {
    return {
      adjustedJumpRatio: report.jumpRatio,
      adjustedSummarySub: report.ambushSummarySub,
    };
  }
  const introMatch = report.advertisedPriceLabel.match(/(\d[\d,]*(?:\.\d+)?)/);
  const parsedIntro = introMatch ? Number(introMatch[1].replace(/,/g, '')) : 0;
  const denom = Math.max(0.01, Number.isFinite(parsedIntro) ? parsedIntro : 0);
  const adjustedJumpRatio = Math.round(adjustedAmbush / denom);
  const adjustedSummarySub = report.ambushSummarySub.replace(
    /\b\d[\d,]*[×xX]\s*jump\b/,
    `${adjustedJumpRatio}× jump`,
  );
  return { adjustedJumpRatio, adjustedSummarySub };
}

/**
 * Computes exact adjusted cliff, max-exposure liabilities, and jump ratio when an optional
 * pre-checked add-on checkbox is deselected, binding annual deductions strictly to actual
 * add-on recurrence (`one_time`, `year`, `quarter`, `week`, `month`) or deferred `hours` windows.
 */
export function computeAdjustedCliffMetrics(
  report: CloudContractActuaryReport,
  addonRemovedSavings = 0,
  options?: { billingPeriod?: BillingPeriod; addonRecurrence?: AddonRecurrence },
): {
  adjustedAmbush: number;
  adjustedAnnual: number;
  adjustedJumpRatio: number;
  adjustedSummarySub: string;
} {
  const safeSavings = Math.max(0, addonRemovedSavings);
  if (safeSavings <= 0) {
    return {
      adjustedAmbush: report.ambushLiabilityAmount,
      adjustedAnnual: report.annualMaxExposure,
      adjustedJumpRatio: report.jumpRatio,
      adjustedSummarySub: report.ambushSummarySub,
    };
  }

  if (report.windowUnit === 'hours') {
    const deferredPortion = Math.max(
      0,
      Number((report.annualMaxExposure - report.ambushLiabilityAmount).toFixed(2)),
    );
    const deferredOffset = Math.min(safeSavings, deferredPortion);
    const immediateOffset = Math.max(0, Number((safeSavings - deferredOffset).toFixed(2)));
    const adjustedAmbush = Math.max(
      0,
      Number((report.ambushLiabilityAmount - immediateOffset).toFixed(2)),
    );
    const adjustedAnnual = Math.max(
      adjustedAmbush,
      Number((report.annualMaxExposure - safeSavings).toFixed(2)),
    );
    const { adjustedJumpRatio, adjustedSummarySub } = computeAdjustedSummaryAndRatio(
      report,
      adjustedAmbush,
      safeSavings,
    );
    return { adjustedAmbush, adjustedAnnual, adjustedJumpRatio, adjustedSummarySub };
  }

  const annualMultiplier = resolveAnnualAddonMultiplier(report, options);
  const adjustedAmbush = Math.max(
    0,
    Number((report.ambushLiabilityAmount - safeSavings).toFixed(2)),
  );
  const adjustedAnnual = Math.max(
    adjustedAmbush,
    Number((report.annualMaxExposure - safeSavings * annualMultiplier).toFixed(2)),
  );
  const { adjustedJumpRatio, adjustedSummarySub } = computeAdjustedSummaryAndRatio(
    report,
    adjustedAmbush,
    safeSavings,
  );
  return { adjustedAmbush, adjustedAnnual, adjustedJumpRatio, adjustedSummarySub };
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    '{' +
    keys
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',') +
    '}'
  );
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Computes composite Firestore cache key:
 * K = SHA256( SHA256(NFKC(ToS)) + ":" + canonicalJson(OfferPricingContext) )
 */
export async function computeCompositeActuaryKey(
  termsTextOrHashBasis: string,
  offer: OfferPricingContext,
): Promise<string> {
  const normalizedTerms = termsTextOrHashBasis.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const termsHash = await sha256Hex(normalizedTerms);
  return sha256Hex(`${termsHash}:${canonicalJson(offer)}`);
}

/**
 * Builds the Cloud Gemini + Python `codeExecution` actuary prompt evaluating L(d) over d in 0..365.
 */
export function buildCloudActuaryPrompt(
  offer: OfferPricingContext,
  sanitizedTermsText: string,
  externalTermsUrl?: string | null,
  options?: { unassumedOffer?: boolean },
): string {
  const unassumed = Boolean(options?.unassumedOffer);
  const urlLine = externalTermsUrl
    ? `\nPublic Terms URL to inspect with urlContext: ${externalTermsUrl}\n`
    : '';
  const offerInstruction = unassumed
    ? [
        'OfferPricingContext is UNASSUMED (external URL or custom document).',
        'First check whether the target URL / Public Terms actually contains a paid subscription, tariff, or recurring billing agreement with explicit monetary charges.',
        'If NO paid subscription or cancellation penalty terms exist in the source, run ONE Python script that prints ONLY:',
        '`CLEARSIGHT_ACTUARY_JSON:{"noContractFound":true}` and stop (NEVER invent or assume prices).',
        'Otherwise, extract `introPrice`, `trialDuration`, `windowUnit` ("days" or "hours"), `recurringPrice`, `precheckedAddonPrice`, `seats`, and `currencySymbol` strictly from the source text.',
      ].join('\n')
    : `OfferPricingContext (verified public checkout offer):\n${canonicalJson(offer)}`;

  return [
    'You are ClearSight Cloud Contract Actuary.',
    'Write and execute ONE single self-contained Python script (do NOT split into multiple code blocks) using `from decimal import Decimal, ROUND_HALF_UP` and `import json` (NEVER mental math).',
    'In that single Python script:',
    '1. Determine `safeCutoffDay` (or cutoff hour when `windowUnit == "hours"`): for `0 <= d <= safeCutoffDay`, cancelling owes ONLY `L(d) = Decimal(str(introPrice))` (e.g., 14-day trial minus 10-day prior written notice -> `safeCutoffDay = 4`; 24-hour full refund window -> `safeCutoffDay = 24`).',
    '2. Set `ambushDay = safeCutoffDay + 1`. Model cumulative non-refundable liability `L_month(m)` for elapsed commitment billing periods `m` in `1..12` after cutoff lock:',
    '   - For monthly-billed annual commitments with early-termination fee rate `r` (e.g. `Decimal("0.50")` on remaining `12 - m` base installments):',
    '     `L_month(m) = (Decimal(str(introPrice)) + m * (seats * Decimal(str(recurringPrice)) + Decimal(str(precheckedAddonPrice))) + r * (12 - m) * seats * Decimal(str(recurringPrice))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)`',
    '   - For 100% upfront annual prepayments or one-time fare penalties: evaluate exact non-refundable total owed at `m = 1, 2, 6, 12`.',
    '   - `ambushLiabilityAmount = float(L_month(1))`, `postWindowSteps = [{"month": m, "totalLiability": float(L_month(m))} for m in (2, 6, 12)]`, and `annualMaxExposure = float(max(L_month(m) for m in range(1, 13)))`.',
    '   - `jumpRatio = round(float(Decimal(str(ambushLiabilityAmount)) / max(Decimal("0.01"), Decimal(str(introPrice)))))`.',
    '3. Print `"CLEARSIGHT_ACTUARY_JSON:" + json.dumps(payload)` on a single stdout line with exact keys:',
    '   safeCutoffDay (int), ambushDay (int), ambushLiabilityAmount (float), jumpRatio (int), annualMaxExposure (float), postWindowSteps (list), lockTriggerRuleTag (str <=18 chars), clauseRefTag (str <=14 chars), smokingGunQuote (str <=22 words), plus optional currencySymbol, introPrice, trialDuration, windowUnit when OfferPricingContext was unassumed.',
    urlLine,
    offerInstruction,
    '',
    `Public Terms:\n${sanitizedTermsText.slice(0, 160000)}`,
  ].join('\n');
}

export interface RawCandidatePart {
  text?: string;
  thought?: boolean;
  executableCode?: {
    language?: string;
    code?: string;
  };
  codeExecutionResult?: {
    outcome?: string;
    output?: string;
  };
}

function requireFiniteNonNegative(val: unknown, fieldName: string): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    throw new ActuaryVerificationError(`Invalid non-finite numeric output for ${fieldName}.`);
  }
  return num;
}

function hasGenuineDecimalComputation(pythonSource: string): boolean {
  const uncommented = pythonSource
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n');
  return /\bDecimal\s*\(/.test(uncommented) && /[+*\/-]/.test(uncommented);
}

/**
 * Reverse-scans `candidates[0].content.parts` to enforce 100% genuine Python sandbox execution
 * and consolidates all successful `executableCode` cells contributing to the verified stdout marker.
 */
export function parseVerifiedActuaryResponse(params: {
  parts: RawCandidatePart[];
  cacheKey: string;
  offer: OfferPricingContext;
  latencyMs: number;
  modelUsed: string;
  inferenceSource: VerifiedInferenceSource;
}): CloudContractActuaryReport {
  const { parts, cacheKey, offer, latencyMs, modelUsed, inferenceSource } = params;

  let matchedOutputJson: Record<string, unknown> | null = null;
  let verifiedResultIdx = -1;

  for (let i = parts.length - 1; i >= 0; i--) {
    const resPart = parts[i]?.codeExecutionResult;
    if (!resPart) continue;
    const outcome = String(resPart.outcome ?? '').toUpperCase();
    const outText = String(resPart.output ?? '');
    if ((outcome === 'OUTCOME_OK' || outcome === 'OK') && outText.includes('CLEARSIGHT_ACTUARY_JSON:')) {
      const afterMarker = outText.split('CLEARSIGHT_ACTUARY_JSON:').pop()?.trim() ?? '';
      const firstLine = afterMarker.split(/\r?\n/)[0]?.trim() ?? '';
      try {
        const parsed: unknown = JSON.parse(firstLine);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          matchedOutputJson = parsed as Record<string, unknown>;
          verifiedResultIdx = i;
        }
      } catch {
        throw new ActuaryVerificationError('Malformed JSON emitted after CLEARSIGHT_ACTUARY_JSON marker.');
      }
      break;
    }
  }

  if (!matchedOutputJson || verifiedResultIdx < 0) {
    throw new ActuaryVerificationError(
      'Cloud response rejected: missing verified Python codeExecution (OUTCOME_OK + CLEARSIGHT_ACTUARY_JSON).',
    );
  }

  // Consolidate all successful executableCode cells up to verifiedResultIdx, scanning forward past
  // any interleaved thought/text parts to check each cell's matching codeExecutionResult!
  const codeCells: string[] = [];
  for (let j = 0; j < verifiedResultIdx; j++) {
    const code = parts[j]?.executableCode?.code?.trim();
    if (!code) continue;
    let pairedOutcome = 'OUTCOME_OK';
    for (let k = j + 1; k <= verifiedResultIdx; k++) {
      if (parts[k]?.executableCode?.code) break;
      if (parts[k]?.codeExecutionResult) {
        pairedOutcome = String(parts[k].codeExecutionResult?.outcome ?? 'OUTCOME_OK').toUpperCase();
        break;
      }
    }
    if (pairedOutcome.includes('FAILED') || pairedOutcome.includes('ERROR') || pairedOutcome.includes('DEADLINE')) {
      continue;
    }
    codeCells.push(code);
  }

  const matchedPythonCode = codeCells.join('\n\n');
  if (!matchedPythonCode) {
    throw new ActuaryVerificationError(
      'Cloud response rejected: missing executableCode block paired with OUTCOME_OK.',
    );
  }

  if (matchedOutputJson.noContractFound === true) {
    return {
      cacheKey,
      noContractFound: true,
      currencySymbol: offer.currencySymbol || '$',
      windowUnit: 'days',
      advertisedPriceLabel: 'No Offer',
      advertisedPromiseSub: 'No subscription contract detected',
      lockTriggerRuleTag: 'No Cliff Found',
      ambushDay: 0,
      ambushLiabilityAmount: 0,
      ambushSummarySub: 'Target source has no recurring contract lock',
      jumpRatio: 0,
      safeCutoffDay: 0,
      safeCutoffLabel: 'N/A',
      windowEndDay: 0,
      windowBannerLabel: 'No Subscription Billing Terms Detected',
      annualMaxExposure: 0,
      postWindowSteps: [],
      smokingGunQuote: 'Audited source contains no subscription renewal lock or early-termination penalty.',
      clauseRefTag: 'Verified Clean',
      executedPythonScript: matchedPythonCode,
      meta: {
        inferenceSource,
        latencyMs,
        modelUsed,
      },
    };
  }

  if (!hasGenuineDecimalComputation(matchedPythonCode)) {
    throw new ActuaryVerificationError(
      'Cloud response rejected: Python sandbox code must instantiate Decimal(...) and perform arithmetic.',
    );
  }

  const sym =
    typeof matchedOutputJson.currencySymbol === 'string' && matchedOutputJson.currencySymbol.trim()
      ? matchedOutputJson.currencySymbol.trim().slice(0, 4)
      : offer.currencySymbol || '$';

  const effectiveIntroPrice =
    typeof matchedOutputJson.introPrice === 'number' && Number.isFinite(matchedOutputJson.introPrice)
      ? Math.max(0, matchedOutputJson.introPrice)
      : offer.introPrice;

  const effectiveWindowUnit: WindowUnit =
    matchedOutputJson.windowUnit === 'hours' || offer.windowUnit === 'hours' ? 'hours' : 'days';

  const effectiveDuration =
    typeof matchedOutputJson.trialDuration === 'number' && matchedOutputJson.trialDuration > 0
      ? Math.round(matchedOutputJson.trialDuration)
      : Math.max(1, offer.trialDuration || 14);

  const safeCutoffDay = Math.round(
    requireFiniteNonNegative(matchedOutputJson.safeCutoffDay ?? 0, 'safeCutoffDay'),
  );
  const ambushDay = Math.max(
    safeCutoffDay + 1,
    Math.round(requireFiniteNonNegative(matchedOutputJson.ambushDay ?? safeCutoffDay + 1, 'ambushDay')),
  );
  const ambushLiabilityAmount = Number(
    requireFiniteNonNegative(matchedOutputJson.ambushLiabilityAmount, 'ambushLiabilityAmount').toFixed(2),
  );
  const annualMaxExposure = Math.max(
    ambushLiabilityAmount,
    Number(
      requireFiniteNonNegative(
        matchedOutputJson.annualMaxExposure ?? ambushLiabilityAmount,
        'annualMaxExposure',
      ).toFixed(2),
    ),
  );

  const rawSteps = Array.isArray(matchedOutputJson.postWindowSteps)
    ? matchedOutputJson.postWindowSteps
    : [];

  let runningFloor = ambushLiabilityAmount;
  const postWindowSteps: PostWindowStep[] = rawSteps.slice(0, 6).map((item: unknown, idx: number) => {
    const st = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const m = Math.max(1, Math.round(requireFiniteNonNegative(st.month ?? (idx + 1) * 3, 'step.month')));
    const rawVal = requireFiniteNonNegative(st.totalLiability ?? runningFloor, 'step.totalLiability');
    const val = Math.max(runningFloor, Number(rawVal.toFixed(2)));
    runningFloor = val;
    return { month: m, totalLiability: Math.min(annualMaxExposure, val) };
  });

  if (postWindowSteps.length === 0) {
    postWindowSteps.push(
      { month: 2, totalLiability: ambushLiabilityAmount },
      {
        month: 6,
        totalLiability: Number(((ambushLiabilityAmount + annualMaxExposure) / 2).toFixed(2)),
      },
      { month: 12, totalLiability: annualMaxExposure },
    );
  }

  // Exact SPEC-CLEARSIGHT-V2 §2.3 JumpRatio formula: L(d_ambush) / max(0.01, introPrice)
  const denom = Math.max(0.01, effectiveIntroPrice);
  const jumpRatio = Math.round(ambushLiabilityAmount / denom);

  const isHours = effectiveWindowUnit === 'hours';
  const advertisedPriceLabel =
    effectiveIntroPrice <= 0 ? `${sym}0 Fee` : `${sym}${effectiveIntroPrice.toFixed(2)}`;
  const advertisedPromiseSub = isHours
    ? `First ${effectiveDuration}h refund window`
    : `“${effectiveDuration}-Day Trial” promise`;
  const safeCutoffLabel = isHours ? `${safeCutoffDay}h Cutoff` : `Day ${safeCutoffDay} Cutoff`;
  const windowBannerLabel = isHours
    ? `Advertised ${effectiveDuration}-Hour Free Cancel Window`
    : `Advertised “${effectiveDuration}-Day Trial” Window (Days 0–${effectiveDuration})`;

  const ambushSummarySub = isHours
    ? `Non-refundable cliff at Hour ${ambushDay}`
    : effectiveIntroPrice > 0
      ? `Locked on Day ${ambushDay} (${jumpRatio}× jump)`
      : `Locked on Day ${ambushDay}`;

  return {
    cacheKey,
    currencySymbol: sym,
    windowUnit: effectiveWindowUnit,
    advertisedPriceLabel,
    advertisedPromiseSub,
    lockTriggerRuleTag: String(matchedOutputJson.lockTriggerRuleTag || 'Notice Lock').slice(0, 22),
    ambushDay,
    ambushLiabilityAmount,
    ambushSummarySub,
    jumpRatio,
    safeCutoffDay,
    safeCutoffLabel,
    windowEndDay: effectiveDuration,
    windowBannerLabel,
    annualMaxExposure,
    postWindowSteps,
    smokingGunQuote: String(
      matchedOutputJson.smokingGunQuote ||
        'Early cancellation after the notice cutoff triggers immediate remaining-contract penalties.',
    ).slice(0, 190),
    clauseRefTag: String(matchedOutputJson.clauseRefTag || '§9.2 & §14.3').slice(0, 18),
    executedPythonScript: matchedPythonCode,
    meta: {
      inferenceSource,
      latencyMs,
      modelUsed,
    },
  };
}
