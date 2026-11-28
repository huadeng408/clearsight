/**
 * Fail-Closed Client-Side PII Airlock & Zero-Binary-Egress Firewall (SPEC-CLEARSIGHT-V2 §2.1 & Seam S3).
 *
 * Security Guarantees:
 * 1. Raw PDF binaries and raw HTML bytes NEVER leave the browser (`inlineData` binary egress is 100% forbidden).
 * 2. Uploaded PDFs are decompressed locally via `fflate` (`/FlateDecode` zlib/deflate + PNG row predictors +
 *    `/ASCIIHexDecode`), strictly extracting page text operators (`[...] TJ` stripped before standalone `(...)`/`<...>`
 *    to prevent kerning-split PII fragments from leaking) while ignoring `/Info` & XMP metadata dictionaries.
 * 3. Encrypted (`/Encrypt`), unsupported-filter (`/LZWDecode`, `/ASCII85Decode`), image-only scanned PDFs, or
 *    unreadable custom-glyph PDFs FAIL CLOSED (`PdfAirlockExtractionError`).
 */
import { inflateSync, unzlibSync } from 'fflate';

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

export class PdfAirlockExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfAirlockExtractionError';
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

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i) & 0xff;
    }
    return out;
  }
  return new Uint8Array(Buffer.from(clean, 'base64'));
}

function uint8ToLatin1(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

function decodeAsciiHexBytes(src: Uint8Array): Uint8Array {
  const hexChars: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === 0x3e) break;
    const isDigit = ch >= 0x30 && ch <= 0x39;
    const isUpper = ch >= 0x41 && ch <= 0x46;
    const isLower = ch >= 0x61 && ch <= 0x66;
    if (isDigit || isUpper || isLower) {
      hexChars.push(ch);
    }
  }
  if (hexChars.length % 2 === 1) hexChars.push(0x30);
  const out = new Uint8Array(hexChars.length / 2);
  for (let i = 0; i < out.length; i++) {
    const pair = String.fromCharCode(hexChars[i * 2], hexChars[i * 2 + 1]);
    out[i] = parseInt(pair, 16);
  }
  return out;
}

function undoPngPredictor(raw: Uint8Array, columns: number): Uint8Array {
  const stride = columns + 1;
  if (columns <= 0 || raw.length < stride) return raw;
  const rows = Math.floor(raw.length / stride);
  const out = new Uint8Array(rows * columns);
  for (let r = 0; r < rows; r++) {
    const filterType = raw[r * stride];
    const rowIn = r * stride + 1;
    const rowOut = r * columns;
    const prevOut = (r - 1) * columns;
    for (let c = 0; c < columns; c++) {
      const x = raw[rowIn + c];
      const left = c >= 1 ? out[rowOut + c - 1] : 0;
      const up = r >= 1 ? out[prevOut + c] : 0;
      const upLeft = r >= 1 && c >= 1 ? out[prevOut + c - 1] : 0;
      if (filterType === 1) {
        out[rowOut + c] = (x + left) & 0xff;
      } else if (filterType === 2) {
        out[rowOut + c] = (x + up) & 0xff;
      } else if (filterType === 3) {
        out[rowOut + c] = (x + Math.floor((left + up) / 2)) & 0xff;
      } else if (filterType === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        out[rowOut + c] = (x + pr) & 0xff;
      } else {
        out[rowOut + c] = x;
      }
    }
  }
  return out;
}

function inflatePdfStream(streamBytes: Uint8Array): Uint8Array | null {
  let trimmed = streamBytes;
  while (
    trimmed.length > 0 &&
    (trimmed[trimmed.length - 1] === 0x0a || trimmed[trimmed.length - 1] === 0x0d)
  ) {
    trimmed = trimmed.subarray(0, trimmed.length - 1);
  }
  for (const candidate of [streamBytes, trimmed]) {
    try {
      return unzlibSync(candidate);
    } catch {
      try {
        return inflateSync(candidate);
      } catch {
        // Try next slice variant
      }
    }
  }
  return null;
}

function decodePossibleUtf16Be(latin: string): string {
  if (latin.length >= 2 && latin.charCodeAt(0) === 0xfe && latin.charCodeAt(1) === 0xff) {
    let utf = '';
    for (let i = 2; i + 1 < latin.length; i += 2) {
      const code = (latin.charCodeAt(i) << 8) | latin.charCodeAt(i + 1);
      if (code > 0) utf += String.fromCharCode(code);
    }
    return utf;
  }
  if (latin.length >= 6 && latin.charCodeAt(0) === 0x00 && latin.charCodeAt(2) === 0x00) {
    let utf = '';
    for (let i = 0; i + 1 < latin.length; i += 2) {
      const code = (latin.charCodeAt(i) << 8) | latin.charCodeAt(i + 1);
      if (code > 0) utf += String.fromCharCode(code);
    }
    return utf;
  }
  return latin;
}

