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
const SSN_RE = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const CN_ID_RE = /(?<!\d)\d{17}[\dXx](?![0-9A-Za-z])/g;
const MASKED_CARD_TAIL_RE =
  /(?:••••|\*{4}|xxxx)[\s-]*(?:••••|\*{4}|xxxx)?[\s-]*(?:••••|\*{4}|xxxx)?[\s-]*\d{4}\b/gi;
const CANDIDATE_CARD_RE = /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/g;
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

interface PdfDecodeState {
  toUnicodeMap: Map<number, string>;
  hasIdentityH: boolean;
  sawUnmappedTwoByteGlyphs: boolean;
}

function decodeUtf16BeUnits(hexClean: string): string {
  let out = '';
  for (let i = 0; i + 3 < hexClean.length; i += 4) {
    const code = parseInt(hexClean.slice(i, i + 4), 16);
    if (code > 0 && code !== 0xfeff) {
      out += String.fromCodePoint(code);
    }
  }
  return out;
}

function parseToUnicodeCMap(cmapLatin: string, targetMap: Map<number, string>): void {
  const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let block: RegExpExecArray | null;
  while ((block = bfcharRe.exec(cmapLatin)) !== null) {
    const pairRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let m: RegExpExecArray | null;
    while ((m = pairRe.exec(block[1])) !== null) {
      const srcCode = parseInt(m[1], 16);
      const dstStr = m[2].length >= 4 ? decodeUtf16BeUnits(m[2]) : String.fromCharCode(parseInt(m[2], 16));
      if (Number.isFinite(srcCode) && dstStr) {
        targetMap.set(srcCode, dstStr);
      }
    }
  }

  const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((block = bfrangeRe.exec(cmapLatin)) !== null) {
    const rangeLineRe =
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([\s\S]*?)\])/g;
    let m: RegExpExecArray | null;
    while ((m = rangeLineRe.exec(block[1])) !== null) {
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo || hi - lo > 4096) continue;
      if (m[3] !== undefined) {
        const baseTarget = parseInt(m[3], 16);
        for (let code = lo; code <= hi; code++) {
          const cp = baseTarget + (code - lo);
          if (cp > 0) targetMap.set(code, String.fromCodePoint(cp));
        }
      } else if (m[4] !== undefined) {
        const itemRe = /<([0-9A-Fa-f]+)>/g;
        let item: RegExpExecArray | null;
        let offset = 0;
        while ((item = itemRe.exec(m[4])) !== null && lo + offset <= hi) {
          const dst =
            item[1].length >= 4
              ? decodeUtf16BeUnits(item[1])
              : String.fromCharCode(parseInt(item[1], 16));
          if (dst) targetMap.set(lo + offset, dst);
          offset++;
        }
      }
    }
  }
}

function decodePossibleUtf16Be(latin: string): string {
  // Strictly obey PDF 1.7 §7.9.2.2: UTF-16BE strings MUST start with explicit 0xFE 0xFF BOM.
  // Never guess UTF-16BE on BOM-less 0x00XX bytes (which are 2-byte Identity-H CIDs/GIDs).
  if (latin.length >= 4 && latin.charCodeAt(0) === 0xfe && latin.charCodeAt(1) === 0xff) {
    let utf = '';
    for (let i = 2; i + 1 < latin.length; i += 2) {
      const code = (latin.charCodeAt(i) << 8) | latin.charCodeAt(i + 1);
      if (code > 0) utf += String.fromCharCode(code);
    }
    return utf;
  }
  return latin;
}

function mapTwoByteCidBytes(bytes: Uint8Array, state: PdfDecodeState): string {
  if (state.toUnicodeMap.size === 0) {
    state.sawUnmappedTwoByteGlyphs = true;
    return '';
  }
  let mapped = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const cid = (bytes[i] << 8) | bytes[i + 1];
    if (cid === 0) continue;
    const ch = state.toUnicodeMap.get(cid);
    if (ch === undefined) {
      state.sawUnmappedTwoByteGlyphs = true;
      return '';
    }
    mapped += ch;
  }
  return mapped;
}

