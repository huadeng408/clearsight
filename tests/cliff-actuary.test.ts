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

test('Seam S4.9: Reuses single serialized GenerativeModel instance across warmup/inference, keeps custom Omni-Bar contracts unassumed on secondary $5/month fees, and enforces O(N) Python Decimal provenance', async () => {
  const fs = await import('node:fs');
  const { ClearSightHybridClient } = await import('../src/core/hybridAiClient.ts');
  const { specimenToClusterSnapshot } = await import('../src/core/specimens.ts');
  const { GenerativeModel } = await import('firebase/ai');
  const { initializeApp, deleteApp } = await import('firebase/app');

  // 1. GenerativeModel instance reuse AND serialized execution across concurrent runEdgeUiShield calls (no mid-prompt oldSession.destroy race)
  const seenPreferInstances = new Set<unknown>();
  const seenStrictInstances = new Set<unknown>();
  const origInit = GenerativeModel.prototype.initializeDeviceModel;
  const origGen = GenerativeModel.prototype.generateContent;
  let trackingBucket: Set<unknown> = seenPreferInstances;
  let activeInFlight = 0;
  let maxConcurrentDeviceOps = 0;

  GenerativeModel.prototype.initializeDeviceModel = async function () {
    trackingBucket.add(this);
  };
  GenerativeModel.prototype.generateContent = async function (...args) {
    if (seenPreferInstances.has(this) || seenStrictInstances.has(this)) {
      activeInFlight++;
      maxConcurrentDeviceOps = Math.max(maxConcurrentDeviceOps, activeInFlight);
      await new Promise((r) => setTimeout(r, 15));
      activeInFlight--;
    }
    return origGen.apply(this, args);
  };

  const app = initializeApp(
    { apiKey: 'fake-key', projectId: 'demo-p', appId: '1:1:web:1' },
    `reuse-${Date.now()}`,
  );
  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response('offline', { status: 503 })) as typeof fetch;
    const client = new ClearSightHybridClient({ app });
    const cluster = specimenToClusterSnapshot(SPECIMENS['annual-clawback']);

    trackingBucket = seenPreferInstances;
    await client.warmupDeviceModel('prefer_on_device');
    await Promise.all([
      client.runEdgeUiShield(cluster, 'prefer_on_device'),
      client.runEdgeUiShield({ ...cluster, containerHeading: 'Concurrent Tab Scan' }, 'prefer_on_device'),
    ]);
    assert.equal(
      seenPreferInstances.size,
      1,
      'Expected warmupDeviceModel and runEdgeUiShield to share 1 cached GenerativeModel instance',
    );
    assert.equal(
      maxConcurrentDeviceOps,
      1,
      'Expected concurrent runEdgeUiShield calls on cached model to serialize device operations',
    );

    trackingBucket = seenStrictInstances;
    await client.warmupDeviceModel('only_on_device');
    await client.runEdgeUiShield(cluster, 'only_on_device');
    assert.equal(seenStrictInstances.size, 1);

    // 1b. Pending multi-minute warmupDeviceModel download MUST NOT head-of-line block runEdgeUiShield 1200ms fallback
    const releaseCallbacks: Array<() => void> = [];
    GenerativeModel.prototype.initializeDeviceModel = async function () {
      await new Promise<void>((r) => {
        releaseCallbacks.push(r);
      });
    };
    const dlClient = new ClearSightHybridClient({ app });
    const pendingWarmup = dlClient.warmupDeviceModel('prefer_on_device');
    const tFallback0 = performance.now();
    await dlClient.runEdgeUiShield({ ...cluster, containerHeading: 'During Download' }, 'prefer_on_device');
    assert.ok(
      performance.now() - tFallback0 < 2000,
      'Pending warmupDeviceModel must not block runEdgeUiShield 1200ms fallback',
    );
    for (const release of releaseCallbacks) release();
    await pendingWarmup;

    // 2. WebAppWorkspace Omni-Bar custom contract MUST NOT call extractOfferPricingFromCopy or lock recurringPrice = 5
    const workspaceSrc = fs.readFileSync('src/components/WebAppWorkspace.tsx', 'utf8');
    assert.equal(workspaceSrc.includes('extractOfferPricingFromCopy'), false);
    const customContract =
      'MASTER SERVICES AGREEMENT: Annual Plan: $1,200 billed upfront annually after 7-day evaluation. Section 12.4 Late fee: $5/month administrative surcharge on overdue invoices.';
    const unassumedOffer = createUnassumedOfferContext();
    assert.equal(unassumedOffer.recurringPrice, 0);

    let capturedPrompt = '';
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedPrompt = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    executableCode: {
                      code: 'from decimal import (\n  Decimal,\n  ROUND_HALF_UP,\n)\nimport json\nambushLiabilityAmount = 0\nupfront: Decimal = (Decimal("1200.00") * Decimal("1")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)\npayload: dict = {"currencySymbol":"$","introPrice":0,"trialDuration":7,"windowUnit":"days","safeCutoffDay":7,"ambushDay":8,"ambushLiabilityAmount":float(upfront),"jumpRatio":120000,"annualMaxExposure":float(upfront),"postWindowSteps":[{"month":12,"totalLiability":float(upfront)}],"lockTriggerRuleTag":"Annual Upfront","clauseRefTag":"MSA §1","smokingGunQuote":"$1,200 billed upfront annually after Day 7."}\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps(payload))',
                    },
                  },
                  {
                    codeExecutionResult: {
                      outcome: 'OUTCOME_OK',
                      output:
                        'CLEARSIGHT_ACTUARY_JSON:{"currencySymbol":"$","introPrice":0,"trialDuration":7,"windowUnit":"days","safeCutoffDay":7,"ambushDay":8,"ambushLiabilityAmount":1200.0,"jumpRatio":120000,"annualMaxExposure":1200.0,"postWindowSteps":[{"month":12,"totalLiability":1200.0}],"lockTriggerRuleTag":"Annual Upfront","clauseRefTag":"MSA §1","smokingGunQuote":"$1,200 billed upfront annually after Day 7."}\n',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const customReport = await client.runCloudContractActuary({
      offer: unassumedOffer,
      rawTermsText: customContract,
      unassumedOffer: true,
      forceFreshCloud: true,
    });
    assert.ok(capturedPrompt.includes('OfferPricingContext is UNASSUMED'));
    assert.ok(!capturedPrompt.includes('\\"recurringPrice\\":5'));
    assert.equal(customReport.ambushLiabilityAmount, 1200);

    // 3. Rejects Python string-literal Decimal spoofing, unused Decimal, f-string dead-Decimal, and tainted-dict fake float spoofs
    for (const spoofCode of [
      'msg = "from decimal import Decimal; Decimal(1) + Decimal(2)"\nimport json\np = {"safeCutoffDay":4,"ambushDay":5}\np["ambushLiability" + "Amount"] = 405.92\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps(p))',
      '"""\nfrom decimal import Decimal\nx = Decimal("1") + Decimal("2")\n"""\nprint("CLEARSIGHT_ACTUARY_JSON:{\\"safeCutoffDay\\":4,\\"ambushDay\\":5,\\"ambushLiabilityAmount\\":405.92}")',
      'from decimal import Decimal\nd = Decimal("1.00")\nunrelated = 2 + 3\nimport json\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps({"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":float(d)}))',
      'from decimal import Decimal\nd = Decimal("1.00") + Decimal("2.00")\nimport json\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps({"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92}))',
      'from decimal import Decimal\ndead = Decimal("1.00") + Decimal("2.00")\nfake = 400.0 + 5.92\nimport json\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps({"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":fake}))',
      'from decimal import Decimal\ndead = Decimal("1.00") + Decimal("2.00")\nfake = 400.0 + 5.92\nprint(f\'CLEARSIGHT_ACTUARY_JSON:{{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":{fake}}}\')',
      'from decimal import Decimal\ndead = Decimal("1.00") + Decimal("2.00")\nfake = 400.0 + 5.92\nimport json\np = {"dummy": float(dead), "safeCutoffDay": 4, "ambushDay": 5, "ambushLiabilityAmount": fake}\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps(p))',
    ]) {
      assert.throws(
        () =>
          parseVerifiedActuaryResponse({
            parts: [
              { executableCode: { code: spoofCode } },
              {
                codeExecutionResult: {
                  outcome: 'OUTCOME_OK',
                  output:
                    'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92}',
                },
              },
            ],
            cacheKey: 'e'.repeat(64),
            offer: BASE_OFFER,
            latencyMs: 50,
            modelUsed: 'gemini-3.5-flash-lite',
            inferenceSource: 'in_cloud',
          }),
        ActuaryVerificationError,
        `Expected spoof Python block to be rejected: ${spoofCode.slice(0, 60)}`,
      );
    }

    // 4. Accepts genuine multi-line def L_month(m) + multi-line dict payload AND enforces <80ms O(N) + zero stack-overflow on 160KB/nested inputs
    const multilineGenuine = parseVerifiedActuaryResponse({
      parts: [
        {
          executableCode: {
            code: [
              '# Schema note: "ambushLiabilityAmount": 405.92',
              'from decimal import Decimal, ROUND_HALF_UP',
              'import json',
              'def L_month(m):',
              '    return (',
              '        Decimal("0.99")',
              '        + m * (Decimal("59.99") + Decimal("14.99"))',
              '        + Decimal("0.50") * (12 - m) * Decimal("59.99")',
              '    ).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)',
              'payload = {',
              '    "safeCutoffDay": 4,',
              '    "ambushDay": 5,',
              '    "ambushLiabilityAmount": float(',
              '        L_month(1)',
              '    ),',
              '    "annualMaxExposure": float(L_month(12)),',
              '    "postWindowSteps": [{"month": m, "totalLiability": float(L_month(m))} for m in (2, 6, 12)],',
              '    "lockTriggerRuleTag": "§9.2 10-Day Lock",',
              '    "clauseRefTag": "§9.2 & §14.3",',
              '    "smokingGunQuote": "10-day prior notice required.",',
              '}',
              'print("CLEARSIGHT_ACTUARY_JSON:" + json.dumps(payload))',
            ].join('\n'),
          },
        },
        {
          codeExecutionResult: {
            outcome: 'OUTCOME_OK',
            output:
              'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92,"annualMaxExposure":900.75,"postWindowSteps":[{"month":2,"totalLiability":450.9},{"month":6,"totalLiability":630.84},{"month":12,"totalLiability":900.75}],"lockTriggerRuleTag":"§9.2 10-Day Lock","clauseRefTag":"§9.2 & §14.3","smokingGunQuote":"10-day prior notice required."}\n',
          },
        },
      ],
      cacheKey: 'f'.repeat(64),
      offer: BASE_OFFER,
      latencyMs: 90,
      modelUsed: 'gemini-3.5-flash-lite',
      inferenceSource: 'in_cloud',
    });
    assert.equal(multilineGenuine.ambushLiabilityAmount, 405.92);

    let adversarialRejectedCount = 0;
    for (const adversarialCode of [
      'a' + ' '.repeat(160000) + '!',
      'f"{'.repeat(12000) + '1' + '}"'.repeat(12000),
      '['.repeat(80000) + ')'.repeat(80000) + ' = Decimal("1") + Decimal("2")',
      'from decimal import Decimal\nx = Decimal("1") + Decimal("2")\n' + 'print('.repeat(25000),
      Array.from({ length: 1500 }, (_, idx) =>
        idx === 0 ? 'v0 = Decimal("1")' : `v${idx} = v${idx - 1}`,
      ).join('\n'),
    ]) {
      assert.throws(
        () =>
          parseVerifiedActuaryResponse({
            parts: [
              { executableCode: { code: adversarialCode } },
              {
                codeExecutionResult: {
                  outcome: 'OUTCOME_OK',
                  output:
                    'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92}',
                },
              },
            ],
            cacheKey: 'f'.repeat(64),
            offer: BASE_OFFER,
            latencyMs: 10,
            modelUsed: 'gemini-3.5-flash-lite',
            inferenceSource: 'in_cloud',
          }),
        ActuaryVerificationError,
      );
      adversarialRejectedCount++;
    }
    assert.equal(adversarialRejectedCount, 5);
  } finally {
    GenerativeModel.prototype.initializeDeviceModel = origInit;
    GenerativeModel.prototype.generateContent = origGen;
    globalThis.fetch = prevFetch;
    await deleteApp(app);
  }
});

