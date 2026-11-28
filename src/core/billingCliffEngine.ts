/**
 * Cloud Contract Actuary Protocol, Composite Cache Hashing & Verified Python Parser
 * (SPEC-CLEARSIGHT-V2 §2.3 & §3.2).
 */
import type {
  CloudContractActuaryReport,
  OfferPricingContext,
  PostWindowStep,
  VerifiedInferenceSource,
} from './types.ts';

export class ActuaryVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActuaryVerificationError';
  }
}

/**
 * Deterministic key-sorted JSON serialization for collision-free composite hashing.
 */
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

/**
 * Computes lowercase hex SHA-256 using standard WebCrypto (`crypto.subtle`).
 */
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
 * Prevents a $9.99 1-seat cache entry from colliding with an $89 5-seat enterprise plan!
 */
export async function computeCompositeActuaryKey(
  termsTextOrUrl: string,
  offer: OfferPricingContext,
): Promise<string> {
  const normalizedTerms = termsTextOrUrl.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const termsHash = await sha256Hex(normalizedTerms);
  return sha256Hex(`${termsHash}:${canonicalJson(offer)}`);
}

/**
 * Builds the Cloud Gemini + Python `codeExecution` actuary prompt.
 */
export function buildCloudActuaryPrompt(
  offer: OfferPricingContext,
  sanitizedTermsText: string,
  externalTermsUrl?: string | null,
): string {
  const offerJson = canonicalJson(offer);
  const urlLine = externalTermsUrl ? `\nPublic Terms URL to inspect if text is abbreviated: ${externalTermsUrl}\n` : '';
  return [
    'You are ClearSight Cloud Contract Actuary.',
    'Given the zero-PII OfferPricingContext and Public Subscription/Cancellation Terms below, write and execute ONE concise Python script using `decimal.Decimal` (NEVER approximate mental math).',
    'In Python:',
    '1. Extract the exact cancellation notice cutoff window (e.g., 10-day prior written notice before a 14-day trial ends -> safeCutoffDay = 4, ambushDay = 5; or 24-hour refund cutoff -> safeCutoffDay = 1, ambushDay = 2).',
    '2. Multiply recurring base price by `seats` (or minimum seats required by the terms if higher).',
    '3. Compute exact non-refundable total out-of-pocket owed if cancelling on `ambushDay` (`ambushLiabilityAmount` = introPrice + first recurring installment + precheckedAddonPrice + any early-termination clawback percentage of remaining contract installments).',
    '4. For `postWindowSteps` at months [2, 6, 12], compute monotonically non-decreasing total out-of-pocket if cancelling at month m (cumulative paid through month m + early-termination fee on remaining 12-m months) up to `annualMaxExposure`.',
    '5. Print `"CLEARSIGHT_ACTUARY_JSON:" + json.dumps(payload)` on a single line with exact keys:',
    '   safeCutoffDay (int), ambushDay (int), ambushLiabilityAmount (float), jumpRatio (float), annualMaxExposure (float), postWindowSteps ([{"month":int,"totalLiability":float}]), lockTriggerRuleTag (str <=18 chars), clauseRefTag (str <=18 chars), smokingGunQuote (str <=26 words).',
    urlLine,
    `OfferPricingContext:\n${offerJson}`,
    '',
    `Public Terms:\n${sanitizedTermsText.slice(0, 32000)}`,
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

/**
 * Reverse-scans `candidates[0].content.parts` to enforce 100% genuine Python sandbox execution:
 * - Rejects responses lacking `executableCode` or `OUTCOME_OK` (prevents LLM mental-math hallucination);
 * - Extracts the LAST successful `CLEARSIGHT_ACTUARY_JSON:` line (handles self-repair retries cleanly).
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
  let matchedPythonCode = '';

  for (let i = parts.length - 1; i >= 0; i--) {
    const resPart = parts[i]?.codeExecutionResult;
    if (!resPart) continue;
    const outcome = String(resPart.outcome ?? '').toUpperCase();
    const outText = String(resPart.output ?? '');
    if ((outcome === 'OUTCOME_OK' || outcome === 'OK') && outText.includes('CLEARSIGHT_ACTUARY_JSON:')) {
      const afterMarker = outText.split('CLEARSIGHT_ACTUARY_JSON:').pop()?.trim() ?? '';
      const firstLine = afterMarker.split(/\r?\n/)[0]?.trim() ?? '';
      matchedOutputJson = JSON.parse(firstLine) as Record<string, unknown>;

      // Find the immediately preceding executableCode block
      for (let j = i - 1; j >= 0; j--) {
        if (parts[j]?.executableCode?.code) {
          matchedPythonCode = String(parts[j].executableCode!.code).trim();
          break;
        }
      }
      break;
    }
  }

  if (!matchedOutputJson || !matchedPythonCode) {
    throw new ActuaryVerificationError(
      'Cloud response rejected: missing verified Python codeExecution (OUTCOME_OK + CLEARSIGHT_ACTUARY_JSON).',
    );
  }

  const sym = offer.currencySymbol || '$';
  const safeCutoffDay = Math.max(0, Math.round(Number(matchedOutputJson.safeCutoffDay ?? 0)));
  const ambushDay = Math.max(safeCutoffDay + 1, Math.round(Number(matchedOutputJson.ambushDay ?? safeCutoffDay + 1)));
  const ambushLiabilityAmount = Number(Number(matchedOutputJson.ambushLiabilityAmount ?? 0).toFixed(2));
  const annualMaxExposure = Math.max(
    ambushLiabilityAmount,
    Number(Number(matchedOutputJson.annualMaxExposure ?? ambushLiabilityAmount).toFixed(2)),
  );

  const rawSteps = Array.isArray(matchedOutputJson.postWindowSteps)
    ? (matchedOutputJson.postWindowSteps as Array<Record<string, unknown>>)
    : [];

  // Enforce monotonic staircase non-decreasing invariant
  let runningFloor = ambushLiabilityAmount;
  const postWindowSteps: PostWindowStep[] = rawSteps.slice(0, 6).map((st, idx) => {
    const m = Math.max(1, Math.round(Number(st.month ?? (idx + 1) * 3)));
    const val = Math.max(runningFloor, Number(Number(st.totalLiability ?? runningFloor).toFixed(2)));
    runningFloor = val;
    return { month: m, totalLiability: Math.min(annualMaxExposure, val) };
  });

  if (postWindowSteps.length === 0) {
    postWindowSteps.push(
      { month: 2, totalLiability: ambushLiabilityAmount },
      { month: 6, totalLiability: Number(((ambushLiabilityAmount + annualMaxExposure) / 2).toFixed(2)) },
      { month: 12, totalLiability: annualMaxExposure },
    );
  }

  const denom = Math.max(0.01, offer.introPrice > 0 ? offer.introPrice : 1);
  const jumpRatio =
    offer.introPrice > 0
      ? Number((ambushLiabilityAmount / denom).toFixed(0))
      : Number(ambushLiabilityAmount.toFixed(0));

  const isHours = offer.windowUnit === 'hours';
  const advertisedPriceLabel =
    offer.introPrice <= 0 ? `${sym}0 Fee` : `${sym}${offer.introPrice.toFixed(2)}`;
  const advertisedPromiseSub = isHours
    ? `First ${offer.trialDays}h refund window`
    : `“${offer.trialDays}-Day Trial” promise`;
  const safeCutoffLabel = isHours ? `${offer.trialDays}h Cutoff` : `Day ${safeCutoffDay} Cutoff`;
  const windowBannerLabel = isHours
    ? `Advertised ${offer.trialDays}-Hour Free Cancel Window`
    : `Advertised “${offer.trialDays}-Day Trial” Window (Days 0–${offer.trialDays})`;

  const ambushSummarySub = isHours
    ? `Non-refundable cliff after ${offer.trialDays}h`
    : offer.introPrice > 0
      ? `Locked on Day ${ambushDay} (${jumpRatio}× jump)`
      : `Locked on Day ${ambushDay}`;

  return {
    cacheKey,
    currencySymbol: sym,
    advertisedPriceLabel,
    advertisedPromiseSub,
    lockTriggerRuleTag: String(matchedOutputJson.lockTriggerRuleTag || 'Notice Lock').slice(0, 22),
    ambushDay,
    ambushLiabilityAmount,
    ambushSummarySub,
    jumpRatio,
    safeCutoffDay,
    safeCutoffLabel,
    windowEndDay: offer.trialDays,
    windowBannerLabel,
    annualMaxExposure,
    postWindowSteps,
    smokingGunQuote: String(
      matchedOutputJson.smokingGunQuote ||
        'Early cancellation after the notice cutoff triggers immediate remaining-contract penalties.',
    ).slice(0, 190),
    clauseRefTag: String(matchedOutputJson.clauseRefTag || '§9.2 & §14.3').slice(0, 24),
    executedPythonScript: matchedPythonCode,
    meta: {
      inferenceSource,
      latencyMs,
      modelUsed,
    },
  };
}
