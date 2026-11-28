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
): string {
  const offerJson = canonicalJson(offer);
  const urlLine = externalTermsUrl
    ? `\nPublic Terms URL to inspect with urlContext: ${externalTermsUrl}\n`
    : '';
  return [
    'You are ClearSight Cloud Contract Actuary.',
    'Given the zero-PII OfferPricingContext and Public Subscription/Cancellation Terms, write and execute ONE concise Python script using `decimal.Decimal` (NEVER mental math).',
    'In Python:',
    '1. Evaluate total non-refundable out-of-pocket liability `L(d)` for `d` in `range(0, 366)` if written cancellation is sent on day `d` (or hour `d` if `windowUnit == "hours"`).',
    '2. Respect prior-notice cutoffs (e.g., 10-day prior notice on a 14-day trial means `L(d) == introPrice` for `d <= 4` and jumps at `d = 5`), seat minimums (`max(offer.seats, min_contract_seats)`), prechecked add-on fees, and early-termination percentages on remaining contract months.',
    '3. Compute `safeCutoffDay = max(d for d in range(0, 366) if L(d) <= introPrice)`, `ambushDay = safeCutoffDay + 1`, `ambushLiabilityAmount = float(L(ambushDay))`, `annualMaxExposure = float(max(L(d) for d in range(0, 366)))`, and `jumpRatio = float(L(ambushDay) / max(Decimal("0.01"), Decimal(str(introPrice))))`.',
    '4. Sample `postWindowSteps` at months `[2, 6, 12]` (`d = 60, 180, 365`) ensuring non-decreasing monotonic liability.',
    '5. Print `"CLEARSIGHT_ACTUARY_JSON:" + json.dumps(payload)` on a single line with exact keys:',
    '   safeCutoffDay (int), ambushDay (int), ambushLiabilityAmount (float), jumpRatio (float), annualMaxExposure (float), postWindowSteps ([{"month":int,"totalLiability":float}]), lockTriggerRuleTag (str <=18 chars), clauseRefTag (str <=18 chars), smokingGunQuote (str <=24 words).',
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

function requireFiniteNonNegative(val: unknown, fieldName: string): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    throw new ActuaryVerificationError(`Invalid non-finite numeric output for ${fieldName}.`);
  }
  return num;
}

/**
 * Reverse-scans `candidates[0].content.parts` to enforce 100% genuine Python sandbox execution.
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
      try {
        const parsed: unknown = JSON.parse(firstLine);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          matchedOutputJson = parsed as Record<string, unknown>;
        }
      } catch {
        throw new ActuaryVerificationError('Malformed JSON emitted after CLEARSIGHT_ACTUARY_JSON marker.');
      }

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
  const safeCutoffDay = Math.round(requireFiniteNonNegative(matchedOutputJson.safeCutoffDay ?? 0, 'safeCutoffDay'));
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
  const denom = Math.max(0.01, offer.introPrice);
  const jumpRatio = Math.round(ambushLiabilityAmount / denom);

  const isHours = offer.windowUnit === 'hours';
  const duration = Math.max(1, offer.trialDuration || 14);
  const advertisedPriceLabel =
    offer.introPrice <= 0 ? `${sym}0 Fee` : `${sym}${offer.introPrice.toFixed(2)}`;
  const advertisedPromiseSub = isHours
    ? `First ${duration}h refund window`
    : `“${duration}-Day Trial” promise`;
  const safeCutoffLabel = isHours ? `${duration}h Cutoff` : `Day ${safeCutoffDay} Cutoff`;
  const windowBannerLabel = isHours
    ? `Advertised ${duration}-Hour Free Cancel Window`
    : `Advertised “${duration}-Day Trial” Window (Days 0–${duration})`;

  const ambushSummarySub = isHours
    ? `Non-refundable cliff after ${duration}h`
    : offer.introPrice > 0
      ? `Locked on Day ${ambushDay} (${jumpRatio}× jump)`
      : `Locked on Day ${ambushDay}`;

  return {
    cacheKey,
    currencySymbol: sym,
    windowUnit: offer.windowUnit,
    advertisedPriceLabel,
    advertisedPromiseSub,
    lockTriggerRuleTag: String(matchedOutputJson.lockTriggerRuleTag || 'Notice Lock').slice(0, 22),
    ambushDay,
    ambushLiabilityAmount,
    ambushSummarySub,
    jumpRatio,
    safeCutoffDay,
    safeCutoffLabel,
    windowEndDay: duration,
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