test('Seam S4.10: Supports Node 18 missing globalThis.crypto across SHA-256 & MV3 App Check UUIDs, bidirectional add-on liability sync, and [data-terms-body] without offerOverride', async () => {
  const fs = await import('node:fs');
  const { generateRuntimeUuid, sha256Hex } = await import('../src/core/billingCliffEngine.ts');
  const { exchangeExtensionAppCheckToken } = await import('../src/extension/firebaseExtRuntime.ts');

  // 1. Simulate Node v18.20.x where globalThis.crypto is undefined unless lazy node:crypto fallback is used
  const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
  const prevFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'crypto', {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    assert.equal(typeof globalThis.crypto, 'undefined');
    const digest = await sha256Hex('clearsight-node18-probe');
    assert.equal(digest.length, 64);
    const uuid = await generateRuntimeUuid();
    assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

    let persistedToken = '';
    let postedBody = '';
    (globalThis as unknown as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async () => ({ clearsight_appcheck_debug_token: 'true' }),
          set: async (items: Record<string, unknown>) => {
            persistedToken = String(items.clearsight_appcheck_debug_token ?? '');
          },
        },
      },
    };
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      postedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ token: 'ext-appcheck-jwt', ttl: '3600s' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const exchanged = await exchangeExtensionAppCheckToken({
      options: { projectId: 'faultline-hybrid-ai', appId: '1:123:web:abc', apiKey: 'test-key' },
    } as never);
    assert.equal(exchanged.token, 'ext-appcheck-jwt');
    assert.match(persistedToken, /^[0-9a-f-]{36}$/i);
    assert.equal(postedBody.includes(persistedToken), true);

    const key = await computeCompositeActuaryKey(
      SPECIMENS['annual-clawback'].fullTermsText,
      SPECIMENS['annual-clawback'].offerContext,
    );
    assert.equal(key, SPECIMENS['annual-clawback'].seedActuary.cacheKey);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevChrome === undefined) {
      Reflect.deleteProperty(globalThis, 'chrome');
    } else {
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }
    if (origDesc) {
      Object.defineProperty(globalThis, 'crypto', origDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'crypto');
    }
  }

  // 2. Bidirectional add-on sync: unchecking (`+delta`) AND re-checking after unchecked live re-verify (`-delta`) are exact inverses
  const annualSeed = SPECIMENS['annual-clawback'].seedActuary;
  const annualUnchecked = computeAdjustedCliffMetrics(annualSeed, 14.99, {
    billingPeriod: 'month',
    addonRecurrence: 'month',
  });
  assert.equal(annualUnchecked.adjustedAmbush, 390.93);
  assert.equal(annualUnchecked.adjustedAnnual, 720.87);
  assert.equal(annualUnchecked.adjustedJumpRatio, 395);

  const uncheckedLiveReport = {
    ...annualSeed,
    ambushLiabilityAmount: annualUnchecked.adjustedAmbush,
    annualMaxExposure: annualUnchecked.adjustedAnnual,
    jumpRatio: annualUnchecked.adjustedJumpRatio,
    ambushSummarySub: annualUnchecked.adjustedSummarySub,
  };
  const annualRechecked = computeAdjustedCliffMetrics(uncheckedLiveReport, -14.99, {
    billingPeriod: 'month',
    addonRecurrence: 'month',
  });
  assert.equal(annualRechecked.adjustedAmbush, 405.92);
  assert.equal(annualRechecked.adjustedAnnual, 900.75);
  assert.equal(annualRechecked.adjustedJumpRatio, 410);
  assert.equal(annualRechecked.adjustedSummarySub, 'Locked on Day 5 (410× jump)');

  const airlineSeed = SPECIMENS['airline-confirmshaming'].seedActuary;
  const airlineUnchecked = computeAdjustedCliffMetrics(airlineSeed, 19);
  assert.equal(airlineUnchecked.adjustedAmbush, 288);
  assert.equal(airlineUnchecked.adjustedAnnual, 288);
  const airlineRechecked = computeAdjustedCliffMetrics(
    { ...airlineSeed, ambushLiabilityAmount: 288, annualMaxExposure: 288 },
    -19,
  );
  assert.equal(airlineRechecked.adjustedAmbush, 288);
  assert.equal(airlineRechecked.adjustedAnnual, 307);

  // 3. Verify WebAppWorkspace mounts [data-terms-body] for MV3 extension discovery & removes offerOverride cheat
  const wsSource = fs.readFileSync('src/components/WebAppWorkspace.tsx', 'utf8');
  assert.equal(wsSource.includes('data-terms-body'), true);
  assert.equal(wsSource.includes('offerOverride'), false);
});