function decodePdfLiteralString(inner: string, state: PdfDecodeState): string {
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
  if (out.length >= 4 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    return decodePossibleUtf16Be(out);
  }
  if (out.includes('\x00') && out.length % 2 === 0) {
    const rawBytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) {
      rawBytes[i] = out.charCodeAt(i) & 0xff;
    }
    return mapTwoByteCidBytes(rawBytes, state);
  }
  return out;
}

function decodePdfHexToken(hexRaw: string, state: PdfDecodeState): string {
  const clean = hexRaw.replace(/[^0-9A-Fa-f]/g, '');
  if (clean.length < 2) return '';
  const padded = clean.length % 2 === 1 ? clean + '0' : clean;

  // Explicit UTF-16BE BOM (<FEFF...>)
  if (padded.length >= 8 && /^feff/i.test(padded)) {
    return decodeUtf16BeUnits(padded.slice(4));
  }

  const byteCount = padded.length / 2;
  let hasNullByte = false;
  const bytes = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i++) {
    const b = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
    if (b === 0) hasNullByte = true;
    bytes[i] = b;
  }

  // 2-byte CID / Identity-H glyph index stream (<00410042...> or /Identity-H font)
  if ((hasNullByte || state.hasIdentityH) && byteCount % 2 === 0) {
    return mapTwoByteCidBytes(bytes, state);
  }

  let bytesLatin = '';
  for (let i = 0; i < byteCount; i++) {
    bytesLatin += String.fromCharCode(bytes[i]);
  }
  return bytesLatin;
}

/**
 * Upper-bound glyph advance across standard proportional & monospace PDF fonts (Helvetica / Courier),
 * ensuring mid-token `Td`/`Tm` splits (`123-` + `45-6789`, `alex.rivera@ex` + `ample.com`) join seamlessly
 * while multi-space column jumps still receive a word separator.
 */
function estimateMaxTightPdfWidth(text: string, fontSize: number): number {
  let emSum = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (".,:;!|iIl'".includes(ch)) emSum += 0.36;
    else if ('rft()-'.includes(ch)) emSum += 0.44;
    else if ('@mwMW%'.includes(ch)) emSum += 0.86;
    else if (ch >= 'A' && ch <= 'Z') emSum += 0.7;
    else if (ch >= '0' && ch <= '9') emSum += 0.6;
    else if (ch === ' ') emSum += 0.32;
    else emSum += 0.6;
  }
  return emSum * fontSize;
}

/**
 * Extracts text in exact PDF content-stream order across `BT`/`ET`, `Tf`, `Td`/`TD`, `Tm`, `T*`,
 * `[...] TJ`, and `Tj`/`'`/`"`, stitching adjacent same-line `Tj` tokens (such as `(alex.rivera@) Tj 42 0 Td (example.com) Tj`)
 * without inserting artificial spaces that would break PII scrubbing.
 */
