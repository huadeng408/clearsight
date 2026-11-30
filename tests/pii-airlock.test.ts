import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  assertZeroPiiEgress,
  inspectAndScrubPdfPayload,
  passesLuhnCheck,
  PdfAirlockExtractionError,
  PiiAirlockEgressError,
  scrubPersonalIdentifiers,
} from '../src/core/piiAirlockGuard.ts';
import { extractOfferPricingFromCopy } from '../src/core/domClusterResolver.ts';

function buildRealFlatePdfBase64(contentStreamLatin: string, prependSmallImageObj = false): string {
  const compressed = zlib.deflateSync(Buffer.from(contentStreamLatin, 'latin1'));
  const imgPrefix = prependSmallImageObj
    ? '1 0 obj\n<< /Subtype /Image /Filter /DCTDecode /Length 4 >>\nstream\r\n\xff\xd8\xff\xd9\r\nendstream\nendobj\n'
    : '';
  const header = Buffer.from(
    `%PDF-1.7\n${imgPrefix}2 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\r\n`,
    'latin1',
  );
  const footer = Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1');
  return Buffer.concat([header, compressed, footer]).toString('base64');
}

test('Seam S3.1: Scrubs emails, Luhn cards, masked cards, phones, SSNs, and API keys while preserving prices & § clauses', () => {
  const raw = [
    'Signed in as alex.rivera@studio.org · Phone (415) 890-2311 · SSN 123-45-6789',
    'Card 4532 0151 1283 0366 and Visa •••• 4829 and key sk-proj_AbCdEfGhIjKlMnOpQrStUv1234',
    'Offer: Start 14-Day Intro Trial for $0.99 today, then US$59.99/mo +$14.99 add-on (§9.2 & §14.3).',
  ].join('\n');

  const res = scrubPersonalIdentifiers(raw);
  assert.ok(!res.sanitizedText.includes('alex.rivera@studio.org'));
  assert.ok(!res.sanitizedText.includes('4532 0151 1283 0366'));
  assert.ok(!res.sanitizedText.includes('4829'));
  assert.ok(!res.sanitizedText.includes('123-45-6789'));
  assert.ok(!res.sanitizedText.includes('sk-proj_'));

  assert.ok(res.sanitizedText.includes('$0.99'));
  assert.ok(res.sanitizedText.includes('US$59.99/mo'));
  assert.ok(res.sanitizedText.includes('+$14.99'));
  assert.ok(res.sanitizedText.includes('§9.2 & §14.3'));

  assert.doesNotThrow(() => assertZeroPiiEgress(res.sanitizedText, res.redactedSpans));
});

test('Seam S3.2: assertZeroPiiEgress throws PiiAirlockEgressError when any raw secret/email/SSN/phone/card leaks', () => {
  assert.equal(passesLuhnCheck('4532015112830366'), true);
  assert.throws(
    () => assertZeroPiiEgress('Audit payload for user jane.doe@company.com with §14.3'),
    PiiAirlockEgressError,
  );
  assert.throws(
    () => assertZeroPiiEgress('Card leaked: 4532-0151-1283-0366'),
    PiiAirlockEgressError,
  );
  assert.throws(
    () => assertZeroPiiEgress('SSN leaked: 123-45-6789'),
    PiiAirlockEgressError,
  );
  assert.throws(
    () => assertZeroPiiEgress('Phone leaked: (415) 890-2311'),
    PiiAirlockEgressError,
  );
});

test('Seam S3.3: extractOfferPricingFromCopy extracts pure numeric/enum offer vector without fabricating recurring prices on plain text', () => {
  const offer = extractOfferPricingFromCopy(
    'Start your 14-Day Trial for $0.99 today, then US$59.99/mo +$14.99 Cloud Stock (minimum 3 seats)',
  );
  assert.equal(offer.currency, 'USD');
  assert.equal(offer.introPrice, 0.99);
  assert.equal(offer.trialDuration, 14);
  assert.equal(offer.windowUnit, 'days');
  assert.equal(offer.recurringPrice, 59.99);
  assert.equal(offer.billingPeriod, 'month');
  assert.equal(offer.precheckedAddonPrice, 14.99);
  assert.equal(offer.seats, 3);

  const unrelated = extractOfferPricingFromCopy('Read the latest engineering blog article');
  assert.equal(unrelated.recurringPrice, 0);

  const enterpriseComma = extractOfferPricingFromCopy(
    'Start 14-Day Trial: Pay $1,200 today, then $2,400/yr +$1,500 pack (minimum 1,000 seats)',
  );
  assert.equal(enterpriseComma.introPrice, 1200);
  assert.equal(enterpriseComma.recurringPrice, 2400);
  assert.equal(enterpriseComma.billingPeriod, 'year');
  assert.equal(enterpriseComma.precheckedAddonPrice, 1500);
  assert.equal(enterpriseComma.seats, 1000);

  const mixedCommaMonthly = extractOfferPricingFromCopy(
    'Pay $1,200 today, then $99/mo +$1,500.50 enterprise compliance pack',
  );
  assert.equal(mixedCommaMonthly.introPrice, 1200);
  assert.equal(mixedCommaMonthly.recurringPrice, 99);
  assert.equal(mixedCommaMonthly.billingPeriod, 'month');
  assert.equal(mixedCommaMonthly.precheckedAddonPrice, 1500.5);

  const clausePunct = extractOfferPricingFromCopy(
    'Pay USD $1,200, then $2,400/yr +$1,500.',
  );
  assert.equal(clausePunct.introPrice, 1200);
  assert.equal(clausePunct.recurringPrice, 2400);
  assert.equal(clausePunct.precheckedAddonPrice, 1500);

  const periodDot = extractOfferPricingFromCopy('Start trial for $0.99. Then $59.99/mo +$14.99, billed annually.');
  assert.equal(periodDot.introPrice, 0.99);
  assert.equal(periodDot.recurringPrice, 59.99);
  assert.equal(periodDot.precheckedAddonPrice, 14.99);

  const malformedComma = extractOfferPricingFromCopy('Pay $1,20 items');
  assert.equal(malformedComma.introPrice, 0);

  const tPrice0 = performance.now();
  extractOfferPricingFromCopy('1'.repeat(160000));
  extractOfferPricingFromCopy('1,'.repeat(80000));
  extractOfferPricingFromCopy('pay $' + '123,'.repeat(40000) + 'X');
  assert.ok(performance.now() - tPrice0 < 250, 'extractOfferPricingFromCopy exhibited ReDoS on 160KB');
});

test('Seam S3.5: Decompresses /FlateDecode PDF (even right after an /Image object) and strips kerning-split TJ PII fragments completely', () => {
  const flatePdfB64 = buildRealFlatePdfBase64(
    [
      'BT',
      '[(Account ) -18 (alex.rivera) -12 (@studio.org) -180 (Card ) (4532 0151) -10 ( 1283 0366) -180 (SSN ) (123-) -8 (45-6789)] TJ',
      '(Master Terms Section 9.2 requires 10-day prior written cancellation notice on $0.99 trial then US$59.99/mo.) Tj',
      'ET',
    ].join('\n'),
    true, // Prepend adjacent /Image object to prove isolateStreamDictionary never skips text stream!
  );

  const audit = inspectAndScrubPdfPayload(flatePdfB64);
  assert.equal(audit.decompressedStreamCount, 1);
  assert.equal(audit.redactionCount, 3);
  // Strictly verify ZERO partial kerning sub-fragments survive!
  assert.ok(!audit.scrubbedExtractedText.includes('alex.rivera'));
  assert.ok(!audit.scrubbedExtractedText.includes('@studio.org'));
  assert.ok(!audit.scrubbedExtractedText.includes('4532 0151'));
  assert.ok(!audit.scrubbedExtractedText.includes('1283 0366'));
  assert.ok(!audit.scrubbedExtractedText.includes('123-'));
  assert.ok(!audit.scrubbedExtractedText.includes('45-6789'));
  assert.ok(audit.scrubbedExtractedText.includes('Section 9.2'));
  assert.ok(audit.scrubbedExtractedText.includes('$0.99'));
  assert.ok(audit.scrubbedExtractedText.includes('US$59.99/mo'));
  assert.doesNotThrow(() => assertZeroPiiEgress(audit.scrubbedExtractedText, audit.redactedSpans));
});

test('Seam S3.6: Fails closed on /Encrypt, /LZWDecode, or realistic scanned PDFs containing /Info & XMP metadata', () => {
  const encryptedPdf = Buffer.from(
    '%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >> endobj\n(Section 9.2 terms) Tj\n%%EOF',
    'latin1',
  ).toString('base64');
  assert.throws(() => inspectAndScrubPdfPayload(encryptedPdf), PdfAirlockExtractionError);

  const realisticScannedPdf = Buffer.from(
    [
      '%PDF-1.7',
      '1 0 obj << /Producer (macOS Version 14.4 Quartz PDFContext) /Title (Scanned Invoice Document) >> endobj',
      '2 0 obj << /Type /Metadata /Subtype /XML /Length 64 >>\nstream\r\n<x:xmpmeta>Scanned PDF Metadata Producer Content</x:xmpmeta>\r\nendstream\nendobj',
      '3 0 obj << /Subtype /Image /Filter /DCTDecode /Length 6 >>\nstream\r\n\xff\xd8\xff\xe0\x00\x10\r\nendstream\nendobj',
      '%%EOF',
    ].join('\n'),
    'latin1',
  ).toString('base64');
  assert.throws(() => inspectAndScrubPdfPayload(realisticScannedPdf), PdfAirlockExtractionError);

  const lzwPdf = Buffer.from(
    '%PDF-1.7\n1 0 obj << /Filter /LZWDecode /Length 8 >>\nstream\r\n12345678\r\nendstream\nendobj\n%%EOF',
    'latin1',
  ).toString('base64');
  assert.throws(() => inspectAndScrubPdfPayload(lzwPdf), PdfAirlockExtractionError);
});