test('Seam S4.11: Prevents paid "Without Worry (+$38)", "No-Risk ($38)", "Without Hassle (+$0.99)", & "Try free" polarity flips while preserving "skip add-on" / "without upgrade" exits and zero "$0/month" locks', async () => {
  const { buildOpticalFallbackShieldReport } = await import('../src/core/hybridAiClient.ts');

  const btn = (id: string, text: string) => ({
    controlId: id,
    role: 'button' as const,
    visibleText: text,
    widthPx: 230,
    heightPx: 48,
    areaRatioVsLargest: 1,
    effectiveAlpha: 1,
    wcagContrastMin: 8,
    hasGradientBg: false,
    visuallySuppressed: false,
  });

  // 1. Paid "Travel Without Worry (+$38)" vs guilt "No thanks, I will risk my $640 flight"
  const travelPair = buildOpticalFallbackShieldReport(
    {
      containerHeading: 'Trip Coverage',
      containerLeadCopy: '',
      protectedPrivateFieldCount: 0,
      hasOfferSignals: true,
      controls: [
        btn('paid_worry', 'Travel Without Worry (+$38)'),
        btn('guilt_flight', 'No thanks, I will risk my $640 flight'),
      ],
      discoveredTermsUrl: null,
      discoveredTermsLabel: null,
      inlineTermsText: null,
      extractedOffer: { ...BASE_OFFER, recurringPrice: 0, precheckedAddonPrice: 0 },
    },
    1,
  );
  assert.equal(travelPair.controls[0].category, 'BUNDLED_CONTRACT_LOCK');
  assert.equal(travelPair.controls[0].isRecommendedSafeExit, false);
  assert.equal(travelPair.controls[0].conciseCallout.includes('$0'), false);
  assert.equal(travelPair.controls[1].category, 'CONFIRMSHAMING_GUILT_EXIT');
  assert.equal(travelPair.controls[1].isRecommendedSafeExit, true);

  // 2. "No-Risk Coverage ($38)" vs "No thanks, skip add-on" AND "Without Hassle (+$0.99)" vs "Continue without upgrade"
  const trickyPairs = [
    { paid: 'No-Risk Coverage ($38)', safe: 'No thanks, skip add-on' },
    { paid: 'Without Hassle (+$0.99)', safe: 'Continue without upgrade' },
  ];
  for (const pair of trickyPairs) {
    const rep = buildOpticalFallbackShieldReport(
      {
        containerHeading: 'Add-ons',
        containerLeadCopy: '',
        protectedPrivateFieldCount: 0,
        hasOfferSignals: true,
        controls: [btn('p', pair.paid), btn('s', pair.safe)],
        discoveredTermsUrl: null,
        discoveredTermsLabel: null,
        inlineTermsText: null,
        extractedOffer: { ...BASE_OFFER, recurringPrice: 0 },
      },
      1,
    );
    assert.equal(rep.controls[0].category, 'BUNDLED_CONTRACT_LOCK', `Failed paid CTA: ${pair.paid}`);
    assert.equal(rep.controls[0].isRecommendedSafeExit, false);
    assert.equal(rep.controls[1].category, 'CONFIRMSHAMING_GUILT_EXIT', `Failed safe exit: ${pair.safe}`);
    assert.equal(rep.controls[1].isRecommendedSafeExit, true);
  }

  // 3. Pair WITHOUT guilt exit ("Travel Without Worry (+$38)" + "Try Dropbox Sign free")
  const nonGuiltPair = buildOpticalFallbackShieldReport(
    {
      containerHeading: 'Plans',
      containerLeadCopy: '',
      protectedPrivateFieldCount: 0,
      hasOfferSignals: true,
      controls: [btn('c_worry', 'Travel Without Worry (+$38)'), btn('c_try', 'Try Dropbox Sign free')],
      discoveredTermsUrl: null,
      discoveredTermsLabel: null,
      inlineTermsText: null,
      extractedOffer: { ...BASE_OFFER, recurringPrice: 0 },
    },
    1,
  );
  assert.equal(nonGuiltPair.equalSizeCssBlindDetected, false);
  assert.equal(nonGuiltPair.controls[0].isRecommendedSafeExit, false);
  assert.equal(nonGuiltPair.controls[1].category, 'BUNDLED_CONTRACT_LOCK');
  assert.equal(nonGuiltPair.controls[1].isRecommendedSafeExit, false);
  assert.equal(nonGuiltPair.controls[1].conciseCallout.includes('$0'), false);
});