function extractPageTextOperators(contentLatin: string, state: PdfDecodeState): string {
  const opRe =
    /\b(BT|ET)\b|\b(T\*)(?![A-Za-z0-9])|\/[^\s/<>[\]()]+?\s+(-?\d+(?:\.\d+)?)\s+Tf\b|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm\b|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+T[dD]\b|\[([\s\S]{1,4000}?)\]\s*TJ\b|(?:\(((?:\\[\s\S]|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>)\s*(Tj|'|")(?![A-Za-z])/g;

  let out = '';
  let tfSize = 10;
  let tmScale = 1;
  let lineX = 0;
  let lineY = 0;
  let curX = 0;
  let curY = 0;
  let lastSegmentTightEndX = 0;
  let hasDrawnOnLine = false;
  let movedHorizontally = false;
  let pendingLineBreak = false;

  const updatePositionOrLineBreak = (nextX: number, nextY: number, effSize: number) => {
    if (hasDrawnOnLine && Math.abs(nextY - curY) > effSize * 0.35) {
      pendingLineBreak = true;
      movedHorizontally = false;
    } else if (hasDrawnOnLine) {
      movedHorizontally = true;
    }
    lineX = nextX;
    lineY = nextY;
    curX = nextX;
    curY = nextY;
  };

  const appendSegment = (seg: string, extraKernAdvancePx = 0) => {
    if (!seg) return;
    const effSize = Math.max(4, tfSize * tmScale);
    if (!out) {
      out = seg;
    } else if (pendingLineBreak || !hasDrawnOnLine) {
      out += `\n${seg}`;
    } else if (!movedHorizontally) {
      out += seg;
    } else {
      const gapBeyondTightBound = curX - lastSegmentTightEndX;
      const prevChar = out[out.length - 1] ?? '';
      const nextChar = seg[0] ?? '';
      const isEmailJoin = prevChar === '@' || nextChar === '@';
      if (
        isEmailJoin ||
        (gapBeyondTightBound >= -effSize * 3 && gapBeyondTightBound <= effSize * 0.24) ||
        /\s$/.test(out) ||
        /^\s/.test(seg)
      ) {
        out += seg;
      } else {
        out += ` ${seg}`;
      }
    }
    const tightWidth = estimateMaxTightPdfWidth(seg, effSize) + extraKernAdvancePx;
    curX += tightWidth;
    lastSegmentTightEndX = curX;
    hasDrawnOnLine = true;
    movedHorizontally = false;
    pendingLineBreak = false;
  };

  let m: RegExpExecArray | null;
  while ((m = opRe.exec(contentLatin)) !== null) {
    if (m[1] === 'BT' || m[1] === 'ET') {
      tmScale = 1;
      lineX = 0;
      lineY = 0;
      curX = 0;
      curY = 0;
      if (hasDrawnOnLine) pendingLineBreak = true;
      hasDrawnOnLine = false;
      movedHorizontally = false;
      continue;
    }
    if (m[2] === 'T*') {
      pendingLineBreak = true;
      movedHorizontally = false;
      continue;
    }
    if (m[3] !== undefined) {
      const parsed = Math.abs(Number(m[3]));
      if (parsed > 0) tfSize = parsed;
      continue;
    }
    if (m[4] !== undefined) {
      const a = Number(m[4]);
      const b = Number(m[5]);
      const e = Number(m[8]);
      const f = Number(m[9]);
      const scale = Math.hypot(a, b);
      if (scale > 0) tmScale = scale;
      updatePositionOrLineBreak(e, f, Math.max(4, tfSize * tmScale));
      continue;
    }
    if (m[10] !== undefined) {
      const tx = Number(m[10]) * tmScale;
      const ty = Number(m[11]) * tmScale;
      updatePositionOrLineBreak(lineX + tx, lineY + ty, Math.max(4, tfSize * tmScale));
      continue;
    }
    if (m[12] !== undefined) {
      const body = m[12];
      const effSize = Math.max(4, tfSize * tmScale);
      const tokenRe = /\((?:\\[\s\S]|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g;
      let line = '';
      let kernAdvancePx = 0;
      let tk: RegExpExecArray | null;
      while ((tk = tokenRe.exec(body)) !== null) {
        if (tk[0].startsWith('(')) {
          line += decodePdfLiteralString(tk[0].slice(1, -1), state);
        } else if (tk[1] !== undefined) {
          line += decodePdfHexToken(tk[1], state);
        } else if (tk[2] !== undefined) {
          const kern = Number(tk[2]);
          kernAdvancePx += (-kern / 1000) * effSize;
          if (kern <= -140) {
            line += ' ';
            kernAdvancePx -= 0.32 * effSize;
          }
        }
      }
      if (line) {
        appendSegment(line, kernAdvancePx);
      }
      continue;
    }
    if (m[15] !== undefined) {
      const op = m[15];
      if (op === "'" || op === '"') {
        pendingLineBreak = true;
        movedHorizontally = false;
      }
      const seg =
        m[13] !== undefined
          ? decodePdfLiteralString(m[13], state)
          : m[14] !== undefined
            ? decodePdfHexToken(m[14], state)
            : '';
      if (seg) {
        appendSegment(seg);
      }
    }
  }

  return out.trim();
}

/**
 * Isolates the complete outer `<< ... >>` stream dictionary right before `stream`,
 * balancing nested `<< ... >>` sub-dictionaries while ignoring PDF `%` comments,
 * `(...)` literal strings, and `<...>` hex strings per ISO 32000-1 §7.2.
 */
function isolateStreamDictionary(rawLatin: string, streamIndex: number): string {
  const prevEndObj = rawLatin.lastIndexOf('endobj', streamIndex);
  const afterPrevObj =
    prevEndObj >= 0 ? rawLatin.slice(prevEndObj + 6, streamIndex) : rawLatin.slice(0, streamIndex);

  let depth = 0;
  let inParen = 0;
  let inHexStr = false;
  let currentOuterStart = -1;
  let lastCompleteDict = '';

  for (let i = 0; i < afterPrevObj.length; i++) {
    const ch = afterPrevObj[i];
    if (inParen > 0) {
      if (ch === '\\') {
        i++;
      } else if (ch === '(') {
        inParen++;
      } else if (ch === ')') {
        inParen--;
      }
      continue;
    }
    if (inHexStr) {
      if (ch === '>') inHexStr = false;
      continue;
    }
    if (ch === '%') {
      while (i + 1 < afterPrevObj.length && afterPrevObj[i + 1] !== '\n' && afterPrevObj[i + 1] !== '\r') {
        i++;
      }
      continue;
    }
    if (ch === '(') {
      inParen = 1;
      continue;
    }
    if (ch === '<') {
      if (afterPrevObj[i + 1] === '<') {
        if (depth === 0) currentOuterStart = i;
        depth++;
        i++;
      } else {
        inHexStr = true;
      }
      continue;
    }
    if (ch === '>' && afterPrevObj[i + 1] === '>' && depth > 0) {
      depth--;
      i++;
      if (depth === 0 && currentOuterStart >= 0) {
        lastCompleteDict = afterPrevObj.slice(currentOuterStart, i + 1);
        currentOuterStart = -1;
      }
    }
  }

  if (lastCompleteDict) return lastCompleteDict;
  if (currentOuterStart >= 0) return afterPrevObj.slice(currentOuterStart);
  const firstOpen = afterPrevObj.indexOf('<<');
  return firstOpen >= 0 ? afterPrevObj.slice(firstOpen) : afterPrevObj;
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

  const decodeState: PdfDecodeState = {
    toUnicodeMap: new Map<number, string>(),
    hasIdentityH: /\/Identity-H\b/.test(rawLatin),
    sawUnmappedTwoByteGlyphs: false,
  };
  const candidateContentStreams: string[] = [];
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
      /\/Subtype\s*\/(?:Image|XML)\b|\/Type\s*\/(?:Metadata|XRef|FontDescriptor)\b|\/Length1\b|\/DCTDecode\b|\/JPXDecode\b|\/JBIG2Decode\b|\/CCITTFaxDecode\b/.test(
        dict,
      )
    ) {
      streamMarkerRe.lastIndex = endIdx + 9;
      continue;
    }

    const isObjStm = /\/Type\s*\/ObjStm\b/.test(dict);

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
    if (isObjStm) {
      if (/\/Encrypt\b/.test(decodedLatin)) {
        throw new PdfAirlockExtractionError(
          'PDF Airlock blocked egress: encrypted PDF object stream cannot be audited locally (Fail-Closed).',
        );
      }
      if (/\/Identity-H\b/.test(decodedLatin)) {
        decodeState.hasIdentityH = true;
      }
    } else if (/begincmap\b|beginbfchar\b|beginbfrange\b/.test(decodedLatin)) {
      parseToUnicodeCMap(decodedLatin, decodeState.toUnicodeMap);
    } else {
      candidateContentStreams.push(decodedLatin);
    }

    streamMarkerRe.lastIndex = endIdx + 9;
  }

  if (decodeState.hasIdentityH && decodeState.toUnicodeMap.size === 0) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: /Identity-H CID font lacks ToUnicode CMap (Fail-Closed).',
    );
  }

  const extractedSegments: string[] = [];
  for (const contentStream of candidateContentStreams) {
    const pageText = extractPageTextOperators(contentStream, decodeState);
    if (pageText) {
      extractedSegments.push(pageText);
    }
  }

  if (decodeState.sawUnmappedTwoByteGlyphs) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: unmapped 2-byte glyph index stream cannot be decoded safely (Fail-Closed).',
    );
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