function decodePdfLiteralString(inner: string): string {
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = inner[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '\n' || next === '\r') {
      if (next === '\r' && inner[i + 1] === '\n') i++;
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (inner[i + 1] >= '0' && inner[i + 1] <= '7') oct += inner[++i];
      if (inner[i + 1] >= '0' && inner[i + 1] <= '7') oct += inner[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return decodePossibleUtf16Be(out);
}

function decodePdfHexToken(hexRaw: string): string {
  const clean = hexRaw.replace(/[^0-9A-Fa-f]/g, '');
  if (clean.length < 2) return '';
  const padded = clean.length % 2 === 1 ? clean + '0' : clean;
  let bytesLatin = '';
  for (let i = 0; i < padded.length; i += 2) {
    bytesLatin += String.fromCharCode(parseInt(padded.slice(i, i + 2), 16));
  }
  return decodePossibleUtf16Be(bytesLatin);
}

/**
 * Extracts text strictly from PDF page text-showing operators (`[...] TJ`, `(...) Tj`, `<...> Tj`, `'`, `"`),
 * stripping `[...] TJ` arrays BEFORE scanning standalone operators so kerning-split PII is never re-emitted!
 */
function extractPageTextOperators(contentLatin: string): string {
  const chunks: string[] = [];
  const tjArrayRe = /\[([\s\S]{1,4000}?)\]\s*TJ\b/g;

  // Step 1: Decode kerning-adjusted `[...] TJ` arrays and strip them from the remaining buffer
  const withoutTjArrays = contentLatin.replace(tjArrayRe, (_full, body: string) => {
    const tokenRe = /\((?:\\[\s\S]|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g;
    let line = '';
    let tk: RegExpExecArray | null;
    while ((tk = tokenRe.exec(body)) !== null) {
      if (tk[0].startsWith('(')) {
        line += decodePdfLiteralString(tk[0].slice(1, -1));
      } else if (tk[1] !== undefined) {
        line += decodePdfHexToken(tk[1]);
      } else if (tk[2] !== undefined) {
        const kern = Number(tk[2]);
        if (kern <= -140) line += ' ';
      }
    }
    if (line.trim()) chunks.push(line.trim());
    return ' ';
  });

  // Step 2: Decode standalone text-showing operators `(...) Tj`, `(...) '`, `(...) "`, and `<...> Tj`
  const singleLitOpRe = /\(((?:\\[\s\S]|[^\\()])*)\)\s*(?:Tj|'|")\b/g;
  let m: RegExpExecArray | null;
  while ((m = singleLitOpRe.exec(withoutTjArrays)) !== null) {
    const dec = decodePdfLiteralString(m[1]).trim();
    if (dec) chunks.push(dec);
  }

  const hexOpRe = /<([0-9A-Fa-f\s]{4,})>\s*(?:Tj|'|")\b/g;
  while ((m = hexOpRe.exec(withoutTjArrays)) !== null) {
    const dec = decodePdfHexToken(m[1]).trim();
    if (dec) chunks.push(dec);
  }

  return chunks.join(' ');
}

function isolateStreamDictionary(rawLatin: string, streamIndex: number): string {
  const searchFloor = Math.max(0, streamIndex - 1024);
  const windowSlice = rawLatin.slice(searchFloor, streamIndex);
  const lastEndObj = windowSlice.lastIndexOf('endobj');
  const afterPrevObj = lastEndObj >= 0 ? windowSlice.slice(lastEndObj + 6) : windowSlice;
  const dictStart = afterPrevObj.lastIndexOf('<<');
  return dictStart >= 0 ? afterPrevObj.slice(dictStart) : afterPrevObj;
}

export interface PdfAirlockInspectionResult {
  scrubbedExtractedText: string;
  redactedSpans: string[];
  redactionCount: number;
  decompressedStreamCount: number;
}

/**
 * Decompresses PDF content streams (`/FlateDecode` / `/ASCIIHexDecode`) locally via `fflate`,
 * scrubs all personal identifiers on-device, and FAILS CLOSED if the PDF is encrypted, uses
 * unsupported filters, or lacks extractable page text operators (e.g. scanned images).
 */
export function inspectAndScrubPdfPayload(pdfBase64NoPrefix: string): PdfAirlockInspectionResult {
  const pdfBytes = base64ToUint8Array(pdfBase64NoPrefix);
  if (pdfBytes.length < 16) {
    throw new PdfAirlockExtractionError('PDF Airlock blocked egress: empty or truncated PDF file.');
  }

  const rawLatin = uint8ToLatin1(pdfBytes);
  if (!rawLatin.slice(0, 1024).includes('%PDF-')) {
    throw new PdfAirlockExtractionError('PDF Airlock blocked egress: invalid PDF header.');
  }
  if (/\/Encrypt\b/.test(rawLatin)) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: encrypted PDFs cannot be audited locally (Fail-Closed).',
    );
  }

  const extractedSegments: string[] = [];
  let decompressedStreamCount = 0;

  const streamMarkerRe = /stream(?:\r\n|\n|\r)/g;
  let match: RegExpExecArray | null;
  while ((match = streamMarkerRe.exec(rawLatin)) !== null) {
    const dataStart = match.index + match[0].length;
    const endIdx = rawLatin.indexOf('endstream', dataStart);
    if (endIdx < 0) break;

    const dict = isolateStreamDictionary(rawLatin, match.index);

    // Skip non-text binary/metadata streams (images, XMP XML metadata, XRef tables, font binaries)
    if (
      /\/Subtype\s*\/(?:Image|XML)\b|\/Type\s*\/(?:Metadata|XRef|ObjStm|FontDescriptor)\b|\/Length1\b|\/DCTDecode\b|\/JPXDecode\b|\/JBIG2Decode\b|\/CCITTFaxDecode\b/.test(
        dict,
      )
    ) {
      streamMarkerRe.lastIndex = endIdx + 9;
      continue;
    }

    // Fail closed immediately if any candidate content stream uses an unsupported compression filter
    if (/\/(?:ASCII85Decode|A85|LZWDecode|LZW|RunLengthDecode|RL|Crypt)\b/.test(dict)) {
      throw new PdfAirlockExtractionError(
        'PDF Airlock blocked egress: PDF stream uses unsupported compression filter (Fail-Closed).',
      );
    }

    let payload = pdfBytes.subarray(dataStart, endIdx);
    const hasAsciiHex = /\/ASCIIHexDecode\b|\/AHx\b/.test(dict);
    const hasFlate = /\/FlateDecode\b|\/Fl\b/.test(dict);

    if (hasAsciiHex) {
      payload = decodeAsciiHexBytes(payload);
    }

    if (hasFlate) {
      const inflated = inflatePdfStream(payload);
      if (!inflated) {
        throw new PdfAirlockExtractionError(
          'PDF Airlock blocked egress: corrupt or undecodable /FlateDecode stream (Fail-Closed).',
        );
      }
      const predMatch = dict.match(/\/Predictor\s+(\d+)/);
      const colMatch = dict.match(/\/Columns\s+(\d+)/);
      const predictor = predMatch ? Number(predMatch[1]) : 1;
      const columns = colMatch ? Number(colMatch[1]) : 0;
      payload = predictor >= 10 && columns > 0 ? undoPngPredictor(inflated, columns) : inflated;
      decompressedStreamCount++;
    }

    const decodedLatin = uint8ToLatin1(payload);
    // Ignore ToUnicode CMap definition streams so CMap boilerplate keywords never count as contract text
    if (!/begincmap\b|beginbfchar\b|beginbfrange\b/.test(decodedLatin)) {
      const pageText = extractPageTextOperators(decodedLatin);
      if (pageText) {
        extractedSegments.push(pageText);
      }
    }

    streamMarkerRe.lastIndex = endIdx + 9;
  }

  const combinedRawText = extractedSegments.join('\n').replace(/\s+/g, ' ').trim();
  const scrubbed = scrubPersonalIdentifiers(combinedRawText);

  const readableAlphaWords =
    scrubbed.sanitizedText
      .replace(/\[[A-Z_]+_REDACTED_ON_DEVICE\]/g, ' ')
      .match(/[A-Za-z]{3,}/g) ?? [];
  if (readableAlphaWords.length < 4) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: scanned image or custom-glyph PDF has no extractable text layer (Fail-Closed).',
    );
  }

  assertZeroPiiEgress(scrubbed.sanitizedText, scrubbed.redactedSpans);

  return {
    scrubbedExtractedText: scrubbed.sanitizedText.slice(0, 28000),
    redactedSpans: scrubbed.redactedSpans,
    redactionCount: scrubbed.redactionCount,
    decompressedStreamCount,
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

  for (const re of [EMAIL_RE, SECRET_KEY_RE, SSN_RE, CN_ID_RE, PHONE_RE, MASKED_CARD_TAIL_RE]) {
    const matches = outboundPayloadText.match(re) ?? [];
    for (const item of matches) {
      leaked.push(item);
    }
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