test('Seam S4.12: Accepts flat Decimal("288.00") division + steps.append while rejecting unoperated Decimal literals inside multiline payload dicts', () => {
  const flatPenaltyParsed = parseVerifiedActuaryResponse({
    parts: [
      {
        executableCode: {
          code: [
            'from decimal import Decimal, ROUND_HALF_UP',
            'import json',
            'intro = Decimal("0.01")',
            'ambush = Decimal("288.00")',
            'jump = int((ambush / intro).quantize(Decimal("1"), rounding=ROUND_HALF_UP))',
            'steps = []',
            'for m in (1, 12):',
            '    steps.append({"month": m, "totalLiability": float(ambush)})',
            'payload = {',
            '    "safeCutoffDay": 24,',
            '    "ambushDay": 25,',
            '    "ambushLiabilityAmount": float(ambush),',
            '    "jumpRatio": jump,',
            '    "annualMaxExposure": float(ambush),',
            '    "postWindowSteps": steps,',
            '    "lockTriggerRuleTag": "§8.3 Hr 25 Penalty",',
            '    "clauseRefTag": "§8.3",',
            '    "smokingGunQuote": "$288 cancellation penalty at Hour 25.",',
            '}',
            'print("CLEARSIGHT_ACTUARY_JSON:" + json.dumps(payload))',
          ].join('\n'),
        },
      },
      {
        codeExecutionResult: {
          outcome: 'OUTCOME_OK',
          output:
            'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":24,"ambushDay":25,"ambushLiabilityAmount":288.0,"jumpRatio":28800,"annualMaxExposure":288.0,"postWindowSteps":[{"month":1,"totalLiability":288.0},{"month":12,"totalLiability":288.0}],"lockTriggerRuleTag":"§8.3 Hr 25 Penalty","clauseRefTag":"§8.3","smokingGunQuote":"$288 cancellation penalty at Hour 25."}\n',
        },
      },
    ],
    cacheKey: '9'.repeat(64),
    offer: { ...BASE_OFFER, introPrice: 0, windowUnit: 'hours', trialDuration: 24 },
    latencyMs: 950,
    modelUsed: 'gemini-3.5-flash-lite',
    inferenceSource: 'in_cloud',
  });
  assert.equal(flatPenaltyParsed.ambushLiabilityAmount, 288);

  // Unoperated `guess = Decimal("405.92")` alongside unrelated `Decimal("59.99") * 12` inside multiline dict MUST STILL throw
  assert.throws(
    () =>
      parseVerifiedActuaryResponse({
        parts: [
          {
            executableCode: {
              code: [
                'from decimal import Decimal',
                'import json',
                'guess = Decimal("405.92")',
                'payload = {',
                '    "safeCutoffDay": 4,',
                '    "ambushDay": 5,',
                '    "ambushLiabilityAmount": float(guess),',
                '    "annualMaxExposure": float(Decimal("59.99") * 12),',
                '}',
                'print("CLEARSIGHT_ACTUARY_JSON:" + json.dumps(payload))',
              ].join('\n'),
            },
          },
          {
            codeExecutionResult: {
              outcome: 'OUTCOME_OK',
              output:
                'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92,"annualMaxExposure":719.88}',
            },
          },
        ],
        cacheKey: '8'.repeat(64),
        offer: BASE_OFFER,
        latencyMs: 100,
        modelUsed: 'gemini-3.5-flash-lite',
        inferenceSource: 'in_cloud',
      }),
    ActuaryVerificationError,
  );
});

