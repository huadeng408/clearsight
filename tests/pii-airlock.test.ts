import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertZeroPiiEgress,
  inspectAndScrubPdfPayload,
  passesLuhnCheck,
  PiiAirlockEgressError,
  scrubPersonalIdentifiers,
} from '../src/core/piiAirlockGuard.ts';
import { extractOfferPricingFromCopy } from '../src/core/domClusterResolver.ts';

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

test('Seam S3.2: assertZeroPiiEgress throws PiiAirlockEgressError when any raw secret/email/card leaks', () => {
  assert.equal(passesLuhnCheck('4532015112830366'), true);
  assert.throws(
    () => assertZeroPiiEgress('Audit payload for user jane.doe@company.com with §14.3'),
    PiiAirlockEgressError,
  );
  assert.throws(
    () => assertZeroPiiEgress('Card leaked: 4532-0151-1283-0366'),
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

test('Seam S3.5: inspectAndScrubPdfPayload blocks raw PDF binary egress when personal identifiers appear in PDF stream', () => {
  const pdfWithEmail = Buffer.from(
    '%PDF-1.7 (Customer alex.rivera@studio.org) (Section 9.2 10-day prior notice $59.99/mo)',
    'latin1',
  ).toString('base64');
  const audit = inspectAndScrubPdfPayload(pdfWithEmail);
  assert.equal(audit.allowRawPdfInlineData, false);
  assert.ok(!audit.scrubbedExtractedText.includes('alex.rivera@studio.org'));
  assert.ok(audit.scrubbedExtractedText.includes('Section 9.2'));

  const cleanPublicPdf = Buffer.from(
    '%PDF-1.7 (Public Master Terms Section 9.2 10-day prior cancellation notice)',
    'latin1',
  ).toString('base64');
  const cleanAudit = inspectAndScrubPdfPayload(cleanPublicPdf);
  assert.equal(cleanAudit.allowRawPdfInlineData, true);
});
