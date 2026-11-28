import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActuaryVerificationError,
  buildCloudActuaryPrompt,
  computeAdjustedCliffMetrics,
  computeCompositeActuaryKey,
  createUnassumedOfferContext,
  parseVerifiedActuaryResponse,
} from '../src/core/billingCliffEngine.ts';
import { SPECIMENS } from '../src/core/specimens.ts';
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

test('Seam S4.2: Rejects LLM mental-math JSON or comment-only "# Decimal" spoofing', () => {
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

  // Rejects comment-only `# Decimal("1")` or unused import without `Decimal(...)` arithmetic
  assert.throws(
    () =>
      parseVerifiedActuaryResponse({
        parts: [
          {
            executableCode: {
              code: '# Decimal("1") + Decimal("2")\nfrom decimal import Decimal\nprint("CLEARSIGHT_ACTUARY_JSON:{\\"safeCutoffDay\\":4,\\"ambushDay\\":5,\\"ambushLiabilityAmount\\":405.92}")',
            },
          },
          {
            codeExecutionResult: {
              outcome: 'OUTCOME_OK',
              output: 'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92}',
            },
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
});

test('Seam S4.3: Consolidates multi-cell Python execution and skips failed cells even when thought parts interleave', () => {
  const report = parseVerifiedActuaryResponse({
    parts: [
      { executableCode: { code: 'bad_val = 1 / 0' } },
      { text: 'Thinking about failure...', thought: true },
      { codeExecutionResult: { outcome: 'OUTCOME_FAILED', output: 'ZeroDivisionError' } },
      {
        executableCode: {
          code: [
            'from decimal import Decimal, ROUND_HALF_UP',
            'intro, base, addon = Decimal("0.99"), Decimal("59.99"), Decimal("14.99")',
            'L_m = lambda m: (intro + m * (base + addon) + Decimal("0.50") * (12 - m) * base).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)',
          ].join('\n'),
        },
      },
      { codeExecutionResult: { outcome: 'OUTCOME_OK', output: '' } },
      {
        executableCode: {
          code: 'import json\nprint("CLEARSIGHT_ACTUARY_JSON:...")',
        },
      },
      {
        codeExecutionResult: {
          outcome: 'OUTCOME_OK',
          output:
            'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92,"annualMaxExposure":900.75,"postWindowSteps":[{"month":2,"totalLiability":450.90},{"month":6,"totalLiability":630.84},{"month":12,"totalLiability":900.75}],"lockTriggerRuleTag":"§9.2 10-Day Lock","clauseRefTag":"§9.2 & §14.3","smokingGunQuote":"10-day notice required before Day 14; 50% fee applies thereafter."}\n',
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
  assert.equal(report.annualMaxExposure, 900.75);
  assert.equal(report.postWindowSteps[1].totalLiability, 630.84);
  assert.equal(report.jumpRatio, 410);
  assert.ok(report.executedPythonScript.includes('from decimal import Decimal'));
  assert.ok(!report.executedPythonScript.includes('bad_val'));
});

test('Seam S4.4: Uses max(0.01, introPrice) denominator on $0 free-trial offers per SPEC §2.3', () => {
  const report = parseVerifiedActuaryResponse({
    parts: [
      {
        executableCode: {
          code: 'from decimal import Decimal\ntotal = Decimal("3") * Decimal("29.00") * Decimal("12") + Decimal("39.00")',
        },
      },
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

test('Seam S4.5: All built-in SPECIMENS match exact SHA-256 composite keys, ambushDay == safeCutoffDay + 1, and non-impersonating specimen_baseline tags', async () => {
  for (const [id, spec] of Object.entries(SPECIMENS)) {
    const expectedKey = await computeCompositeActuaryKey(spec.fullTermsText, spec.offerContext);
    assert.equal(
      spec.seedActuary.cacheKey,
      expectedKey,
      `Specimen ${id} cacheKey mismatch vs computeCompositeActuaryKey`,
    );
    assert.equal(
      spec.seedActuary.ambushDay,
      spec.seedActuary.safeCutoffDay + 1,
      `Specimen ${id} violated ambushDay === safeCutoffDay + 1`,
    );
    assert.equal(spec.seedShield.meta.inferenceSource, 'specimen_baseline');
    assert.equal(spec.seedActuary.meta.inferenceSource, 'specimen_baseline');
    assert.equal(spec.seedShield.meta.latencyMs, 0);
    assert.equal(spec.seedActuary.meta.latencyMs, 0);
  }
});

test('Seam S4.6: External URL / custom document prompt injects zero specimen prices and parses noContractFound cleanly', () => {
  const unassumed = createUnassumedOfferContext();
  const prompt = buildCloudActuaryPrompt(unassumed, '', 'https://example.com', {
    unassumedOffer: true,
  });
  assert.ok(!prompt.includes('0.99'));
  assert.ok(!prompt.includes('59.99'));
  assert.ok(!prompt.includes('14.99'));
  assert.ok(prompt.includes('https://example.com'));

  const cleanReport = parseVerifiedActuaryResponse({
    parts: [
      { executableCode: { code: 'import json\nprint("CLEARSIGHT_ACTUARY_JSON:{\\"noContractFound\\":true}")' } },
      {
        codeExecutionResult: {
          outcome: 'OUTCOME_OK',
          output: 'CLEARSIGHT_ACTUARY_JSON:{"noContractFound":true}\n',
        },
      },
    ],
    cacheKey: 'd'.repeat(64),
    offer: unassumed,
    latencyMs: 1400,
    modelUsed: 'gemini-3.5-flash-lite',
    inferenceSource: 'in_cloud',
  });
  assert.equal(cleanReport.noContractFound, true);
  assert.equal(cleanReport.ambushLiabilityAmount, 0);
});

test('Seam S4.7: Airline confirmshaming specimen binds precheckedAddonPrice to +$19 SMS checkbox (keeping Hour 25 cliff at $288 and max exposure at $288 when unchecked)', () => {
  const airline = SPECIMENS['airline-confirmshaming'];
  assert.equal(airline.offerContext.precheckedAddonPrice, 19);
  assert.equal(airline.seedActuary.ambushLiabilityAmount, 288);
  assert.equal(airline.seedActuary.annualMaxExposure, 307);

  // Checked state (0 removed savings): Hr 25 = $288.00, Max Exposure = $307.00
  const whenChecked = computeAdjustedCliffMetrics(airline.seedActuary, 0);
  assert.equal(whenChecked.adjustedAmbush, 288);
  assert.equal(whenChecked.adjustedAnnual, 307);

  // Unchecked state (+$19 SMS removed): Hr 25 stays $288.00 ($250 + $38), Max Exposure drops to $288.00!
  const whenUnchecked = computeAdjustedCliffMetrics(airline.seedActuary, airline.offerContext.precheckedAddonPrice);
  assert.equal(whenUnchecked.adjustedAmbush, 288);
  assert.equal(whenUnchecked.adjustedAnnual, 288);

  // Specimen 1 monthly add-on ($14.99/mo): Day 5 drops $405.92 -> $390.93, Year drops $900.75 -> $720.87
  const annual = SPECIMENS['annual-clawback'];
  const annualUnchecked = computeAdjustedCliffMetrics(annual.seedActuary, annual.offerContext.precheckedAddonPrice);
  assert.equal(annualUnchecked.adjustedAmbush, 390.93);
  assert.equal(annualUnchecked.adjustedAnnual, 720.87);
});
