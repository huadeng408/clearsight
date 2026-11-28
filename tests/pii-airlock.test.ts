import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertZeroPiiEgress,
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

  // Must preserve exact public contract math tokens!
  assert.ok(res.sanitizedText.includes('$0.99'));
  assert.ok(res.sanitizedText.includes('US$59.99/mo'));
  assert.ok(res.sanitizedText.includes('+$14.99'));
  assert.ok(res.sanitizedText.includes('§9.2 & §14.3'));

  // Sanitized text passes fail-closed egress firewall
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

test('Seam S3.3: extractOfferPricingFromCopy extracts pure numeric/enum offer vector', () => {
  const offer = extractOfferPricingFromCopy(
    'Start your 14-Day Trial for $0.99 today, then US$59.99/mo +$14.99 Cloud Stock (minimum 3 seats)',
  );
  assert.equal(offer.currency, 'USD');
  assert.equal(offer.introPrice, 0.99);
  assert.equal(offer.trialDays, 14);
  assert.equal(offer.recurringPrice, 59.99);
  assert.equal(offer.billingPeriod, 'month');
  assert.equal(offer.precheckedAddonPrice, 14.99);
  assert.equal(offer.seats, 3);
});
