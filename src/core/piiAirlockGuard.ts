/**
 * Client-Side PII Airlock & Zero-Sensitive-Egress Firewall (SPEC-CLEARSIGHT-V2 §2.1 & Seam S3).
 *
 * Scrubs personal emails, phone numbers, Luhn-verified payment cards, SSN/ID numbers,
 * and account tokens locally across BOTH pasted text AND uploaded PDF binaries BEFORE any
 * payload touches Cloud AI.
 */

export class PiiAirlockEgressError extends Error {
  public readonly leakedTokens: string[];

  constructor(leakedTokens: string[]) {
    super(
      `ClearSight PII Airlock blocked cloud egress: detected ${leakedTokens.length} unredacted personal token(s).`,
    );
    this.name = 'PiiAirlockEgressError';
    this.leakedTokens = leakedTokens;
  }
}

export interface ScrubbedTextResult {
  sanitizedText: string;
  redactedSpans: string[];
  redactionCount: number;
}

export function passesLuhnCheck(digitsOnly: string): boolean {
  if (!/^\d{13,19}$/.test(digitsOnly)) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let d = digitsOnly.charCodeAt(i) - 48;
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CN_ID_RE = /\b\d{17}[\dXx]\b/g;
const MASKED_CARD_TAIL_RE =
  /(?:••••|\*{4}|xxxx)[\s-]*(?:••••|\*{4}|xxxx)?[\s-]*(?:••••|\*{4}|xxxx)?[\s-]*\d{4}\b/gi;
const CANDIDATE_CARD_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g;
const SECRET_KEY_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{33}|ghp_[A-Za-z0-9]{20,})\b/g;

export function scrubPersonalIdentifiers(rawText: string): ScrubbedTextResult {
  const redactedSpans: string[] = [];
  let text = rawText;

  const replaceAndRecord = (
    re: RegExp,
    placeholder: string,
    validator?: (match: string) => boolean,
  ) => {
    text = text.replace(re, (match) => {
      if (validator && !validator(match)) return match;
      redactedSpans.push(match.trim());
      return placeholder;
    });
  };

  replaceAndRecord(SECRET_KEY_RE, '[SECRET_REDACTED_ON_DEVICE]');
  replaceAndRecord(EMAIL_RE, '[EMAIL_REDACTED_ON_DEVICE]');
  replaceAndRecord(SSN_RE, '[ID_REDACTED_ON_DEVICE]');
  replaceAndRecord(CN_ID_RE, '[ID_REDACTED_ON_DEVICE]');
  replaceAndRecord(MASKED_CARD_TAIL_RE, '[CARD_REDACTED_ON_DEVICE]');
  replaceAndRecord(CANDIDATE_CARD_RE, '[CARD_REDACTED_ON_DEVICE]', (m) => {
    const digits = m.replace(/\D/g, '');
    return passesLuhnCheck(digits);
  });
  replaceAndRecord(PHONE_RE, '[PHONE_REDACTED_ON_DEVICE]');

  return {
    sanitizedText: text,
    redactedSpans,
    redactionCount: redactedSpans.length,
  };
}

/**
 * Inspects base64-encoded PDF bytes locally: extracts printable ASCII/Latin1 runs, checks whether
 * any personal identifiers appear in the raw PDF, and if so withholds the raw binary and emits
 * only locally scrubbed text!
 */
export function inspectAndScrubPdfPayload(pdfBase64NoPrefix: string): {
  allowRawPdfInlineData: boolean;
  scrubbedExtractedText: string;
  redactedSpans: string[];
} {
  let rawLatin = '';
  if (typeof atob === 'function') {
    rawLatin = atob(pdfBase64NoPrefix);
  } else {
    rawLatin = Buffer.from(pdfBase64NoPrefix, 'base64').toString('latin1');
  }

  const printableRuns = rawLatin.match(/[\x20-\x7E]{5,}/g) ?? [];
  const joinedPrintable = printableRuns.join(' ');
  const scrubbed = scrubPersonalIdentifiers(joinedPrintable);

  return {
    allowRawPdfInlineData: scrubbed.redactionCount === 0,
    scrubbedExtractedText: scrubbed.sanitizedText.slice(0, 28000),
    redactedSpans: scrubbed.redactedSpans,
  };
}

export function assertZeroPiiEgress(outboundPayloadText: string, knownPrivateSpans: string[] = []): void {
  const leaked: string[] = [];
  const normalizedOut = outboundPayloadText.normalize('NFKC').toLowerCase();

  for (const span of knownPrivateSpans) {
    const clean = span.trim().normalize('NFKC').toLowerCase();
    if (clean.length >= 4 && normalizedOut.includes(clean)) {
      leaked.push(span);
    }
  }

  const residualEmails = outboundPayloadText.match(EMAIL_RE) ?? [];
  for (const em of residualEmails) {
    leaked.push(em);
  }

  const residualKeys = outboundPayloadText.match(SECRET_KEY_RE) ?? [];
  for (const k of residualKeys) {
    leaked.push(k);
  }

  const cardCandidates = outboundPayloadText.match(CANDIDATE_CARD_RE) ?? [];
  for (const cand of cardCandidates) {
    if (passesLuhnCheck(cand.replace(/\D/g, ''))) {
      leaked.push(cand);
    }
  }

  if (leaked.length > 0) {
    throw new PiiAirlockEgressError(leaked);
  }
}