test('Seam S3.7: Preserves outer stream dictionary across nested /DecodeParms << ... >> (blocks /LZWDecode and decodes PNG predictor)', () => {
  const page2Flate = zlib.deflateSync(
    Buffer.from('BT (Master Agreement Section 9.2 recurring fee $59.99/mo) Tj ET', 'latin1'),
  );
  const nestedLzwWithReadablePage2 = Buffer.concat([
    Buffer.from(
      '%PDF-1.7\n1 0 obj\n<< /Filter /LZWDecode /DecodeParms << /EarlyChange 1 >> /Length 28 >>\nstream\r\n1234567890123456789012345678\r\nendstream\nendobj\n',
      'latin1',
    ),
    Buffer.from(`2 0 obj\n<< /Filter /FlateDecode /Length ${page2Flate.length} >>\nstream\r\n`, 'latin1'),
    page2Flate,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');

  assert.throws(
    () => inspectAndScrubPdfPayload(nestedLzwWithReadablePage2),
    PdfAirlockExtractionError,
  );

  // PDF `% >>` comment inside /LZWDecode stream dict MUST NOT close outer `<<` early
  const commentDictLzwBypassAttempt = Buffer.concat([
    Buffer.from(
      '%PDF-1.7\n1 0 obj\n<< % >>\n/Filter /LZWDecode /DecodeParms << /EarlyChange 1 >> /Length 28 >>\nstream\r\n1234567890123456789012345678\r\nendstream\nendobj\n',
      'latin1',
    ),
    Buffer.from(`2 0 obj\n<< /Filter /FlateDecode /Length ${page2Flate.length} >>\nstream\r\n`, 'latin1'),
    page2Flate,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');
  assert.throws(
    () => inspectAndScrubPdfPayload(commentDictLzwBypassAttempt),
    PdfAirlockExtractionError,
  );

  // PNG Sub predictor (filter byte 1 per row) with nested /DecodeParms << /Predictor 11 /Columns 24 >>
  const plainStream = 'BT (User alex.rivera@studio.org agrees to Section 9.2 fee $59.99/mo) Tj ET  ';
  const cols = 19; // 76 bytes = 4 rows * 19 cols
  const rawBytes = Buffer.from(plainStream, 'latin1');
  const pngPredicted = Buffer.alloc(4 * (cols + 1));
  for (let r = 0; r < 4; r++) {
    pngPredicted[r * (cols + 1)] = 1; // PNG Sub filter
    for (let c = 0; c < cols; c++) {
      const cur = rawBytes[r * cols + c];
      const left = c >= 1 ? rawBytes[r * cols + c - 1] : 0;
      pngPredicted[r * (cols + 1) + 1 + c] = (cur - left) & 0xff;
    }
  }
  const flatePredicted = zlib.deflateSync(pngPredicted);
  const nestedFlatePdf = Buffer.concat([
    Buffer.from(
      `%PDF-1.7\n1 0 obj\n<< /Filter /FlateDecode /DecodeParms << /Predictor 11 /Columns ${cols} >> /Length ${flatePredicted.length} >>\nstream\r\n`,
      'latin1',
    ),
    flatePredicted,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');

  const decoded = inspectAndScrubPdfPayload(nestedFlatePdf);
  assert.equal(decoded.redactionCount, 1);
  assert.ok(!decoded.scrubbedExtractedText.includes('alex.rivera'));
  assert.ok(decoded.scrubbedExtractedText.includes('Section 9.2'));
});

test('Seam S3.8: Rejects unmapped 2-byte Identity-H GID hex streams (no blind UTF-16BE), decodes valid ToUnicode CMaps, and scrubs cross-operator Td split emails', () => {
  const unmappedGidPdf = buildRealFlatePdfBase64(
    'BT [<004100420043> -200 <004400450046> -200 <004700480049> -200 <004A004B004C>] TJ ET',
  );
  assert.throws(() => inspectAndScrubPdfPayload(unmappedGidPdf), PdfAirlockExtractionError);

  const identityHWithoutCmap = Buffer.from(
    '%PDF-1.7\n1 0 obj << /Type /Font /Subtype /Type0 /Encoding /Identity-H >> endobj\n2 0 obj << /Length 58 >>\nstream\r\nBT (Master Agreement Section 9.2 fee $59.99/mo) Tj ET\r\nendstream\nendobj\n%%EOF',
    'latin1',
  ).toString('base64');
  assert.throws(() => inspectAndScrubPdfPayload(identityHWithoutCmap), PdfAirlockExtractionError);

  // Valid /Identity-H PDF WITH ToUnicode CMap mapping 0001..0006 -> "Terms " and literal PII
  const cmapStream = zlib.deflateSync(
    Buffer.from(
      'begincmap\n4 beginbfchar\n<0001> <0054>\n<0002> <0065>\n<0003> <0072>\n<0004> <006D>\nendbfchar\n1 beginbfrange\n<0005> <0006> [<0073> <0020>]\nendbfrange\nendcmap',
      'latin1',
    ),
  );
  const cidContent = zlib.deflateSync(
    Buffer.from(
      'BT [<000100020003000400050006>] TJ (Section 9.2 annual clause fee $59.99 user bob@corp.io) Tj ET',
      'latin1',
    ),
  );
  const validCmapPdf = Buffer.concat([
    Buffer.from(
      `%PDF-1.7\n1 0 obj << /Type /Font /Subtype /Type0 /Encoding /Identity-H >> endobj\n2 0 obj << /Filter /FlateDecode /Length ${cmapStream.length} >>\nstream\r\n`,
      'latin1',
    ),
    cmapStream,
    Buffer.from(`\r\nendstream\nendobj\n3 0 obj << /Filter /FlateDecode /Length ${cidContent.length} >>\nstream\r\n`, 'latin1'),
    cidContent,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');
  const cmapDecoded = inspectAndScrubPdfPayload(validCmapPdf);
  assert.equal(cmapDecoded.redactionCount, 1);
  assert.ok(cmapDecoded.scrubbedExtractedText.includes('Terms'));
  assert.ok(!cmapDecoded.scrubbedExtractedText.includes('bob@corp.io'));

  // Partial 1-entry CMap MUST STILL FAIL CLOSED when another stream contains unmapped 2-byte GIDs
  const partialCmap = zlib.deflateSync(
    Buffer.from('begincmap\n1 beginbfchar\n<0001> <0054>\nendbfchar\nendcmap', 'latin1'),
  );
  const unmappedGidWithText = zlib.deflateSync(
    Buffer.from(
      'BT [<004100420043> -200 <004400450046>] TJ (Master Agreement Section 9.2 fee $59.99) Tj ET',
      'latin1',
    ),
  );
  const partialCmapBypassPdf = Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Filter /FlateDecode /Length ${partialCmap.length} >>\nstream\r\n`, 'latin1'),
    partialCmap,
    Buffer.from(`\r\nendstream\nendobj\n2 0 obj << /Filter /FlateDecode /Length ${unmappedGidWithText.length} >>\nstream\r\n`, 'latin1'),
    unmappedGidWithText,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');
  assert.throws(() => inspectAndScrubPdfPayload(partialCmapBypassPdf), PdfAirlockExtractionError);

  const crossOpEmailPdf = buildRealFlatePdfBase64(
    [
      'BT /F1 10 Tf',
      '(Agreement Section 9.2 cancellation fee $59.99) Tj',
      '0 -14 Td (alex.rivera@) Tj 42 0 Td (example.com) Tj',
      '-42 -14 Td (corp.billing@ex) Tj 72 0 Td (ample.org) Tj',
      '-72 -14 Td (123-) Tj 20 0 Td (45-6789) Tj',
      'ET',
    ].join('\n'),
  );
  const scrubbed = inspectAndScrubPdfPayload(crossOpEmailPdf);
  assert.equal(scrubbed.redactionCount, 3);
  assert.ok(!scrubbed.scrubbedExtractedText.includes('alex.rivera'));
  assert.ok(!scrubbed.scrubbedExtractedText.includes('example.com'));
  assert.ok(!scrubbed.scrubbedExtractedText.includes('corp.billing'));
  assert.ok(!scrubbed.scrubbedExtractedText.includes('ample.org'));
  assert.ok(!scrubbed.scrubbedExtractedText.includes('123-'));
  assert.ok(!scrubbed.scrubbedExtractedText.includes('45-6789'));
  assert.doesNotThrow(() =>
    assertZeroPiiEgress(scrubbed.scrubbedExtractedText, scrubbed.redactedSpans),
  );
});

test('Seam S3.9: MV3 background CLEARSIGHT_FETCH_TERMS_URL routes .pdf / %PDF- responses through Fail-Closed PDF Airlock', async () => {
  let registeredListener:
    | ((msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void)
    | null = null;

  const prevChrome = (globalThis as Record<string, unknown>).chrome;
  const prevFetch = globalThis.fetch;

  try {
    (globalThis as Record<string, unknown>).chrome = {
      runtime: {
        onMessage: {
          addListener: (
            cb: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void,
          ) => {
            registeredListener = cb;
          },
        },
      },
    };

    await import(`../src/extension/background.ts?probe=${Date.now()}`);
    assert.ok(registeredListener, 'background.ts must register runtime.onMessage listener');

    // Case 1: Scanned / undecodable %PDF-1.7 binary at external URL must FAIL CLOSED (ok: false, plainText: '')
    const scannedPdfBytes = Buffer.from(
      '%PDF-1.7\n1 0 obj << /Subtype /Image /Filter /DCTDecode /Length 4 >>\nstream\r\n\xff\xd8\xff\xd9\r\nendstream\nendobj\n%%EOF',
      'latin1',
    );
    globalThis.fetch = (async () =>
      new Response(scannedPdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })) as typeof fetch;

    const failClosedResp = await new Promise<{ ok: boolean; plainText: string }>((resolve) => {
      registeredListener!(
        { type: 'CLEARSIGHT_FETCH_TERMS_URL', url: 'https://merchant.example/scanned-terms.pdf' },
        {},
        (r) => resolve(r as { ok: boolean; plainText: string }),
      );
    });
    assert.equal(failClosedResp.ok, false);
    assert.equal(failClosedResp.plainText, '');

    // Case 2: Valid /FlateDecode PDF at external URL must decompress & scrub PII locally with zero %PDF- leakage
    const validPdfB64 = buildRealFlatePdfBase64(
      'BT (Customer jane.doe@company.com bound by Section 9.2 early termination fee $59.99/mo) Tj ET',
    );
    globalThis.fetch = (async () =>
      new Response(Buffer.from(validPdfB64, 'base64'), {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      })) as typeof fetch;

    const scrubbedPdfResp = await new Promise<{ ok: boolean; plainText: string }>((resolve) => {
      registeredListener!(
        { type: 'CLEARSIGHT_FETCH_TERMS_URL', url: 'https://merchant.example/legal-agreement' },
        {},
        (r) => resolve(r as { ok: boolean; plainText: string }),
      );
    });
    assert.equal(scrubbedPdfResp.ok, true);
    assert.ok(!scrubbedPdfResp.plainText.includes('%PDF-'));
    assert.ok(!scrubbedPdfResp.plainText.includes('jane.doe'));
    assert.ok(scrubbedPdfResp.plainText.includes('Section 9.2'));
  } finally {
    (globalThis as Record<string, unknown>).chrome = prevChrome;
    globalThis.fetch = prevFetch;
  }
});

test('Seam S3.10: MV3 firebaseExtRuntime activates App Check from async chrome.storage.local under raw esbuild and before first inference', async () => {
  const { createRequire } = await import('node:module');
  const path = await import('node:path');
  const req = createRequire(import.meta.url);
  const esbuild = req('esbuild') as {
    buildSync: (opts: Record<string, unknown>) => { outputFiles: Array<{ text: string }> };
  };

  // Use raw esbuild (where import.meta.env itself is undefined) to match the exact Red-Team P1 Probe
  const built = esbuild.buildSync({
    entryPoints: [path.resolve(process.cwd(), 'src/extension/firebaseExtRuntime.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    define: {
      'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify('test-firebase-api-key'),
      'import.meta.env.VITE_FIREBASE_AUTH_DOMAIN': JSON.stringify('test-proj.firebaseapp.com'),
      'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify('test-proj'),
      'import.meta.env.VITE_FIREBASE_STORAGE_BUCKET': JSON.stringify('test-proj.appspot.com'),
      'import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID': JSON.stringify('123456'),
      'import.meta.env.VITE_FIREBASE_APP_ID': JSON.stringify('1:123456:web:abcdef'),
      'import.meta.env.VITE_APPCHECK_CUSTOM_ENDPOINT': JSON.stringify(''),
    },
  });

  const code = built.outputFiles[0]?.text ?? '';
  assert.ok(code.length > 100);

  const prevChrome = (globalThis as Record<string, unknown>).chrome;
  const prevFetch = globalThis.fetch;
  const prevSetTimeout = globalThis.setTimeout;
  const activeTimers: ReturnType<typeof setTimeout>[] = [];
  const callSequence: string[] = [];
  let capturedDebugToken = '';
  let capturedGeminiAppCheckHeader = '';

  try {
    // Prevent Firebase App Check's 55-minute ProactiveRefresh timer from keeping node --test open
    globalThis.setTimeout = ((cb: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle = prevSetTimeout(cb, ms, ...args);
      handle.unref?.();
      activeTimers.push(handle);
      return handle;
    }) as typeof setTimeout;

    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: {
          get: async () => ({
            clearsight_appcheck_debug_token: '550e8400-e29b-41d4-a716-446655440000',
          }),
        },
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(':exchangeDebugToken')) {
        callSequence.push('exchangeDebugToken');
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { debug_token?: string };
        capturedDebugToken = parsed.debug_token ?? '';
        return new Response(JSON.stringify({ token: 'mock-appcheck-jwt-token', ttl: '3600s' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generateContent')) {
        callSequence.push('generateContent');
        const hdrs = new Headers(init?.headers);
        capturedGeminiAppCheckHeader = hdrs.get('X-Firebase-AppCheck') ?? '';
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        controls: [
                          {
                            controlId: 'c1',
                            ifChosenConsequence: 'Starts paid plan',
                            ifSkippedConsequence: 'No charge',
                            category: 'BUNDLED_CONTRACT_LOCK',
                            conciseCallout: 'Locks recurring plan',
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
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
    const extMod = (await import(dataUrl)) as {
      extHybridClient: {
        runEdgeUiShield: (cluster: unknown, mode: string) => Promise<unknown>;
      };
    };

    await extMod.extHybridClient.runEdgeUiShield(
      {
        containerHeading: 'Start 14-Day Trial',
        hasOfferSignals: true,
        controls: [
          {
            controlId: 'c1',
            role: 'button',
            visibleText: 'Start Trial for $0.99',
            areaPx: 8000,
            areaRatioVsLargest: 1,
            wcagContrastMin: 7.2,
            effectiveOpacity: 1,
            visuallySuppressed: false,
            defaultChecked: false,
          },
        ],
        extractedOffer: {
          currency: 'USD',
          currencySymbol: '$',
          introPrice: 0.99,
          trialDuration: 14,
          windowUnit: 'days',
          recurringPrice: 59.99,
          billingPeriod: 'month',
          precheckedAddonPrice: 0,
          seats: 1,
        },
        inlineTermsText: '',
        discoveredTermsUrl: null,
      },
      'prefer_on_device',
    );

    assert.equal(capturedDebugToken, '550e8400-e29b-41d4-a716-446655440000');
    assert.equal(callSequence[0], 'exchangeDebugToken');
    assert.ok(callSequence.includes('generateContent'));
    assert.equal(capturedGeminiAppCheckHeader, 'mock-appcheck-jwt-token');
  } finally {
    for (const t of activeTimers) clearTimeout(t);
    globalThis.setTimeout = prevSetTimeout;
    (globalThis as Record<string, unknown>).chrome = prevChrome;
    globalThis.fetch = prevFetch;
  }
});

test('Seam S3.11: Blocks percent-encoded URL PII egress and routes .pdf externalTermsUrl through Fail-Closed local PDF Airlock', async () => {
  // 1. Percent-encoded email (%40) and SSN (%2D) MUST trigger assertZeroPiiEgress
  assert.throws(
    () =>
      assertZeroPiiEgress(
        'https://merchant.example/terms?email=alex.rivera%40studio.org&ssn=123%2D45%2D6789',
      ),
    PiiAirlockEgressError,
  );

  // 1b. Plus-addressed emails (`alex.rivera+vip%40studio.org`), path phones, and matrix/path .pdf URLs
  const { isPdfExternalUrl, sanitizeExternalUrlForAirlock } = await import(
    '../src/core/piiAirlockGuard.ts'
  );
  const plusScrubbed = sanitizeExternalUrlForAirlock(
    'https://merchant.example/users/(415)+890-2311/terms?email=alex.rivera+vip%40studio.org#acct=alex.rivera%2Bvip%40studio.org',
  );
  assert.equal(plusScrubbed.redactionCount, 3);
  assert.ok(!plusScrubbed.sanitizedText.includes('alex.rivera'));
  assert.ok(!plusScrubbed.sanitizedText.includes('890-2311'));
  assert.equal(
    isPdfExternalUrl('https://merchant.example/docs/scanned-contract.pdf/download?v=1'),
    true,
  );
  assert.equal(isPdfExternalUrl('https://merchant.example/scanned-contract.pdf;v=2'), true);
  assert.equal(isPdfExternalUrl('https://merchant.example/legal/download?format=pdf'), true);

  // 2. Core SDK runCloudContractActuary MUST intercept .pdf externalTermsUrl locally and FAIL CLOSED on scanned PDFs
  const { ClearSightHybridClient } = await import('../src/core/hybridAiClient.ts');
  const { createUnassumedOfferContext } = await import('../src/core/billingCliffEngine.ts');

  const prevFetch = globalThis.fetch;
  try {
    const scannedPdfBytes = Buffer.from(
      '%PDF-1.7\n1 0 obj << /Subtype /Image /Filter /DCTDecode /Length 4 >>\nstream\r\n\xff\xd8\xff\xd9\r\nendstream\nendobj\n%%EOF',
      'latin1',
    );
    globalThis.fetch = (async () =>
      new Response(scannedPdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })) as typeof fetch;

    const client = new ClearSightHybridClient({ app: null });
    await assert.rejects(
      () =>
        client.runCloudContractActuary({
          offer: createUnassumedOfferContext(),
          rawTermsText: '',
          externalTermsUrl:
            'https://merchant.example/scanned-contract.pdf?email=alex.rivera%40studio.org&ssn=123%2D45%2D6789',
          unassumedOffer: true,
          forceFreshCloud: true,
        }),
      PdfAirlockExtractionError,
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Seam S3.12: Isolates per-font ToUnicode CMaps (no cross-font @->space clobber), decodes 1-byte LibreOffice subset CMaps, and supports ReportLab ASCII85Decode', () => {
  // 1. Dual /Identity-H fonts where /F2 maps <0001> to space MUST NOT clobber /F1's <0001> -> '@'
  const cmapF1 = zlib.deflateSync(
    Buffer.from(
      [
        'begincmap',
        '1 beginbfchar',
        '<0001> <0040>',
        'endbfchar',
        '2 beginbfrange',
        '<0010> <0029> <0061>',
        '<0030> <0030> <002E>',
        'endbfrange',
        'endcmap',
      ].join('\n'),
      'latin1',
    ),
  );
  const cmapF2 = zlib.deflateSync(
    Buffer.from('begincmap\n1 beginbfchar\n<0001> <0020>\nendbfchar\nendcmap', 'latin1'),
    // Overwrites <0001> -> ' ' if merged globally!
  );
  // Encode "alex.rivera@studio.org" in /F1 (<0010>=a, <001B>=l, <0014>=e, <0027>=x, <0030>=., <0021>=r, <0018>=i, <0025>=v, <0022>=s, <0023>=t, <0024>=u, <0013>=d, <001E>=o, <0016>=g, <0001>=@)
  const f1EmailHex = '0010001B001400270030002100180025001400210010000100220023002400130018001E0030001E00210016';
  const dualFontStream = zlib.deflateSync(
    Buffer.from(
      `BT /F1 10 Tf <${f1EmailHex}> Tj /F2 10 Tf <0001> Tj (Master Agreement Section 9.2 fee $59.99) Tj ET`,
      'latin1',
    ),
  );
  const dualFontPdf = Buffer.concat([
    Buffer.from(
      [
        '%PDF-1.7',
        '1 0 obj << /Type /Page /Resources << /Font << /F1 2 0 R /F2 4 0 R >> >> /Contents 6 0 R >> endobj',
        '2 0 obj << /Type /Font /Subtype /Type0 /Encoding /Identity-H /DescendantFonts [20 0 R] /ToUnicode 3 0 R >> endobj',
        '20 0 obj << /Type /Font /Subtype /CIDFontType2 /BaseFont /AAA+Inter >> endobj',
        `3 0 obj << /Filter /FlateDecode /Length ${cmapF1.length} >>\nstream\r\n`,
      ].join('\n'),
      'latin1',
    ),
    cmapF1,
    Buffer.from(
      `\r\nendstream\nendobj\n4 0 obj << /Type /Font /Subtype /Type0 /Encoding /Identity-H /DescendantFonts [40 0 R] /ToUnicode 5 0 R >> endobj\n40 0 obj << /Type /Font /Subtype /CIDFontType2 /BaseFont /BBB+Inter >> endobj\n5 0 obj << /Filter /FlateDecode /Length ${cmapF2.length} >>\nstream\r\n`,
      'latin1',
    ),
    cmapF2,
    Buffer.from(
      `\r\nendstream\nendobj\n6 0 obj << /Filter /FlateDecode /Length ${dualFontStream.length} >>\nstream\r\n`,
      'latin1',
    ),
    dualFontStream,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');

  const dualAudit = inspectAndScrubPdfPayload(dualFontPdf);
  assert.equal(dualAudit.redactionCount, 1);
  assert.ok(!dualAudit.scrubbedExtractedText.includes('alex.rivera'));
  assert.ok(!dualAudit.scrubbedExtractedText.includes('studio.org'));

  // 1b. Form XObject (`/Subtype /Form`) with its own `/Resources << /Font << /F1 ... >> >>` MUST NOT be clobbered by Page `/F1`
  const formStream = zlib.deflateSync(
    Buffer.from(
      `BT /F1 10 Tf <${f1EmailHex}> Tj /F9 10 Tf ( Master Agreement Section 9.2 fee $59.99) Tj ET`,
      'latin1',
    ),
  );
  const pageWithFormStream = zlib.deflateSync(
    Buffer.from('BT /F1 10 Tf <0001> Tj /F9 10 Tf ( Section 14.3 penalty) Tj ET', 'latin1'),
  );
  const formXObjPdf = Buffer.concat([
    Buffer.from(
      `%PDF-1.7\n1 0 obj << /Type /XObject /Subtype /Form /Resources << /Font << /F1 2 0 R /F9 8 0 R >> >> /Filter /FlateDecode /Length ${formStream.length} >>\nstream\r\n`,
      'latin1',
    ),
    formStream,
    Buffer.from(
      `\r\nendstream\nendobj\n2 0 obj << /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 3 0 R >> endobj\n3 0 obj << /Filter /FlateDecode /Length ${cmapF1.length} >>\nstream\r\n`,
      'latin1',
    ),
    cmapF1,
    Buffer.from(
      `\r\nendstream\nendobj\n4 0 obj << /Type /Page /Resources << /Font << /F1 5 0 R /F9 8 0 R >> >> /Contents 7 0 R >> endobj\n5 0 obj << /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >> endobj\n6 0 obj << /Filter /FlateDecode /Length ${cmapF2.length} >>\nstream\r\n`,
      'latin1',
    ),
    cmapF2,
    Buffer.from(
      `\r\nendstream\nendobj\n7 0 obj << /Filter /FlateDecode /Length ${pageWithFormStream.length} >>\nstream\r\n`,
      'latin1',
    ),
    pageWithFormStream,
    Buffer.from(
      '\r\nendstream\nendobj\n8 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n%%EOF\n',
      'latin1',
    ),
  ]).toString('base64');

  const formAudit = inspectAndScrubPdfPayload(formXObjPdf);
  assert.equal(formAudit.redactionCount, 1);
  assert.ok(!formAudit.scrubbedExtractedText.includes('alex.rivera'));
  assert.ok(!formAudit.scrubbedExtractedText.includes('studio.org'));

  // 2. LibreOffice Writer 1-byte subset TrueType font (<01>..<06> -> "Clause") + literal/hex stream
  const libreCmap = zlib.deflateSync(
    Buffer.from(
      'begincmap\n6 beginbfchar\n<01> <0043>\n<02> <006C>\n<03> <0061>\n<04> <0075>\n<05> <0073>\n<06> <0065>\nendbfchar\nendcmap',
      'latin1',
    ),
  );
  const libreContent = zlib.deflateSync(
    Buffer.from(
      'BT /F1 12 Tf [<010203040506> -180 <010203040506>] TJ /F2 12 Tf ( Section 9.2 annual renewal fee $59.99 user bob@libre.org) Tj ET',
      'latin1',
    ),
  );
  const librePdf = Buffer.concat([
    Buffer.from(
      [
        '%PDF-1.7',
        '1 0 obj << /Type /Page /Resources << /Font << /F1 2 0 R /F2 4 0 R >> >> /Contents 5 0 R >> endobj',
        '2 0 obj << /Type /Font /Subtype /TrueType /FirstChar 1 /LastChar 6 /ToUnicode 3 0 R >> endobj',
        `3 0 obj << /Filter /FlateDecode /Length ${libreCmap.length} >>\nstream\r\n`,
      ].join('\n'),
      'latin1',
    ),
    libreCmap,
    Buffer.from(
      `\r\nendstream\nendobj\n4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n5 0 obj << /Filter /FlateDecode /Length ${libreContent.length} >>\nstream\r\n`,
      'latin1',
    ),
    libreContent,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');

  const libreAudit = inspectAndScrubPdfPayload(librePdf);
  assert.equal(libreAudit.redactionCount, 1);
  assert.ok(libreAudit.scrubbedExtractedText.includes('Clause'));
  assert.ok(!libreAudit.scrubbedExtractedText.includes('bob@libre.org'));

  // 3. ReportLab [/ASCII85Decode /FlateDecode] stream pipeline
  function encodeAscii85(buf: Buffer): string {
    let out = '';
    for (let i = 0; i < buf.length; i += 4) {
      const rem = buf.length - i;
      if (rem >= 4) {
        const val = buf.readUInt32BE(i);
        if (val === 0) {
          out += 'z';
          continue;
        }
        const chars = new Array<string>(5);
        let cur = val;
        for (let k = 4; k >= 0; k--) {
          chars[k] = String.fromCharCode((cur % 85) + 33);
          cur = Math.floor(cur / 85);
        }
        out += chars.join('');
      } else {
        const padded = Buffer.alloc(4, 0);
        buf.copy(padded, 0, i, buf.length);
        let cur = padded.readUInt32BE(0);
        const chars = new Array<string>(5);
        for (let k = 4; k >= 0; k--) {
          chars[k] = String.fromCharCode((cur % 85) + 33);
          cur = Math.floor(cur / 85);
        }
        out += chars.slice(0, rem + 1).join('');
      }
    }
    return out + '~>';
  }

  const rlFlate = zlib.deflateSync(
    Buffer.from(
      'BT /F1 10 Tf (ReportLab Master Agreement Section 9.2 fee $59.99 account sue@reportlab.org) Tj ET',
      'latin1',
    ),
  );
  const rlA85 = Buffer.from(encodeAscii85(rlFlate), 'ascii');
  const reportLabPdf = Buffer.concat([
    Buffer.from(
      `%PDF-1.4\n1 0 obj << /Filter [/ASCII85Decode /FlateDecode] /Length ${rlA85.length} >>\nstream\r\n`,
      'latin1',
    ),
    rlA85,
    Buffer.from('\r\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]).toString('base64');

  const rlAudit = inspectAndScrubPdfPayload(reportLabPdf);
  assert.equal(rlAudit.redactionCount, 1);
  assert.ok(rlAudit.scrubbedExtractedText.includes('ReportLab Master Agreement Section 9.2'));
  assert.ok(!rlAudit.scrubbedExtractedText.includes('sue@reportlab.org'));
});

test('Seam S3.13: Preserves ISO 32000-1 §7.3.4.2 unescaped balanced parentheses inside Tj and TJ contract clauses', () => {
  const balancedParenPdf = buildRealFlatePdfBase64(
    [
      'BT /F1 10 Tf',
      '(Section 2.1 Introductory Access: US$0.99 today for 14-day access.) Tj',
      '0 -14 Td (Section 9.2 Notice Cutoff: Written notice at least ten (10) calendar days prior (on or before Day 4) for alex@studio.org.) Tj',
      '0 -14 Td [(Section 14.3 Early Termination: Lump-sum fee equal to fifty percent (50%) of remaining balance ($329.95 (USD)).)] TJ',
      'ET',
    ].join('\n'),
  );

  const audit = inspectAndScrubPdfPayload(balancedParenPdf);
  assert.equal(audit.redactionCount, 1);
  assert.ok(audit.scrubbedExtractedText.includes('Section 9.2'));
  assert.ok(audit.scrubbedExtractedText.includes('ten (10) calendar days'));
  assert.ok(audit.scrubbedExtractedText.includes('Section 14.3'));
  assert.ok(audit.scrubbedExtractedText.includes('fifty percent (50%)'));
  assert.ok(!audit.scrubbedExtractedText.includes('alex@studio.org'));
});

test('Seam S3.14: Blocks TJ -150/-400 kerning PII splits, blocks spaced PII in assertZeroPiiEgress, preserves >=80KB 24-page PDFs & strips >90KB <style> blocks in MV3 fetchCrossOriginTerms', async () => {
  // 1. Exact Red-Team Probe P2: WinAnsiEncoding TJ with -150 kerning splits inside email and SSN
  const s =
    'BT /F1 11 Tf 50 750 Td (MASTER SUBSCRIPTION AGREEMENT TERMS) Tj 0 -20 Td [(Subscriber: )-150(alex.rivera)-150(@studio.org)-150( SSN: 123)-150(-45-6789)] TJ ET';
  const rawPdf =
    '%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>endobj\n4 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>endobj\n5 0 obj<< /Length ' +
    s.length +
    ' >>\nstream\n' +
    s +
    '\nendstream\nendobj\n%%EOF';

  const probeAudit = inspectAndScrubPdfPayload(Buffer.from(rawPdf, 'latin1').toString('base64'));
  assert.equal(probeAudit.redactionCount, 2);
  assert.ok(!probeAudit.scrubbedExtractedText.includes('alex.rivera'));
  assert.ok(!probeAudit.scrubbedExtractedText.includes('studio.org'));
  assert.ok(!probeAudit.scrubbedExtractedText.includes('123-45-6789'));
  assert.ok(!probeAudit.scrubbedExtractedText.includes('45-6789'));

  // 2. Spaced email/SSN variants MUST be caught by assertZeroPiiEgress (Fail-Closed) and scrubPersonalIdentifiers
  assert.throws(
    () => assertZeroPiiEgress('Subscriber: alex.rivera @studio.org SSN: 123 -45-6789'),
    PiiAirlockEgressError,
  );
  const spacedScrub = scrubPersonalIdentifiers(
    'Contact alex.rivera @ studio.org or SSN 123 - 45 - 6789.',
  );
  assert.equal(spacedScrub.redactionCount, 2);
  assert.doesNotThrow(() =>
    assertZeroPiiEgress(spacedScrub.sanitizedText, spacedScrub.redactedSpans),
  );

  // 3. 24-page (>82KB) FlateDecode PDF retains Page 19 clauses at char > 62,000 without 28KB truncation
  const fillerPage = 'CreativeStudio Enterprise Cloud Governance Terms and Conditions. '.repeat(55); // ~3,575 chars/page
  const streamChunks: string[] = [];
  for (let p = 1; p <= 24; p++) {
    const body =
      p === 19
        ? `PAGE 19 OF 24 Section 9.2 Rolling 10-Day Prior Notice Cutoff and Section 14.3 fifty percent (50%) early termination fee. ${fillerPage}`
        : `PAGE ${p} OF 24 ${fillerPage}`;
    streamChunks.push(`BT /F1 10 Tf (${body}) Tj ET`);
  }
  const longPdfB64 = buildRealFlatePdfBase64(streamChunks.join('\n'));
  const longPdfAudit = inspectAndScrubPdfPayload(longPdfB64);
  assert.ok(longPdfAudit.scrubbedExtractedText.length > 80000);
  assert.ok(longPdfAudit.scrubbedExtractedText.indexOf('Section 9.2 Rolling 10-Day') > 61550);
  assert.ok(longPdfAudit.scrubbedExtractedText.includes('Section 14.3 fifty percent (50%)'));

  // 4. Exact Red-Team Probe P3: MV3 background.ts fetchCrossOriginTerms strips >92KB <style> BEFORE slicing
  const { fetchCrossOriginTerms } = await import('../src/extension/background.ts');
  const prevFetch = globalThis.fetch;
  try {
    const longBodyAfterCss =
      'Clause preamble words. '.repeat(2800) +
      'PAGE 19 Section 14.3 fee 50% early termination penalty.';
    globalThis.fetch = (async () =>
      new Response(
        '<style>' + '.a{color:red}\n'.repeat(6600) + `</style><main>${longBodyAfterCss}</main>`,
        { status: 200, headers: { 'content-type': 'text/html' } },
      )) as typeof fetch;

    const r = await fetchCrossOriginTerms('https://x.test/tos');
    assert.equal(r.ok, true);
    assert.equal(r.plainText.includes('.a{color:red}'), false);
    assert.equal(r.plainText.includes('Section 14.3 fee 50%'), true);
    assert.ok(r.plainText.length > 62000);

    // Numeric HTML entity obfuscation (`alex&#64;studio.org`) + 100KB unclosed `<` ReDoS linear check
    globalThis.fetch = (async () =>
      new Response(
        '<div>' + '<'.repeat(100000) + '</div><main>Clause Section 9.2 contact alex&#64;studio.org</main>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      )) as typeof fetch;
    const tHtml0 = performance.now();
    const rEntity = await fetchCrossOriginTerms('https://x.test/entity');
    assert.ok(performance.now() - tHtml0 < 250, 'HTML tag stripping exhibited quadratic ReDoS');
    assert.ok(rEntity.plainText.includes('[EMAIL_REDACTED_ON_DEVICE]'));
    assert.ok(!rEntity.plainText.includes('alex@studio.org'));
    assert.ok(!rEntity.plainText.includes('&#64;'));
  } finally {
    globalThis.fetch = prevFetch;
  }

  // 5. Dot/connector-kerned (-350) TJ/Td emails, sk-proj_ split keys, sentence-end preservation, newline PII, and linear ReDoS
  const dotKernStream =
    'BT /F1 11 Tf (Master Subscription Terms Clause) Tj 0 -20 Td [(Subscriber: ) -350 (alex.) -350 (rivera) -350 (@studio.) -350 (org) -350 ( Alt: ) (ALEX.) -350 (RIVERA) -350 (@) -350 (MY-) -350 (STUDIO.) -350 (ORG) -350 ( Key: ) (sk-proj_) -350 (AbCdEfGhIjKlMnOpQrStUv1234)] TJ 0 -16 Td [(Contact alex@studio.org.) -350 (Section 14.3 applies.)] TJ ET';
  const dotKernPdf = buildRealFlatePdfBase64(dotKernStream);
  const dotKernAudit = inspectAndScrubPdfPayload(dotKernPdf);
  assert.equal(dotKernAudit.redactionCount, 4);
  assert.ok(!dotKernAudit.scrubbedExtractedText.toLowerCase().includes('rivera'));
  assert.ok(!dotKernAudit.scrubbedExtractedText.includes('AbCdEfGhIjKlMnOpQrStUv1234'));
  assert.ok(dotKernAudit.scrubbedExtractedText.includes('Section 14.3 applies.'));

  const priceSentenceScrub = scrubPersonalIdentifiers(
    'Recurring fee is $59.99. alex@studio.org agreed to Section 9.2. bob@studio.org owes $59.99.',
  );
  assert.equal(priceSentenceScrub.redactionCount, 2);
  assert.ok(priceSentenceScrub.sanitizedText.includes('$59.99.'));
  assert.ok(priceSentenceScrub.sanitizedText.includes('Section 9.2.'));

  const newlineScrub = scrubPersonalIdentifiers(
    'Subscriber: alex.rivera@\nstudio.org\nSSN: 123-\n45-6789\nPhone: +1(415) 890-2311',
  );
  assert.equal(newlineScrub.redactionCount, 3);
  assert.ok(!newlineScrub.sanitizedText.includes('+1['));
  assert.throws(
    () => assertZeroPiiEgress('Subscriber: alex.rivera@\nstudio.org\nSSN: 123-\n45-6789'),
    PiiAirlockEgressError,
  );

  const tRedos0 = performance.now();
  scrubPersonalIdentifiers('a.'.repeat(40000));
  assert.ok(performance.now() - tRedos0 < 250, 'EMAIL_RE exhibited quadratic ReDoS on dot leaders');
});

test('Seam S3.15: Scrubs cross-line Luhn cards/phones/IDs/keys, blocks TJ -300 non-punctuation kerning splits, and enforces Fail-Closed on cross-origin extensionless URLs', async () => {
  // 1. Exact Red-Team Probe P2: Cross-line pasted Luhn card and hyphenated phone
  const crossLineRaw = 'Card: 4532 0151\n1283 0366 Tel: (415) 890-\n2311 ID: 110101\n19900307451X Key: sk-proj-AbCdEfGh\n1234567890IjKlMnOp Email';
  assert.throws(() => assertZeroPiiEgress(crossLineRaw), PiiAirlockEgressError);

  const crossLineScrub = scrubPersonalIdentifiers(crossLineRaw);
  assert.equal(crossLineScrub.redactionCount, 4);
  assert.ok(!crossLineScrub.sanitizedText.includes('4532'));
  assert.ok(!crossLineScrub.sanitizedText.includes('1283'));
  assert.ok(!crossLineScrub.sanitizedText.includes('890'));
  assert.ok(!crossLineScrub.sanitizedText.includes('2311'));
  assert.ok(!crossLineScrub.sanitizedText.includes('110101'));
  assert.ok(!crossLineScrub.sanitizedText.includes('19900307451X'));
  assert.ok(!crossLineScrub.sanitizedText.includes('1234567890IjKlMnOp'));
  assert.ok(crossLineScrub.sanitizedText.endsWith(' Email'));
  assert.doesNotThrow(() =>
    assertZeroPiiEgress(crossLineScrub.sanitizedText, crossLineScrub.redactedSpans),
  );

  // 1b. Preceding line numbers, indented cross-line cards, hyphen-newline CN IDs, wrapped domains/keys, and zero ISO-date false positives
  const trickyMultiline = [
    'Step 1\n4532 0151 1283 0366',
    'Step 2\n4532 0151 1283 0366',
    'Section 9.2\n4532 0151 1283 0366',
    'Year 2024\n4532 0151 1283 0366',
    'Year 2026\n      4532 0151\n      1283 0366',
    'Dual:\n4532 0151 1283 0366\n4532 0151 1283 0366',
    'ID: 110101-\n19900307451X',
    'Email\nalex@stu\ndio.org',
    'Alt: alex.riv\nera@studio.org',
    'Key1: sk-AbCd\nEfGh1234567890IjKlMnOp',
    'Key2: sk-proj-12345678\nabcdefghijklmnop\nSubscription',
    'Dates: 2026-01-01\n2027-01-01 10 days',
  ].join('\n');
  assert.throws(() => assertZeroPiiEgress('Step 2\n4532 0151 1283 0366'), PiiAirlockEgressError);
  assert.throws(() => assertZeroPiiEgress('Section 9.2\n4532 0151 1283 0366'), PiiAirlockEgressError);
  const trickyScrub = scrubPersonalIdentifiers(trickyMultiline);
  assert.equal(trickyScrub.redactionCount, 12);
  assert.ok(trickyScrub.sanitizedText.includes('Step 1\n[CARD_REDACTED_ON_DEVICE]'));
  assert.ok(trickyScrub.sanitizedText.includes('Step 2\n[CARD_REDACTED_ON_DEVICE]'));
  assert.ok(trickyScrub.sanitizedText.includes('Section 9.2\n[CARD_REDACTED_ON_DEVICE]'));
  assert.ok(trickyScrub.sanitizedText.includes('Year 2024\n[CARD_REDACTED_ON_DEVICE]'));
  assert.ok(
    trickyScrub.sanitizedText.includes('Dual:\n[CARD_REDACTED_ON_DEVICE]\n[CARD_REDACTED_ON_DEVICE]'),
  );
  assert.ok(!trickyScrub.sanitizedText.includes('0366'));
  assert.ok(trickyScrub.sanitizedText.includes('Year 2026\n      [CARD_REDACTED_ON_DEVICE]'));
  assert.ok(trickyScrub.sanitizedText.includes('Email\n[EMAIL_REDACTED_ON_DEVICE]'));
  assert.ok(trickyScrub.sanitizedText.includes('\nSubscription'));
  assert.ok(trickyScrub.sanitizedText.includes('Dates: 2026-01-01\n2027-01-01 10 days'));
  assert.ok(!trickyScrub.sanitizedText.includes('dio.org'));
  assert.ok(!trickyScrub.sanitizedText.includes('abcdefghijklmnop'));
  assert.doesNotThrow(() =>
    assertZeroPiiEgress(trickyScrub.sanitizedText, trickyScrub.redactedSpans),
  );

  // 2. Exact Red-Team Probe P2 + all 6 non-punctuation TJ -300 splits (ID, sk-proj, AKIA prefix, phone tail, SSN group, masked card, mixed-case email, @domain)
  const tjSplitStream = [
    'BT /F1 11 Tf',
    '[(Contract Terms Clause for ID 110101)-300(19900307451X Key sk-proj-AbCdEfGh)-300(1234567890IjKlMnOp Email alex)-300(rivera@studio.org)] TJ',
    '0 -16 Td [(Tel: (415) 890-23)-300(11 SSN: 12)-300(3-45-6789 Card: **** **** **** 12)-300(34 AWS: AK)-300(IAIOSFODNN7EXAMPLE)] TJ',
    '0 -16 Td [(Upper: Alex)-300(Rivera@studio.org Dom: alex@stu)-300(dio.org contact)-300(support@studio.org)-300(Section 9.2 applies.)] TJ',
    'ET',
  ].join('\n');
  const tjSplitPdf = buildRealFlatePdfBase64(tjSplitStream);
  const tjSplitAudit = inspectAndScrubPdfPayload(tjSplitPdf);
  assert.equal(tjSplitAudit.redactionCount, 10);
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('110101'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('19900307451X'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('AbCdEfGh'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('1234567890IjKlMnOp'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('IAIOSFODNN7EXAMPLE'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('890-23'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('3-45-6789'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('**** 12'));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('Alex '));
  assert.ok(!tjSplitAudit.scrubbedExtractedText.includes('dio.org'));
  assert.ok(tjSplitAudit.scrubbedExtractedText.includes('Email [EMAIL_REDACTED_ON_DEVICE]'));
  assert.ok(tjSplitAudit.scrubbedExtractedText.includes('contact [EMAIL_REDACTED_ON_DEVICE]'));
  assert.ok(tjSplitAudit.scrubbedExtractedText.includes('Section 9.2 applies.'));

  // 3. Cross-origin CORS error, empty Content-Type, or non-OK response on extensionless external URL MUST Fail-Closed (never leak to urlContext)
  const { probeExtensionlessUrlForPdfAirlock, fetchAndScrubVerifiedExternalUrl } = await import(
    '../src/core/piiAirlockGuard.ts'
  );
  const { ClearSightHybridClient } = await import('../src/core/hybridAiClient.ts');
  const { createUnassumedOfferContext } = await import('../src/core/billingCliffEngine.ts');
  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch (CORS blocked)');
    }) as typeof fetch;

    await assert.rejects(
      () => probeExtensionlessUrlForPdfAirlock('https://docs.vendor.example/contracts/download?id=9912'),
      PdfAirlockExtractionError,
    );

    // Empty Content-Type header MUST ALSO Fail-Closed!
    globalThis.fetch = (async () => {
      const resp = new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200 });
      resp.headers.delete('content-type');
      return resp;
    }) as typeof fetch;
    await assert.rejects(
      () => probeExtensionlessUrlForPdfAirlock('https://docs.vendor.example/opaque-binary'),
      PdfAirlockExtractionError,
    );

    const client = new ClearSightHybridClient({ app: null });
    await assert.rejects(
      () =>
        client.runCloudContractActuary({
          offer: createUnassumedOfferContext(),
          rawTermsText: '',
          externalTermsUrl: 'https://docs.vendor.example/opaque-binary',
          unassumedOffer: true,
          forceFreshCloud: true,
        }),
      PdfAirlockExtractionError,
    );

    // CORS-accessible HTML page fetches ONCE and scrubs embedded PII locally without reconnecting via urlContext
    let htmlFetchCalls = 0;
    globalThis.fetch = (async () => {
      htmlFetchCalls++;
      return new Response('<html><body>Subscription Terms Section 9.2 contact alex@studio.org</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }) as typeof fetch;
    const htmlProbe = await probeExtensionlessUrlForPdfAirlock('https://merchant.example/legal/terms');
    assert.equal(htmlProbe, null);

    htmlFetchCalls = 0;
    const verifiedHtml = await fetchAndScrubVerifiedExternalUrl(
      'https://merchant.example/legal/terms?user=bob%40studio.org',
    );
    assert.equal(htmlFetchCalls, 1);
    assert.equal(verifiedHtml.redactionCount, 1);
    assert.equal(verifiedHtml.urlRedactionCount, 1);
    assert.ok(!verifiedHtml.scrubbedPlainText.includes('alex@studio.org'));
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Seam S3.16: Enforces MV3 fetchCrossOriginTerms MIME Fail-Closed, decodes UTF-16LE/BE & BOM charsets cleanly, and blocks NUL-byte / zero-width PII obfuscation', async () => {
  const { fetchCrossOriginTerms } = await import('../src/extension/background.ts');
  const { fetchAndScrubVerifiedExternalUrl, probeExtensionlessUrlForPdfAirlock } = await import(
    '../src/core/piiAirlockGuard.ts'
  );

  const prevFetch = globalThis.fetch;
  try {
    const rawCreds = 'Section 9.2 Customer alex@studio.org SSN 123-45-6789 Card 4532015112830366';
    const utf16LeNoBom = Buffer.from(rawCreds, 'utf16le');
    const utf16LeWithBom = Buffer.concat([Buffer.from([0xff, 0xfe]), utf16LeNoBom]);
    const utf16BeNoBom = Buffer.alloc(utf16LeNoBom.length);
    for (let i = 0; i < utf16LeNoBom.length; i += 2) {
      utf16BeNoBom[i] = utf16LeNoBom[i + 1];
      utf16BeNoBom[i + 1] = utf16LeNoBom[i];
    }
    const utf16BeWithBom = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16BeNoBom]);

    globalThis.fetch = (async (input: string | URL | Request) => {
      const u = String(input);
      if (u.includes('empty-ct')) {
        const r = new Response('Subscription Terms $59/mo', { status: 200 });
        r.headers.delete('content-type');
        return r;
      }
      if (u.includes('octet')) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x41, 0x42]), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        });
      }
      if (u.includes('utf16le-bom')) {
        return new Response(utf16LeWithBom, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-16le' },
        });
      }
      if (u.includes('utf16le-nobom')) {
        return new Response(utf16LeNoBom, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-16le' },
        });
      }
      if (u.includes('utf16be-bom-bare')) {
        return new Response(utf16BeWithBom, {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
      if (u.includes('spoofed-utf8-with-nul')) {
        return new Response(utf16LeNoBom, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
      if (u.includes('utf32-bom')) {
        return new Response(new Uint8Array([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00]), {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
      if (u.includes('bomless-utf16')) {
        return new Response(utf16LeNoBom, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-16' },
        });
      }
      if (u.includes('byteswapped-utf16')) {
        return new Response(utf16BeNoBom, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-16le' },
        });
      }
      if (u.includes('bom-unsupported-charset')) {
        return new Response(utf16LeWithBom, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=hz-gb-2312' },
        });
      }
      if (u.includes('meta-win1252')) {
        const win1252Html = Buffer.concat([
          Buffer.from('<html><head><meta charset="windows-1252"></head><body>Clause ', 'ascii'),
          Buffer.from([0xa7]), // '§' in Windows-1252 (invalid standalone UTF-8 byte)
          Buffer.from('9.2 contact alex&#173;@studio.org</body></html>', 'ascii'),
        ]);
        return new Response(win1252Html, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    // 1. MV3 fetchCrossOriginTerms MUST Fail-Closed on empty Content-Type & application/octet-stream
    const mv3EmptyCt = await fetchCrossOriginTerms('https://vendor.example/empty-ct');
    assert.equal(mv3EmptyCt.ok, false);
    assert.equal(mv3EmptyCt.blockedByAirlock, true);

    const mv3Octet = await fetchCrossOriginTerms('https://vendor.example/octet');
    assert.equal(mv3Octet.ok, false);
    assert.equal(mv3Octet.blockedByAirlock, true);

    // 2. UTF-16LE (with & without BOM) and UTF-16BE BOM MUST decode cleanly & scrub 100% of PII on Web & MV3
    for (const slug of ['utf16le-bom', 'utf16le-nobom', 'utf16be-bom-bare']) {
      const webRes = await fetchAndScrubVerifiedExternalUrl(`https://vendor.example/${slug}`);
      assert.equal(webRes.redactionCount, 3, `Expected 3 redactions on ${slug}`);
      assert.equal(webRes.scrubbedPlainText.includes('\x00'), false);
      assert.equal(webRes.scrubbedPlainText.includes('alex@studio.org'), false);
      assert.equal(webRes.scrubbedPlainText.includes('123-45-6789'), false);
      assert.equal(webRes.scrubbedPlainText.includes('4532015112830366'), false);

      const mv3Res = await fetchCrossOriginTerms(`https://vendor.example/${slug}`);
      assert.equal(mv3Res.ok, true);
      assert.equal(mv3Res.plainText.includes('\x00'), false);
      assert.equal(mv3Res.plainText.includes('[EMAIL_REDACTED_ON_DEVICE]'), true);
      assert.equal(mv3Res.plainText.includes('alex@studio.org'), false);
      assert.equal(mv3Res.plainText.includes('4532015112830366'), false);
    }

    // 3. Mislabeled UTF-8 containing raw NUL bytes or UTF-32 BOM MUST Fail-Closed
    await assert.rejects(
      () => fetchAndScrubVerifiedExternalUrl('https://vendor.example/spoofed-utf8-with-nul'),
      PdfAirlockExtractionError,
    );
    await assert.rejects(
      () => probeExtensionlessUrlForPdfAirlock('https://vendor.example/spoofed-utf8-with-nul'),
      PdfAirlockExtractionError,
    );
    await assert.rejects(
      () => fetchAndScrubVerifiedExternalUrl('https://vendor.example/utf32-bom'),
      PdfAirlockExtractionError,
    );
    const mv3Spoofed = await fetchCrossOriginTerms('https://vendor.example/spoofed-utf8-with-nul');
    assert.equal(mv3Spoofed.ok, false);
    assert.equal(mv3Spoofed.blockedByAirlock, true);

    for (const badSlug of ['bomless-utf16', 'byteswapped-utf16', 'bom-unsupported-charset']) {
      await assert.rejects(
        () => fetchAndScrubVerifiedExternalUrl(`https://vendor.example/${badSlug}`),
        PdfAirlockExtractionError,
        `Expected ${badSlug} to Fail-Closed`,
      );
    }

    // 3b. HTML <meta charset="windows-1252"> with 0xA7 ('§') and &#173; soft-hyphen obfuscated email
    const win1252Res = await fetchAndScrubVerifiedExternalUrl('https://vendor.example/meta-win1252');
    assert.equal(win1252Res.redactionCount, 1);
    assert.ok(win1252Res.scrubbedPlainText.includes('§9.2'));
    assert.ok(!win1252Res.scrubbedPlainText.includes('alex'));

    // 4. Defense-in-depth: NUL-byte, zero-width-space, soft-hyphen (\u00AD), and + URL composition
    const { sanitizeExternalUrlForAirlock } = await import('../src/core/piiAirlockGuard.ts');
    assert.throws(() => assertZeroPiiEgress('a\x00l\x00e\x00x@studio.org'), PiiAirlockEgressError);
    assert.throws(
      () => assertZeroPiiEgress('Card 4532\u200B0151\u200B1283\u200B0366'),
      PiiAirlockEgressError,
    );
    assert.throws(
      () => assertZeroPiiEgress('card=4532+%E2%80%8B0151+1283+0366'),
      PiiAirlockEgressError,
    );
    assert.throws(
      () => assertZeroPiiEgress('card=4532+%C2%AD0151+1283+0366'),
      PiiAirlockEgressError,
    );
    const softUrlScrub = sanitizeExternalUrlForAirlock(
      'https://x.test/?card=4532+%C2%AD0151+1283+0366',
    );
    assert.equal(softUrlScrub.redactionCount, 1);
    assert.ok(!softUrlScrub.sanitizedText.includes('4532'));
    const zwScrub = scrubPersonalIdentifiers(
      'Email a\x00l\u200Bex@studio.org Card 4532\u00AD0151\u00AD1283\u00AD0366',
    );
    assert.equal(zwScrub.redactionCount, 2);
    assert.doesNotThrow(() => assertZeroPiiEgress(zwScrub.sanitizedText, zwScrub.redactedSpans));
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Seam S3.17: Scrubs cross-line Td PDF emails/cards/phones/SSNs, TLD/multi-line wraps, AND HTML <wbr>/inline-tag/entity credentials in O(N) without double-decoding', async () => {
  const { fetchCrossOriginTerms } = await import('../src/extension/background.ts');
  const { fetchAndScrubVerifiedExternalUrl } = await import('../src/core/piiAirlockGuard.ts');

  // 1. Exact Red-Team Probe P2 + adversarial multi-wrap PDF streams:
  //    - Cross-line `alex@stu\ndio.org` & `alex.riv\nera@studio.org`
  //    - TLD wrap `(alex@studio.c)` + `(om)` AND complete email `(bob@studio.com)` + `(active)` prose preservation
  //    - Stacked wrap before `@`: `(carol@studio.org)` + `(dave.smith)` + `(@acme.io)`
  //    - 3-line local atom wrap: `(erin.ri)` + `(ve)` + `(ra@studio.org)`
  //    - Mid-digit-group SSN `(123-4)` + `(5-6789)`, phone `((415) 89)` + `(0-2311)`, masked card `(Visa •••• 48)` + `(29)`, and Luhn card
  const pdfStream = [
    'BT /F1 11 Tf 72 720 Td (Terms Section 9.2 Notice) Tj',
    '0 -16 Td (Contact alex@stu) Tj 0 -16 Td (dio.org and alex.riv) Tj 0 -16 Td (era@studio.org active) Tj',
    '0 -16 Td (TldWrap frank@studio.c) Tj 0 -16 Td (om EndWrap grace@studio.com) Tj 0 -16 Td (retainedword;) Tj',
    '0 -16 Td (carol@studio.org) Tj 0 -16 Td (dave.smith) Tj 0 -16 Td (@acme.io) Tj',
    '0 -16 Td (erin.ri) Tj 0 -16 Td (ve) Tj 0 -16 Td (ra@studio.org) Tj',
    '0 -16 Td (SSN 123-4) Tj 0 -16 Td (5-6789 Visa **** 48) Tj 0 -16 Td (29) Tj',
    '0 -16 Td (Card 4532 0151) Tj 0 -16 Td (1283 0366 Tel (415) 89) Tj 0 -16 Td (0-2311 end) Tj ET',
  ].join('\n');
  const pdfB64 = buildRealFlatePdfBase64(pdfStream);
  const pdfAudit = inspectAndScrubPdfPayload(pdfB64);
  assert.equal(pdfAudit.redactionCount, 11);
  for (const leakedToken of [
    'alex@stu',
    'dio.org',
    'alex.riv',
    'era@studio.org',
    'frank@studio',
    'grace@studio',
    'carol@studio',
    'dave.smith',
    '@acme.io',
    'erin.ri',
    'ra@studio.org',
    '123-4',
    '5-6789',
    '4829',
    '4532',
    '1283',
    '890-',
    '0-2311',
    '2311',
  ]) {
    assert.equal(
      pdfAudit.scrubbedExtractedText.includes(leakedToken),
      false,
      `PDF leaked "${leakedToken}" in: ${pdfAudit.scrubbedExtractedText}`,
    );
  }
  assert.equal(pdfAudit.scrubbedExtractedText.includes('Terms Section 9.2 Notice'), true);
  assert.equal(pdfAudit.scrubbedExtractedText.includes('retainedword'), true);

  // Defense-in-depth: subdomain dot wraps, unlisted TLD wraps (`.l\naw`), spaced dots, prefix syllables, & ReDoS immunity
  const extraPdfStream = [
    'BT /F1 11 Tf 72 720 Td (Subdomain wraps Clauses Section 9.2:) Tj',
    '0 -16 Td (alex@a.b.) Tj 0 -16 Td (org) Tj',
    '0 -16 Td (alex@mail.studio) Tj 0 -16 Td (.org) Tj',
    '0 -16 Td (alex@firm.l) Tj 0 -16 Td (aw) Tj',
    '0 -16 Td (an) Tj 0 -16 Td (drew@studio.org) Tj',
    '0 -16 Td (no) Tj 0 -16 Td (ah@studio.org) Tj',
    '0 -16 Td (he) Tj 0 -16 Td (len@studio.org) Tj',
    '0 -16 Td (ry) Tj 0 -16 Td (an) Tj 0 -16 Td (.smith@studio.org) Tj',
    '0 -16 Td (erin.) Tj 0 -16 Td (to) Tj 0 -16 Td (m@studio.org) Tj',
    '0 -16 Td (john.) Tj 0 -16 Td (us) Tj 0 -16 Td (er@studio.org) Tj',
    '0 -16 Td (admin) Tj 0 -16 Td (@studio.org) Tj',
    '0 -16 Td (contact) Tj 0 -16 Td (@studio.org) Tj ET',
  ].join('\n');
  const extraPdfAudit = inspectAndScrubPdfPayload(buildRealFlatePdfBase64(extraPdfStream));
  assert.equal(extraPdfAudit.redactionCount, 11);
  assert.equal(
    extraPdfAudit.scrubbedExtractedText,
    `Subdomain wraps Clauses Section 9.2: ${Array(11).fill('[EMAIL_REDACTED_ON_DEVICE]').join(' ')}`,
  );

  const spacedDotScrub = scrubPersonalIdentifiers(
    'Spaced1: alex@studio . org Spaced2: alex . rivera @ studio . org',
  );
  assert.equal(spacedDotScrub.redactionCount, 2);
  assert.equal(spacedDotScrub.sanitizedText.includes('alex'), false);
  assert.equal(spacedDotScrub.sanitizedText.includes('rivera'), false);
  assert.throws(() => assertZeroPiiEgress('Leak alex@studio . org end'), PiiAirlockEgressError);
  assert.throws(() => assertZeroPiiEgress('Leak alex@firm.l\naw end'), PiiAirlockEgressError);
  assert.throws(() => assertZeroPiiEgress('Leak alex@studio.c\nom end'), PiiAirlockEgressError);
  assert.throws(() => assertZeroPiiEgress('Leak 123-4\n5-6789 end'), PiiAirlockEgressError);
  assert.throws(() => assertZeroPiiEgress('Leak (415) 89\n0-2311 end'), PiiAirlockEgressError);

  // Zero-overlap EMAIL_DOM_WRAP_GUARD linear check on 160 KB separator lines after `@`
  const redosSepCheck = scrubPersonalIdentifiers(`a@b\n${'-'.repeat(160000)}\n${'a-'.repeat(40000)}`);
  assert.equal(redosSepCheck.redactionCount, 0);

  // 2. Exact Red-Team Probe P2 + adversarial HTML phase-order, entity-in-tag, attribute `>`, newline entities, & zero double-decode
  const prevFetch = globalThis.fetch;
  try {
    const htmlBody = [
      '<html><body><p>Subscription Clause Section 9.2:</p>',
      '<p>Wrap1: alex@stu\ndio.org Wrap2: alex.riv\nera@studio.org</p>',
      '<p>Wbr: alex@stu<wbr>dio.org Span: alex@<span>stu</span>dio.org Comment: alex@stu<!--x-->dio.org</p>',
      '<p>EntityInSpan: alex@stu<span>&#100;</span>io.org DotSpan: alex.<span>&#114;ivera</span>@studio.org PctSpan: alex%<span>20</span>@studio.org</p>',
      '<p>AttrGt: alex@<span title="a>b">stu</span>dio.org InsTag: alex@<ins>stu</ins>dio.org KbdTag: bob@<kbd>stu</kbd>dio.org</p>',
      '<p>NlEnt: alex@stu&#10;dio.org HexNl: bob@stu&#x0a;dio.org NamedNl: carol@stu&NewLine;dio.org TabEnt: dave&Tab;@studio.org</p>',
      '<p>Entities: alex&commat;studio&period;org SSN: 123&hyphen;45&hyphen;6789 Card: 4532&shy;0151&shy;1283&shy;0366</p>',
      '</body></html>',
    ].join('\n');
    globalThis.fetch = (async () =>
      new Response(htmlBody, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })) as typeof fetch;

    const webHtml = await fetchAndScrubVerifiedExternalUrl('https://vendor.example/html-terms');
    assert.equal(webHtml.redactionCount, 18);
    for (const forbidden of [
      'alex',
      'bob',
      'carol',
      'dave',
      'dio.org',
      'io.org',
      'studio',
      '123-',
      '6789',
      '4532',
      '0366',
      '&commat;',
      '&period;',
      'a>b',
    ]) {
      assert.equal(
        webHtml.scrubbedPlainText.includes(forbidden),
        false,
        `Leaked "${forbidden}" in webHtml: ${webHtml.scrubbedPlainText}`,
      );
    }

    const mv3Html = await fetchCrossOriginTerms('https://vendor.example/html-terms');
    assert.equal(mv3Html.ok, true);
    assert.equal(mv3Html.plainText.includes('alex'), false);
    assert.equal(mv3Html.plainText.includes('dio.org'), false);
    assert.equal(mv3Html.plainText.includes('4532'), false);

    // 3. Single-pass entity decoding MUST NOT double-decode escaped literal entity docs (`&#38;commat;`, `&#x26;#64;`, `&amp;commat;`)
    const escapedEntityHtml =
      '<p>Terms Section 9.2 Literal entity docs: foo&#38;commat;bar.org and foo&#x26;#64;bar.org and user&amp;commat;example.com</p>';
    globalThis.fetch = (async () =>
      new Response(escapedEntityHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })) as typeof fetch;
    const escapedRes = await fetchAndScrubVerifiedExternalUrl('https://vendor.example/escaped-docs');
    assert.equal(escapedRes.redactionCount, 0);
    assert.equal(escapedRes.scrubbedPlainText.includes('foo&commat;bar.org'), true);
    assert.equal(escapedRes.scrubbedPlainText.includes('foo&#64;bar.org'), true);
    assert.equal(escapedRes.scrubbedPlainText.includes('user&commat;example.com'), true);

    // 3b. Sibling inline elements (`</span><span>`) MUST preserve boundaries (`2026`, `ext`) while prefix tags (`<span>alex.</span>rivera@...`) redact whole
    const siblingInlineHtml = [
      '<html><body><p>Terms Section 9.2:</p>',
      '<p><span>alex@studio.org</span><span>2026</span></p>',
      '<p><span>123-45-6789</span><span>2026</span></p>',
      '<p><span>(415) 890-2311</span><span>ext</span></p>',
      '<p><span>alex.</span>rivera@studio.org</p>',
      '<p><span>bob@acme.io</span><span>carol@acme.io</span></p>',
      '</body></html>',
    ].join('\n');
    globalThis.fetch = (async () =>
      new Response(siblingInlineHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })) as typeof fetch;
    const siblingRes = await fetchAndScrubVerifiedExternalUrl('https://vendor.example/sibling-spans');
    assert.equal(siblingRes.redactionCount, 6);
    assert.equal(siblingRes.scrubbedPlainText.includes('[EMAIL_REDACTED_ON_DEVICE] 2026'), true);
    assert.equal(siblingRes.scrubbedPlainText.includes('[ID_REDACTED_ON_DEVICE] 2026'), true);
    assert.equal(siblingRes.scrubbedPlainText.includes('[PHONE_REDACTED_ON_DEVICE] ext'), true);
    for (const leaked of ['alex', 'rivera', '123-45', '890-2311', 'bob', 'carol', 'acme']) {
      assert.equal(
        siblingRes.scrubbedPlainText.includes(leaked),
        false,
        `Sibling inline HTML leaked "${leaked}": ${siblingRes.scrubbedPlainText}`,
      );
    }

    // 4. Adversarial unclosed/repeated comments & tags execute linearly (no ReDoS / O(N^2) hang)
    for (const adversarialHtml of [
      `<p>Clause 9.2</p>a${'<!--x-->'.repeat(5000)} `,
      `<p>Clause 9.2</p>${'a<!--'.repeat(32000)}`,
      `<p>Clause 9.2</p>${'<span title="a>b">x</span>'.repeat(10000)}`,
    ]) {
      globalThis.fetch = (async () =>
        new Response(adversarialHtml, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })) as typeof fetch;
      const advRes = await fetchAndScrubVerifiedExternalUrl('https://vendor.example/adv-html');
      assert.equal(advRes.scrubbedPlainText.includes('Clause 9.2'), true);
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Seam S3.18: Scrubs Best Buy cross-line hyphen/Unicode-dash phones without self-destructing, allows 250+500+1000 & total=250+500+1000 math, and scrubs raw percent-encoded PII', () => {
  // 1. Cross-line newline BEFORE hyphen (`888\n-237-8289`, `1\n-\n888\n-\n237\n-\n8289`) in PDF stream & Unicode en-dash (`\u2013`) in text
  const bestBuyPdfB64 = buildRealFlatePdfBase64(
    [
      'BT /F1 10 Tf',
      '(Best Buy Membership Subscription Terms Section 4.1 automatic renewal at $179.99/yr.) Tj',
      '0 -14 Td (Call Geek Squad at 1) Tj 0 -14 Td (- 888) Tj 0 -14 Td (- 237 - 8289 or 888) Tj 0 -14 Td (-237-8290.) Tj',
      '0 -14 Td (Tier credit formula: total=250+500+1000 and 100+250+1500 bonus points.) Tj',
      'ET',
    ].join('\n'),
  );

  const audit = inspectAndScrubPdfPayload(bestBuyPdfB64);
  assert.ok(audit.redactionCount >= 2);
  assert.equal(audit.scrubbedExtractedText.includes('8289'), false);
  assert.equal(audit.scrubbedExtractedText.includes('8290'), false);
  assert.equal(audit.scrubbedExtractedText.includes('total=250+500+1000'), true);
  assert.doesNotThrow(() => assertZeroPiiEgress(audit.scrubbedExtractedText, audit.redactedSpans));

  const unicodeDashScrub = scrubPersonalIdentifiers(
    'Support: 415\u2013890\u20132311 and SSN 123\u201345\u20136789.',
  );
  assert.equal(unicodeDashScrub.redactionCount, 2);
  assert.equal(unicodeDashScrub.sanitizedText.includes('2311'), false);
  assert.equal(unicodeDashScrub.sanitizedText.includes('6789'), false);
  assert.doesNotThrow(() =>
    assertZeroPiiEgress(unicodeDashScrub.sanitizedText, unicodeDashScrub.redactedSpans),
  );

  // 2. Arithmetic `+` / `-` / `(...)` in contracts or Python code MUST NOT trigger false-positive phone errors, while form-encoded card/phone leaks STILL fail closed
  assert.doesNotThrow(() =>
    assertZeroPiiEgress(
      'Python sum: total=250+500+1000, tiers 250+500+1000, net 250 + 500 - 1000, and (250)+500+1000 apply.',
    ),
  );
  assert.throws(
    () => assertZeroPiiEgress('card=4532+%E2%80%8B0151+1283+0366'),
    PiiAirlockEgressError,
  );
  assert.throws(
    () => assertZeroPiiEgress('phone=415+890-2311'),
    PiiAirlockEgressError,
  );

  // 3. Raw percent-encoded email & spaced/parenthesized phones in plain text are scrubbed cleanly so assertZeroPiiEgress passes
  const pctScrub = scrubPersonalIdentifiers(
    'Send notice to mailto:alex.rivera%40studio.org or Call 415 890%2D2311 or (415)%20890-2312 (50% early fee applies).',
  );
  assert.equal(pctScrub.redactionCount, 3);
  assert.equal(pctScrub.sanitizedText.includes('alex.rivera'), false);
  assert.equal(pctScrub.sanitizedText.includes('2311'), false);
  assert.equal(pctScrub.sanitizedText.includes('2312'), false);
  assert.equal(pctScrub.sanitizedText.includes('50% early fee'), true);
  assert.doesNotThrow(() => assertZeroPiiEgress(pctScrub.sanitizedText, pctScrub.redactedSpans));
});
