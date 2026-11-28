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
