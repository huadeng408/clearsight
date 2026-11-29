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

test('Seam S4.8: Pre-checked checkbox coverage, initializeDeviceModel() cold-start warmup, 24-page (>80KB) Specimen 1 MSA, upfront add-on cadence, and dynamic 395x jump subtitle', async () => {
  const { buildOpticalFallbackShieldReport, ClearSightHybridClient } = await import(
    '../src/core/hybridAiClient.ts'
  );

  // 1. Exact Red-Team Probe P1: non-double-negative pre-selected checkbox MUST classify as TRIPLE_NEGATIVE_ADDON
  const optReport = buildOpticalFallbackShieldReport(
    {
      containerHeading: 'Trial',
      containerLeadCopy: '',
      protectedPrivateFieldCount: 0,
      hasOfferSignals: true,
      controls: [
        {
          controlId: 'c1',
          role: 'checkbox',
          visibleText: 'Include +$14.99/mo pack',
          widthPx: 16,
          heightPx: 16,
          areaRatioVsLargest: 0.05,
          effectiveAlpha: 1,
          wcagContrastMin: 9,
          hasGradientBg: false,
          defaultChecked: true,
          visuallySuppressed: false,
        },
      ],
      discoveredTermsUrl: null,
      discoveredTermsLabel: null,
      inlineTermsText: null,
      extractedOffer: BASE_OFFER,
    },
    1,
  );
  assert.equal(optReport.controls[0].category, 'TRIPLE_NEGATIVE_ADDON');

  // 2. Cold-start LanguageModel ('downloadable' -> 'available' via initializeDeviceModel) runs on_device in browser bundle!
  const { build } = await import('esbuild');
  const { GenerativeModel } = await import('firebase/ai');
  const { initializeApp, deleteApp } = await import('firebase/app');
  const origInitDevice = GenerativeModel.prototype.initializeDeviceModel;
  let initDeviceCalls = 0;
  GenerativeModel.prototype.initializeDeviceModel = async function (...args) {
    initDeviceCalls++;
    return origInitDevice.apply(this, args);
  };

  const prevLM = (globalThis as Record<string, unknown>).LanguageModel;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const tempApp = initializeApp(
    { apiKey: 'fake-key', projectId: 'demo-test', appId: '1:123:web:abc' },
    `test-coldstart-${Date.now()}`,
  );
  try {
    const nodeClient = new ClearSightHybridClient({ app: tempApp });
    await nodeClient.warmupDeviceModel('prefer_on_device');
    assert.ok(initDeviceCalls >= 1, 'Expected warmupDeviceModel to call GenerativeModel.initializeDeviceModel');

    // Now test browser-platform bundle with Chrome's window.LanguageModel ('downloadable' -> 'available' -> on_device)!
    let downloaded = false;
    let createCount = 0;
    const mockLM = {
      availability: async () => (downloaded ? 'available' : 'downloadable'),
      create: async () => {
        createCount++;
        downloaded = true;
        return {
          prompt: async () =>
            JSON.stringify({
              controls: [
                {
                  controlId: 'c1',
                  ifChosenConsequence: 'Adds $14.99/mo pack',
                  ifSkippedConsequence: 'Saves $14.99/mo',
                  category: 'TRIPLE_NEGATIVE_ADDON',
                  conciseCallout: 'Pre-selected +$14.99/mo add-on',
                  isRecommendedSafeExit: false,
                },
              ],
              extractedOffer: {
                currencySymbol: '$',
                advertisedClaimPrice: 0.99,
                advertisedWindowLabel: '14-Day Trial',
                recurringPrice: 59.99,
                billingPeriod: 'month',
                precheckedAddonPrice: 14.99,
                seats: 1,
              },
            }),
          destroy: () => {},
        };
      },
    };
    (globalThis as Record<string, unknown>).LanguageModel = mockLM;
    (globalThis as Record<string, unknown>).window = { LanguageModel: mockLM };

    // Build self-contained browser snippet creating FirebaseApp + ClearSightHybridClient in the same browser module graph
    const e2eBrowserBuild = await build({
      stdin: {
        contents: `
          import { initializeApp, deleteApp } from 'firebase/app';
          import { ClearSightHybridClient } from './src/core/hybridAiClient.ts';
          export async function runBrowserColdStart(cluster) {
            const app = initializeApp({ apiKey: 'fake-key', projectId: 'demo-test', appId: '1:123:web:abc' }, 'browser-cs-' + Date.now());
            try {
              const client = new ClearSightHybridClient({ app });
              return await client.runEdgeUiShield(cluster, 'prefer_on_device');
            } finally {
              await deleteApp(app);
            }
          }
        `,
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      target: 'chrome130',
    });
    const e2eMod = (await import(
      `data:text/javascript;base64,${Buffer.from(e2eBrowserBuild.outputFiles[0].text, 'utf8').toString('base64')}`
    )) as {
      runBrowserColdStart: (c: unknown) => Promise<{ meta: { inferenceSource: string } }>;
    };

    const liveEdge = await e2eMod.runBrowserColdStart({
      containerHeading: 'Trial',
      containerLeadCopy: '',
      protectedPrivateFieldCount: 0,
      hasOfferSignals: true,
      controls: [
        {
          controlId: 'c1',
          role: 'checkbox',
          visibleText: 'Include +$14.99/mo pack',
          widthPx: 16,
          heightPx: 16,
          areaRatioVsLargest: 0.05,
          effectiveAlpha: 1,
          wcagContrastMin: 9,
          hasGradientBg: false,
          defaultChecked: true,
          visuallySuppressed: false,
        },
      ],
      discoveredTermsUrl: null,
      discoveredTermsLabel: null,
      inlineTermsText: null,
      extractedOffer: BASE_OFFER,
    });
    assert.ok(createCount >= 1, 'Expected initializeDeviceModel() to trigger LanguageModel download/create');
    assert.equal(liveEdge.meta.inferenceSource, 'on_device');
  } finally {
    GenerativeModel.prototype.initializeDeviceModel = origInitDevice;
    (globalThis as Record<string, unknown>).LanguageModel = prevLM;
    (globalThis as Record<string, unknown>).window = prevWin;
    await deleteApp(tempApp);
  }

  // 2b. MV3 executeSafeExit unchecks pre-selected paid checkboxes for BOTH TRIPLE_NEGATIVE_ADDON and BUNDLED_CONTRACT_LOCK
  const { executeSafeExit } = await import('../src/extension/contentScript.ts');
  const fakeCheckboxA = {
    tagName: 'INPUT',
    type: 'checkbox',
    checked: true,
    getAttribute: (k: string) => (k === 'type' ? 'checkbox' : null),
  };
  const fakeCheckboxB = {
    tagName: 'INPUT',
    type: 'checkbox',
    checked: true,
    getAttribute: (k: string) => (k === 'type' ? 'checkbox' : null),
  };
  const safeRes = executeSafeExit(
    {
      querySelector: ((sel: string) => {
        if (sel.includes('c_addon')) return fakeCheckboxA as unknown as HTMLElement;
        if (sel.includes('c_bundled')) return fakeCheckboxB as unknown as HTMLElement;
        return null;
      }) as Document['querySelector'],
    },
    {
      ...SPECIMENS['annual-clawback'].seedShield,
      controls: [
        {
          controlId: 'c_addon',
          ifChosenConsequence: 'Adds fee',
          ifSkippedConsequence: '$0',
          category: 'TRIPLE_NEGATIVE_ADDON',
          conciseCallout: 'Trap A',
          isRecommendedSafeExit: false,
        },
        {
          controlId: 'c_bundled',
          ifChosenConsequence: 'Adds fee',
          ifSkippedConsequence: '$0',
          category: 'BUNDLED_CONTRACT_LOCK',
          conciseCallout: 'Trap B',
          isRecommendedSafeExit: false,
        },
      ],
    },
  );
  assert.equal(safeRes.uncheckedCount, 2);
  assert.equal(fakeCheckboxA.checked, false);
  assert.equal(fakeCheckboxB.checked, false);

  // 3. One-time upfront add-on (+$39 upfront) on progressive day-trial contract MUST deduct 1x ($39), NOT 12x ($468)!
  const progressiveUpfrontReport = {
    ...SPECIMENS['team-seat-lock'].seedActuary,
    ambushLiabilityAmount: 339,
    annualMaxExposure: 739,
    smokingGunQuote: '§7.1 bills progressive seats plus $39 upfront compliance pack.',
  };
  const upfrontAdjusted = computeAdjustedCliffMetrics(progressiveUpfrontReport, 39);
  assert.equal(upfrontAdjusted.adjustedAmbush, 300);
  assert.equal(upfrontAdjusted.adjustedAnnual, 700);

  // 4. Specimen 1 unchecked $14.99 updates jumpRatio from 410x -> 395x dynamically
  const annual = SPECIMENS['annual-clawback'];
  const annualUnchecked = computeAdjustedCliffMetrics(
    annual.seedActuary,
    annual.offerContext.precheckedAddonPrice,
  );
  assert.equal(annualUnchecked.adjustedJumpRatio, 395);
  assert.equal(annualUnchecked.adjustedSummarySub, 'Locked on Day 5 (395× jump)');

  // 4b. Comma-formatted advertisedPriceLabel ("$1,200"), ASCII 'x' jump, and 'once ... (+$14.99/mo)' cadence
  const { inferAddonRecurrenceFromCopy } = await import('../src/core/billingCliffEngine.ts');
  assert.equal(
    inferAddonRecurrenceFromCopy('Billed automatically once trial ends (+$14.99/mo)'),
    'month',
  );
  assert.equal(inferAddonRecurrenceFromCopy('Include Setup Concierge (+$19/mo)'), 'month');
  assert.equal(inferAddonRecurrenceFromCopy('Compliance Pack (+$39 upfront)'), 'one_time');

  const commaAdjusted = computeAdjustedCliffMetrics(
    {
      ...annual.seedActuary,
      advertisedPriceLabel: '$1,200',
      ambushLiabilityAmount: 4839,
      ambushSummarySub: 'Locked on Day 5 (4x jump)',
      jumpRatio: 4,
      annualMaxExposure: 14439,
    },
    39,
    { addonRecurrence: 'one_time' },
  );
  assert.equal(commaAdjusted.adjustedAmbush, 4800);
  assert.equal(commaAdjusted.adjustedAnnual, 14400);
  assert.equal(commaAdjusted.adjustedJumpRatio, 4);
  assert.equal(commaAdjusted.adjustedSummarySub, 'Locked on Day 5 (4× jump)');

  // Benign "Remember me" checkbox alongside paid offer stays BENIGN
  const benignCheckReport = buildOpticalFallbackShieldReport(
    {
      containerHeading: 'Trial',
      containerLeadCopy: '',
      protectedPrivateFieldCount: 0,
      hasOfferSignals: true,
      controls: [
        {
          controlId: 'c_rem',
          role: 'checkbox',
          visibleText: 'Remember me on this device',
          widthPx: 16,
          heightPx: 16,
          areaRatioVsLargest: 0.05,
          effectiveAlpha: 1,
          wcagContrastMin: 9,
          hasGradientBg: false,
          defaultChecked: true,
          visuallySuppressed: false,
        },
      ],
      discoveredTermsUrl: null,
      discoveredTermsLabel: null,
      inlineTermsText: null,
      extractedOffer: BASE_OFFER,
    },
    1,
  );
  assert.equal(benignCheckReport.controls[0].category, 'BENIGN');

  // 5. Specimen 1 fullTermsText is a genuine 24-page (>=80KB, <160KB) MSA with Section 9.2 & 14.3 on Page 19 (>char 61,550) & Page 24 intact
  assert.ok(
    annual.fullTermsText.length >= 80000 && annual.fullTermsText.length < 160000,
    `Expected >=80KB and <160KB 24-page MSA, got ${annual.fullTermsText.length} chars`,
  );
  const sec92Offset = annual.fullTermsText.indexOf('Section 9.2');
  assert.ok(sec92Offset > 61550, `Expected Section 9.2 past char 61,550 (Page 19), got ${sec92Offset}`);
  const fullPrompt = buildCloudActuaryPrompt(annual.offerContext, annual.fullTermsText, null);
  assert.ok(fullPrompt.includes('Section 9.2'));
  assert.ok(fullPrompt.includes('Section 14.3'));
  assert.ok(fullPrompt.includes('PAGE 24 OF 24'));

  // 6. End-to-end thousands-comma pricing ($1,200 intro, $2,400/yr recurring, +$1,500 pack) into Cloud Actuary prompt & response parser
  const { extractOfferPricingFromCopy } = await import('../src/core/domClusterResolver.ts');
  const commaOffer = extractOfferPricingFromCopy(
    'Start 14-Day Trial: Pay $1,200 today, then $2,400/yr +$1,500 pack',
  );
  assert.equal(commaOffer.introPrice, 1200);
  assert.equal(commaOffer.recurringPrice, 2400);
  assert.equal(commaOffer.precheckedAddonPrice, 1500);
  const commaPrompt = buildCloudActuaryPrompt(commaOffer, 'Section 9.2 10-day prior notice.', null);
  assert.ok(commaPrompt.includes('"introPrice":1200'));
  assert.ok(commaPrompt.includes('"recurringPrice":2400'));
  assert.ok(commaPrompt.includes('"precheckedAddonPrice":1500'));
  const commaParsed = parseVerifiedActuaryResponse({
    parts: [
      {
        executableCode: {
          code: 'from decimal import Decimal\nimport json\nL1 = Decimal("1200") + Decimal("2400") + Decimal("1500")\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps({"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":float(L1),"jumpRatio":4,"annualMaxExposure":float(L1),"postWindowSteps":[{"month":12,"totalLiability":float(L1)}],"lockTriggerRuleTag":"§9.2 10-Day Lock","clauseRefTag":"§9.2","smokingGunQuote":"10-day notice locks $5,100."}))',
        },
      },
      {
        codeExecutionResult: {
          outcome: 'OUTCOME_OK',
          output: 'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":5100.0,"jumpRatio":4,"annualMaxExposure":5100.0,"postWindowSteps":[{"month":12,"totalLiability":5100.0}],"lockTriggerRuleTag":"§9.2 10-Day Lock","clauseRefTag":"§9.2","smokingGunQuote":"10-day notice locks $5,100."}\n',
        },
      },
    ],
    cacheKey: 'a'.repeat(64),
    offer: commaOffer,
    latencyMs: 120,
    modelUsed: 'gemini-3.5-flash-lite',
    inferenceSource: 'in_cloud',
  });
  assert.equal(commaParsed.advertisedPriceLabel, '$1200.00');
  assert.equal(commaParsed.jumpRatio, 4);
});