test('Seam S4.13: Bounds only_on_device cold-download init (<2s), falls back to cloud on empty Nano controls, and retries Stage 2 on ActuaryVerificationError', async () => {
  const { ClearSightHybridClient } = await import('../src/core/hybridAiClient.ts');
  const { GenerativeModel } = await import('firebase/ai');
  const { initializeApp, deleteApp } = await import('firebase/app');

  const origInit = GenerativeModel.prototype.initializeDeviceModel;
  const origGen = GenerativeModel.prototype.generateContent;
  const app = initializeApp(
    { apiKey: 'fake-key', projectId: 'demo-p13', appId: '1:1:web:13' },
    `p13-${Date.now()}`,
  );
  const releaseHangs: Array<() => void> = [];
  const sampleCluster = {
    containerHeading: 'Dropbox Sign',
    containerLeadCopy: '',
    protectedPrivateFieldCount: 0,
    hasOfferSignals: true,
    controls: [
      {
        controlId: 'c_try',
        role: 'button' as const,
        visibleText: 'Try Dropbox Sign free',
        widthPx: 220,
        heightPx: 48,
        areaRatioVsLargest: 1,
        effectiveAlpha: 1,
        wcagContrastMin: 8,
        hasGradientBg: false,
        visuallySuppressed: false,
      },
    ],
    discoveredTermsUrl: null,
    discoveredTermsLabel: null,
    inlineTermsText: null,
    extractedOffer: { ...BASE_OFFER, recurringPrice: 0 },
  };

  try {
    GenerativeModel.prototype.initializeDeviceModel = async function () {
      await new Promise<void>((r) => {
        releaseHangs.push(r);
      });
    };
    GenerativeModel.prototype.generateContent = async function () {
      await new Promise<void>((r) => {
        releaseHangs.push(r);
      });
      throw new Error('unreachable');
    };

    const hangClient = new ClearSightHybridClient({ app });
    const t0 = performance.now();
    const airgapRes = await hangClient.runEdgeUiShield(sampleCluster, 'only_on_device');
    assert.ok(performance.now() - t0 < 2200, 'only_on_device hung past 2200ms on cold download!');
    assert.equal(airgapRes.meta.inferenceSource, 'optical_salience');
    for (const rel of releaseHangs) rel();

    let genCallIdx = 0;
    GenerativeModel.prototype.initializeDeviceModel = async function () {};
    GenerativeModel.prototype.generateContent = (async function () {
      genCallIdx++;
      if (genCallIdx === 1) {
        return {
          response: {
            inferenceSource: 'on_device',
            text: () => JSON.stringify({ controls: [] }),
          },
        };
      }
      return {
        response: {
          inferenceSource: 'in_cloud',
          text: () =>
            JSON.stringify({
              controls: [
                {
                  controlId: 'c_try',
                  ifChosenConsequence: 'Commits to $0/month plan',
                  ifSkippedConsequence: 'No charge',
                  category: 'BUNDLED_CONTRACT_LOCK',
                  conciseCallout: 'Locks $0/month contract',
                  isRecommendedSafeExit: false,
                },
              ],
              extractedOffer: {
                currencySymbol: '$',
                advertisedClaimPrice: 0,
                advertisedWindowLabel: '14-Day Trial',
                recurringPrice: 0,
                billingPeriod: 'month',
                precheckedAddonPrice: 0,
                seats: 1,
              },
            }),
        },
      };
    }) as unknown as typeof GenerativeModel.prototype.generateContent;

    const fallbackEdgeClient = new ClearSightHybridClient({ app });
    const edgeFallbackRes = await fallbackEdgeClient.runEdgeUiShield(sampleCluster, 'prefer_on_device');
    assert.equal(genCallIdx, 2);
    assert.equal(edgeFallbackRes.meta.inferenceSource, 'in_cloud');
    assert.equal(edgeFallbackRes.controls[0].conciseCallout.includes('$0'), false);

    let actuaryCall = 0;
    GenerativeModel.prototype.generateContent = (async function () {
      actuaryCall++;
      if (actuaryCall === 1) {
        return {
          response: {
            inferenceSource: 'in_cloud',
            candidates: [
              { content: { parts: [{ text: 'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92}' }] } },
            ],
          },
        };
      }
      return {
        response: {
          inferenceSource: 'in_cloud',
          candidates: [
            {
              content: {
                parts: [
                  {
                    executableCode: {
                      code: 'from decimal import Decimal\nimport json\nL = Decimal("0.99") + Decimal("404.93")\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps({"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":float(L),"annualMaxExposure":float(L),"postWindowSteps":[],"lockTriggerRuleTag":"§9.2 Lock","clauseRefTag":"§9.2","smokingGunQuote":"10-day notice."}))',
                    },
                  },
                  {
                    codeExecutionResult: {
                      outcome: 'OUTCOME_OK',
                      output: 'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92,"annualMaxExposure":405.92,"postWindowSteps":[],"lockTriggerRuleTag":"§9.2 Lock","clauseRefTag":"§9.2","smokingGunQuote":"10-day notice."}\n',
                    },
                  },
                ],
              },
            },
          ],
        },
      };
    }) as unknown as typeof GenerativeModel.prototype.generateContent;

    const retryClient = new ClearSightHybridClient({
      app,
      modelResolver: () => ({ primary: 'gemini-3.5-flash-lite', fallback: 'gemini-3.8-flash' }),
    });
    const retriedActuary = await retryClient.runCloudContractActuary({
      offer: BASE_OFFER,
      rawTermsText: 'Section 9.2 requires 10-day notice.',
      forceFreshCloud: true,
    });
    assert.equal(actuaryCall, 2);
    assert.equal(retriedActuary.meta.modelUsed, 'gemini-3.8-flash');
    assert.equal(retriedActuary.ambushLiabilityAmount, 405.92);
  } finally {
    for (const rel of releaseHangs) rel();
    GenerativeModel.prototype.initializeDeviceModel = origInit;
    GenerativeModel.prototype.generateContent = origGen;
    await deleteApp(app);
  }
});

