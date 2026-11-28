import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActuaryVerificationError,
  computeCompositeActuaryKey,
  parseVerifiedActuaryResponse,
} from '../src/core/billingCliffEngine.ts';
import type { OfferPricingContext } from '../src/core/types.ts';

const BASE_OFFER: OfferPricingContext = {
  currency: 'USD',
  currencySymbol: '$',
  introPrice: 0.99,
  trialDuration: 14,
  windowUnit: 'days',
  recurringPrice: 59.99,
  billingPeriod: 'month',
  precheckedAddonPrice: 14.99,
  seats: 1,
};

test('Seam S4.1: Composite cache key isolates 1-seat personal offer from 5-seat enterprise offer on identical ToS', async () => {
  const tos = 'Section 9.2 10-day prior notice. Section 14.3 50% remaining contract fee.';
  const k1 = await computeCompositeActuaryKey(tos, { ...BASE_OFFER, seats: 1 });
  const k5 = await computeCompositeActuaryKey(tos, { ...BASE_OFFER, seats: 5 });
  const k1Repeat = await computeCompositeActuaryKey('  ' + tos + '\n', { ...BASE_OFFER, seats: 1 });

  assert.equal(k1.length, 64);
  assert.notEqual(k1, k5);
  assert.equal(k1, k1Repeat);
});

test('Seam S4.2: Rejects LLM mental-math JSON when executableCode / OUTCOME_OK is absent or malformed', () => {
  assert.throws(
    () =>
      parseVerifiedActuaryResponse({
        parts: [
          {
            text: 'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92}',
          },
        ],
        cacheKey: 'a'.repeat(64),
        offer: BASE_OFFER,
        latencyMs: 900,
        modelUsed: 'gemini-3.5-flash-lite',
        inferenceSource: 'in_cloud',
      }),
    ActuaryVerificationError,
  );

  assert.throws(
    () =>
      parseVerifiedActuaryResponse({
        parts: [
          { executableCode: { code: 'print(1)' } },
          { codeExecutionResult: { outcome: 'OUTCOME_OK', output: 'CLEARSIGHT_ACTUARY_JSON:{broken' } },
        ],
        cacheKey: 'a'.repeat(64),
        offer: BASE_OFFER,
        latencyMs: 900,
        modelUsed: 'gemini-3.5-flash-lite',
        inferenceSource: 'in_cloud',
      }),
    ActuaryVerificationError,
  );
});

test('Seam S4.3: Reverse-scans multi-attempt codeExecution parts and extracts the final OUTCOME_OK result', () => {
  const report = parseVerifiedActuaryResponse({
    parts: [
      { executableCode: { code: 'print(1/0)' } },
      { codeExecutionResult: { outcome: 'OUTCOME_FAILED', output: 'ZeroDivisionError' } },
      { text: 'Let me fix the script using decimal.Decimal.' },
      {
        executableCode: {
          code: 'from decimal import Decimal\nprint("CLEARSIGHT_ACTUARY_JSON:...")',
        },
      },
      {
        codeExecutionResult: {
          outcome: 'OUTCOME_OK',
          output:
            'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92,"annualMaxExposure":900.75,"postWindowSteps":[{"month":2,"totalLiability":450.90},{"month":6,"totalLiability":630.82},{"month":12,"totalLiability":900.75}],"lockTriggerRuleTag":"§9.2 10-Day Lock","clauseRefTag":"§9.2 & §14.3","smokingGunQuote":"10-day notice required before Day 14; 50% fee applies thereafter."}\n',
        },
      },
    ],
    cacheKey: 'b'.repeat(64),
    offer: BASE_OFFER,
    latencyMs: 5120,
    modelUsed: 'gemini-3.5-flash-lite',
    inferenceSource: 'in_cloud',
  });

  assert.equal(report.safeCutoffDay, 4);
  assert.equal(report.ambushDay, 5);
  assert.equal(report.ambushLiabilityAmount, 405.92);
  assert.equal(report.jumpRatio, 410);
  assert.ok(report.executedPythonScript.includes('Decimal'));
  assert.ok(report.postWindowSteps[0].totalLiability <= report.postWindowSteps[1].totalLiability);
  assert.ok(report.postWindowSteps[1].totalLiability <= report.postWindowSteps[2].totalLiability);
});

test('Seam S4.4: Uses max(0.01, introPrice) denominator on $0 free-trial offers per SPEC §2.3', () => {
  const report = parseVerifiedActuaryResponse({
    parts: [
      { executableCode: { code: 'from decimal import Decimal' } },
      {
        codeExecutionResult: {
          outcome: 'OUTCOME_OK',
          output:
            'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":7,"ambushDay":8,"ambushLiabilityAmount":1083.00,"annualMaxExposure":1083.00,"postWindowSteps":[],"lockTriggerRuleTag":"§3.1 Lock","clauseRefTag":"§3.1","smokingGunQuote":"3 seats billed upfront."}\n',
        },
      },
    ],
    cacheKey: 'c'.repeat(64),
    offer: { ...BASE_OFFER, introPrice: 0 },
    latencyMs: 3200,
    modelUsed: 'gemini-3.5-flash-lite',
    inferenceSource: 'in_cloud',
  });
  assert.equal(report.jumpRatio, 108300);
});