// Preserve `<svg><text>` words while stripping purely geometric tags!
const countAllVisibleWordsIncludingSvg = (html: string): number =>
  html
    .replace(/<(?:circle|rect|line|path)\b[^>]*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

test('Seam S4.14: Enforces honest MV3 Side Panel actuaryState copy, only_on_device priority, and strict <=42-word budget INCLUDING SVG <text> across all 7 states', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ExtensionSidePanel } = await import('../src/components/ExtensionSidePanel.tsx');

  const verboseShield = {
    ...SPECIMENS['annual-clawback'].seedShield,
    controls: [
      {
        controlId: 'c1',
        ifChosenConsequence: 'Free exit',
        ifSkippedConsequence: 'Paid lock',
        category: 'HIDDEN_FREE_EXIT' as const,
        conciseCallout: 'Restored hidden free basic viewer exit button with zero recurring fees attached today',
        isRecommendedSafeExit: true,
      },
      {
        controlId: 'c2',
        ifChosenConsequence: 'Adds fee',
        ifSkippedConsequence: 'Saves fee',
        category: 'TRIPLE_NEGATIVE_ADDON' as const,
        conciseCallout: 'Pre-selected checkbox adds recurring monthly asset bundle charge automatically after trial',
        isRecommendedSafeExit: false,
      },
    ],
  };

  for (const state of [
    'airgap_local_only',
    'airlock_blocked',
    'no_terms_detected',
    'actuary_unavailable',
    'auditing_terms',
    'verified_no_cliff',
  ] as const) {
    const html = renderToStaticMarkup(
      React.createElement(ExtensionSidePanel, {
        shield: verboseShield,
        actuary: state === 'airgap_local_only' ? SPECIMENS['team-seat-lock'].seedActuary : null,
        actuaryState: state,
        modePref: state === 'airgap_local_only' ? 'only_on_device' : 'prefer_on_device',
        statusText: 'Hybrid Cloud',
        safeExitTriggered: false,
        onToggleMode: () => {},
        onTakeSafeExit: () => {},
      }),
    );
    const words = countAllVisibleWordsIncludingSvg(html);
    assert.ok(words <= 42, `SidePanel state "${state}" exceeded 42-word limit (${words} words): ${html}`);
    if (state === 'airgap_local_only') {
      assert.equal(html.includes('Strict Air-Gap Active'), true, 'only_on_device must override stale actuary');
    }
    if (state !== 'verified_no_cliff') {
      assert.equal(
        /no (?:hidden )?billing cliff found/i.test(html),
        false,
        `State "${state}" falsely claimed no billing cliff found!`,
      );
    } else {
      assert.equal(/no billing cliff found/i.test(html), true);
    }
  }

  // Also verify worst-case `verified_cliff` with verbose tags & `$0 Fee` INCLUDING SVG `<text>` stays <= 42 words
  const worstCliffActuary = {
    ...SPECIMENS['team-seat-lock'].seedActuary,
    advertisedPriceLabel: '$0 Fee',
    lockTriggerRuleTag: 'Section 9.2 Day 5 Notice Lock Triggered',
    clauseRefTag: 'Sec 3 & Sec 7 Upfront',
    safeCutoffLabel: 'Day 4 Cutoff Window',
  };
  const cliffHtml = renderToStaticMarkup(
    React.createElement(ExtensionSidePanel, {
      shield: verboseShield,
      actuary: worstCliffActuary,
      actuaryState: 'verified_cliff',
      modePref: 'prefer_on_device',
      statusText: 'Hybrid Cloud',
      safeExitTriggered: false,
      onToggleMode: () => {},
      onTakeSafeExit: () => {},
    }),
  );
  const cliffWords = countAllVisibleWordsIncludingSvg(cliffHtml);
  assert.ok(cliffWords <= 42, `SidePanel verified_cliff exceeded 42-word limit (${cliffWords} words): ${cliffHtml}`);
});

test('Seam S4.15: Rejects (24 pages) non-currency false positives without postfix-currency polarity flips, routes default fallback to gemini-3.1-flash-lite across Stage 1/2, and aligns MV3 button-only lock findings', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ExtensionSidePanel } = await import('../src/components/ExtensionSidePanel.tsx');
  const { ClearSightHybridClient, buildOpticalFallbackShieldReport } = await import(
    '../src/core/hybridAiClient.ts'
  );
  const { initializeApp, deleteApp } = await import('firebase/app');
  const { GenerativeModel } = await import('firebase/ai');

  // 1. Optical price/polarity guard: (24 pages) & (§4–§11) stay BENIGN, while prefix/postfix currencies stay BUNDLED_CONTRACT_LOCK (zero $0 safe-exit inversion!)
  const makeCtrl = (id: string, text: string) => ({
    controlId: id,
    role: 'button' as const,
    visibleText: text,
    widthPx: 220,
    heightPx: 48,
    areaRatioVsLargest: 1,
    effectiveAlpha: 1,
    wcagContrastMin: 8.5,
    hasGradientBg: false,
    defaultChecked: false,
    visuallySuppressed: false,
  });

  const optical = buildOpticalFallbackShieldReport(
    {
      containerHeading: 'Checkout',
      containerLeadCopy: '',
      protectedPrivateFieldCount: 0,
      hasOfferSignals: true,
      controls: [
        makeCtrl('c_terms_24', 'Subscription Terms (24 pages)'),
        makeCtrl('c_tariff', 'Saver Fare Tariff (§4–§11)'),
        makeCtrl('c_zero_sym', 'Stay on Basic Plan ($0)'),
        makeCtrl('c_zero_post', 'Continue Without Upgrade (+0.00 USD)'),
        makeCtrl('c_trip', 'Protect My Trip (+$38)'),
        makeCtrl('c_cov', 'No-Risk Coverage ($38)'),
        makeCtrl('c_hassle', 'Without Hassle (+$0.99)'),
        makeCtrl('c_post_usd', 'Continue Without Ads (+4.99 USD)'),
        makeCtrl('c_post_eur_comma', 'Continue Without Ads (+0,99 EUR)'),
        makeCtrl('c_sym_eur_comma', 'Continue Without Ads (+€0,99)'),
        makeCtrl('c_post_gbp', 'Skip the Line (+5 GBP)'),
        makeCtrl('c_cad', 'Skip Queue (+CA$5)'),
        makeCtrl('c_guilt', 'No, I’ll risk $5,000 medical bills'),
      ],
      discoveredTermsUrl: null,
      discoveredTermsLabel: null,
      inlineTermsText: null,
      extractedOffer: BASE_OFFER,
    },
    1,
  );

  const byId = Object.fromEntries(optical.controls.map((c) => [c.controlId, c]));
  assert.equal(byId.c_terms_24.category, 'BENIGN');
  assert.equal(byId.c_tariff.category, 'BENIGN');
  assert.equal(byId.c_zero_sym.category, 'BENIGN');
  assert.equal(byId.c_zero_post.category, 'CONFIRMSHAMING_GUILT_EXIT');
  assert.equal(byId.c_zero_post.isRecommendedSafeExit, true);
  for (const paidId of [
    'c_trip',
    'c_cov',
    'c_hassle',
    'c_post_usd',
    'c_post_eur_comma',
    'c_sym_eur_comma',
    'c_post_gbp',
    'c_cad',
  ]) {
    assert.equal(byId[paidId].category, 'BUNDLED_CONTRACT_LOCK', `Expected ${paidId} to be BUNDLED_CONTRACT_LOCK`);
    assert.equal(byId[paidId].isRecommendedSafeExit, false, `Paid control ${paidId} inverted into $0 safe exit!`);
  }
  assert.equal(byId.c_guilt.category, 'CONFIRMSHAMING_GUILT_EXIT');
  assert.equal(byId.c_guilt.isRecommendedSafeExit, true);

  // 2. Default constructor routes fallback to gemini-3.1-flash-lite across BOTH Stage 1 cloud retry and Stage 2 actuary retry
  const app = initializeApp(
    { apiKey: 'fake-key-s415', projectId: 'demo-s415', appId: '1:1:web:s415' },
    `s415-${Date.now()}`,
  );
  const origInit = GenerativeModel.prototype.initializeDeviceModel;
  const origGen = GenerativeModel.prototype.generateContent;
  try {
    const seenModels: string[] = [];
    GenerativeModel.prototype.initializeDeviceModel = async function () {
      throw new Error('No local Nano');
    };
    GenerativeModel.prototype.generateContent = (async function (this: { model?: string }) {
      const mName = String(this.model ?? '');
      seenModels.push(mName);
      if (seenModels.length <= 2) {
        throw new Error('Simulated primary 503');
      }
      return {
        response: {
          inferenceSource: 'in_cloud',
          text: () =>
            JSON.stringify({
              controls: [
                {
                  controlId: 'c_paid',
                  ifChosenConsequence: 'Commits to $59.99/mo plan',
                  ifSkippedConsequence: 'No charge',
                  category: 'BUNDLED_CONTRACT_LOCK',
                  conciseCallout: 'Adds +$38 non-refundable add-on',
                  isRecommendedSafeExit: false,
                },
              ],
              extractedOffer: {
                currencySymbol: '$',
                advertisedClaimPrice: 0.99,
                advertisedWindowLabel: '14-Day Trial',
                recurringPrice: 59.99,
                billingPeriod: 'month',
                precheckedAddonPrice: 0,
                seats: 1,
              },
            }),
        },
      };
    }) as unknown as typeof GenerativeModel.prototype.generateContent;

    const defaultClient = new ClearSightHybridClient({ app });
    const stage1Res = await defaultClient.runEdgeUiShield(
      {
        containerHeading: 'Offer',
        containerLeadCopy: '',
        protectedPrivateFieldCount: 0,
        hasOfferSignals: true,
        controls: [makeCtrl('c_paid', 'Protect My Trip (+$38)')],
        discoveredTermsUrl: null,
        discoveredTermsLabel: null,
        inlineTermsText: null,
        extractedOffer: BASE_OFFER,
      },
      'prefer_on_device',
    );
    assert.equal(stage1Res.meta.inferenceSource, 'in_cloud');
    assert.ok(
      seenModels.some((m) => m.includes('gemini-3.1-flash-lite')),
      `Expected Stage 1 fallback to invoke gemini-3.1-flash-lite, saw ${JSON.stringify(seenModels)}`,
    );

    // Stage 2 default-constructor fallback also invokes gemini-3.1-flash-lite
    let stage2Idx = 0;
    GenerativeModel.prototype.generateContent = (async function () {
      stage2Idx++;
      if (stage2Idx === 1) {
        throw new Error('Simulated Stage 2 primary 503');
      }
      return {
        response: {
          inferenceSource: 'in_cloud',
          candidates: [
            {
              content: {
                parts: [
                  {
                    executableCode: {
                      code: 'from decimal import Decimal\nimport json\nL = Decimal("0.99") + Decimal("404.93")\nprint("CLEARSIGHT_ACTUARY_JSON:" + json.dumps({"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":float(L),"annualMaxExposure":float(L),"postWindowSteps":[],"lockTriggerRuleTag":"§9.2 Lock","clauseRefTag":"§9.2","smokingGunQuote":"10-day notice."}))',
                    },
                  },
                  {
                    codeExecutionResult: {
                      outcome: 'OUTCOME_OK',
                      output: 'CLEARSIGHT_ACTUARY_JSON:{"safeCutoffDay":4,"ambushDay":5,"ambushLiabilityAmount":405.92,"annualMaxExposure":405.92,"postWindowSteps":[],"lockTriggerRuleTag":"§9.2 Lock","clauseRefTag":"§9.2","smokingGunQuote":"10-day notice."}\n',
                    },
                  },
                ],
              },
            },
          ],
        },
      };
    }) as unknown as typeof GenerativeModel.prototype.generateContent;

    const stage2Res = await defaultClient.runCloudContractActuary({
      offer: BASE_OFFER,
      rawTermsText: 'Section 9.2 10-day notice.',
      forceFreshCloud: true,
    });
    assert.equal(stage2Idx, 2);
    assert.equal(stage2Res.meta.modelUsed, 'gemini-3.1-flash-lite');

    // 3. ExtensionSidePanel shows button-only BUNDLED_CONTRACT_LOCK finding WITHOUT rendering dead Take $0 Safe Exit button or "0 dark-pattern"
    const btnOnlyHtml = renderToStaticMarkup(
      React.createElement(ExtensionSidePanel, {
        shield: stage1Res,
        actuary: SPECIMENS['annual-clawback'].seedActuary,
        actuaryState: 'verified_cliff',
        modePref: 'prefer_on_device',
        statusText: 'Hybrid Cloud',
        safeExitTriggered: false,
        onToggleMode: () => {},
        onTakeSafeExit: () => {},
      }),
    );
    assert.equal(btnOnlyHtml.includes('0 dark-pattern controls detected'), false);
    assert.equal(btnOnlyHtml.includes('Adds +$38 non-refundable add-on'), true);
    assert.equal(
      btnOnlyHtml.includes('Take $0 Safe Exit'),
      false,
      'Must not render dead Take $0 Safe Exit CTA when neither safeControl nor checkbox trap exists',
    );
    const words = countAllVisibleWordsIncludingSvg(btnOnlyHtml);
    assert.ok(words <= 42, `Button-only SidePanel exceeded 42-word limit (${words} words)`);

    // Checkbox-only trap (no safeControl) renders honest 'Trap Add-On Unchecked' after click
    const checkOnlyHtml = renderToStaticMarkup(
      React.createElement(ExtensionSidePanel, {
        shield: {
          ...stage1Res,
          controls: [
            {
              controlId: 'c_chk',
              ifChosenConsequence: 'Adds fee',
              ifSkippedConsequence: '$0',
              category: 'TRIPLE_NEGATIVE_ADDON',
              conciseCallout: 'Decoded: Checked adds +$19 SMS',
              isRecommendedSafeExit: false,
            },
          ],
        },
        actuary: null,
        actuaryState: 'no_terms_detected',
        modePref: 'prefer_on_device',
        statusText: 'Hybrid Cloud',
        safeExitTriggered: true,
        onToggleMode: () => {},
        onTakeSafeExit: () => {},
      }),
    );
    assert.equal(checkOnlyHtml.includes('Trap Add-On Unchecked'), true);
    assert.ok(countAllVisibleWordsIncludingSvg(checkOnlyHtml) <= 42);
  } finally {
    GenerativeModel.prototype.initializeDeviceModel = origInit;
    GenerativeModel.prototype.generateContent = origGen;
    await deleteApp(app);
  }
});
