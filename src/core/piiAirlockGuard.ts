/**
 * Fail-Closed Client-Side PII Airlock & Zero-Binary-Egress Firewall (SPEC-CLEARSIGHT-V2 §2.1 & Seam S3).
 *
 * Security Guarantees:
 * 1. Raw PDF binaries, raw `.pdf` URLs, and raw HTML bytes NEVER leave the browser (`inlineData` binary egress is 100% forbidden).
 * 2. Uploaded and linked PDFs are decompressed locally via `fflate` (`/FlateDecode`, `/ASCII85Decode`, `/ASCIIHexDecode`,
 *    PNG row predictors), isolating `ToUnicode` CMaps strictly per `/Font` resource (both 2-byte `/Identity-H` CIDs and
 *    1-byte TrueType subsets) and parsing ISO 32000-1 §7.3.4.2 balanced parentheses + `Td`/`Tm` same-line stitching.
 * 3. Encrypted (`/Encrypt`), unsupported-filter (`/LZWDecode`, `/RunLengthDecode`, `/Crypt`), unmapped custom-glyph PDFs,
 *    unreachable `.pdf` external URLs, or scanned image PDFs FAIL CLOSED (`PdfAirlockExtractionError`).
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

const EMAIL_ATOM_SRC = '[A-Za-z0-9%]{1,24}(?:\\r?\\n[ \\t]{0,6}[A-Za-z0-9%]{1,24}){0,3}';
const EMAIL_GUARD_ATOM = '[A-Za-z0-9%]{1,48}';
const EMAIL_GUARD_SEP =
  '(?:[.+_-]+[ \\t]{0,3}|[ \\t]{1,3}[.+_-]+[ \\t]{0,3}|\\r?\\n[ \\t]{0,6}[.+_-]?[ \\t]{0,3})';
const EMAIL_DOM_WRAP_GUARD = `(?!${EMAIL_GUARD_ATOM}(?:${EMAIL_GUARD_SEP}${EMAIL_GUARD_ATOM}){0,4}\\s{0,6}@)`;
const EMAIL_DOM_LABEL_SRC = `[A-Za-z0-9-]{1,32}(?:\\r?\\n[ \\t]{0,6}${EMAIL_DOM_WRAP_GUARD}[A-Za-z0-9-]{1,32}){0,3}`;
const EMAIL_LOCAL_SEP_SRC =
  '(?:\\r?\\n[ \\t]{0,6}\\.[ \\t]{0,3}|\\.[ \\t]{0,3}\\r?\\n[ \\t]{0,6}|[.+_-]+|[ \\t]{1,3}\\.[ \\t]{0,3}|[ \\t]{1,3}[+_-]+[ \\t]{0,3}|[+_-]+[ \\t]{1,3})';
const EMAIL_DOM_DOT_SRC =
  '(?:\\.|[ \\t]{1,4}\\.[ \\t]{0,4}|[ \\t]{0,4}\\.[ \\t]{0,4}\\r?\\n[ \\t]{0,6}|\\r?\\n[ \\t]{0,6}\\.[ \\t]{0,4})';
const EMAIL_TLD_SRC = `(?:[A-Za-z]{2,24}(?:\\r?\\n[ \\t]{0,6}${EMAIL_DOM_WRAP_GUARD}[A-Za-z]{1,16}){0,2}|[A-Za-z]\\r?\\n[ \\t]{0,6}[A-Za-z]{1,16}(?:\\r?\\n[ \\t]{0,6}${EMAIL_DOM_WRAP_GUARD}[A-Za-z]{1,12})?)`;
const EMAIL_RE = new RegExp(
  `(?<![$€£¥§A-Za-z0-9])${EMAIL_ATOM_SRC}(?:${EMAIL_LOCAL_SEP_SRC}${EMAIL_ATOM_SRC}){0,6}\\s{0,6}@\\s{0,6}[A-Za-z0-9]{1,32}(?:\\r?\\n[ \\t]{0,6}${EMAIL_DOM_WRAP_GUARD}[A-Za-z0-9]{1,32}){0,3}(?:\\s{0,3}-\\s{0,3}[A-Za-z0-9]{1,63}){0,4}(?:${EMAIL_DOM_DOT_SRC}${EMAIL_DOM_LABEL_SRC}){0,8}${EMAIL_DOM_DOT_SRC}${EMAIL_TLD_SRC}\\b(?!@)`,
  'g',
);
const D2_WRAP_SRC = '(?:\\d{2}|\\d[ \\t]{0,1}\\r?\\n[ \\t]{0,6}\\d)';
const D3_WRAP_SRC =
  '(?:\\d{3}|\\d[ \\t]{0,1}\\r?\\n[ \\t]{0,6}\\d{2}|\\d{2}[ \\t]{0,1}\\r?\\n[ \\t]{0,6}\\d)';
const D4_WRAP_SRC =
  '(?:\\d{4}|\\d[ \\t]{0,1}\\r?\\n[ \\t]{0,6}\\d{3}|\\d{2}[ \\t]{0,1}\\r?\\n[ \\t]{0,6}\\d{2}|\\d{3}[ \\t]{0,1}\\r?\\n[ \\t]{0,6}\\d)';
const SSN_RE = new RegExp(
  `(?<![$€£¥§\\d.])${D3_WRAP_SRC}\\s{0,4}[-\\u2010-\\u2014]\\s{0,4}${D2_WRAP_SRC}\\s{0,4}[-\\u2010-\\u2014]\\s{0,4}${D4_WRAP_SRC}(?!\\d)`,
  'g',
);
const GB_CN_ID_STRICT_RE =
  /^[1-8]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]$/;
const NUMERIC_CREDENTIAL_CLUSTER_RE =
  /(?<![$€£¥§\d.])\d(?:(?:[ \t-]{0,6}|[ \t-]{0,2}\r?\n[ \t]{0,16})\d){12,31}(?:(?:[ \t-]{0,2}|[ \t-]{0,2}\r?\n[ \t]{0,16})[Xx](?![0-9A-Za-z]))?(?!\d)/g;
const MASKED_CARD_TAIL_RE = new RegExp(
  `(?:••••|\\*{4}|xxxx)[\\s-]{0,6}(?:••••|\\*{4}|xxxx)?[\\s-]{0,6}(?:••••|\\*{4}|xxxx)?[\\s-]{0,6}${D4_WRAP_SRC}\\b(?!\\d)`,
  'gi',
);
const PHONE_SEP_SRC =
  '(?:[ \\t\\u00A0]{0,4}(?:\\r?\\n[ \\t\\u00A0]{0,6})?[-.\\u2010-\\u2014][ \\t\\u00A0]{0,4}(?:\\r?\\n[ \\t\\u00A0]{0,6})?|[ \\t\\u00A0]{0,4}\\r?\\n[ \\t\\u00A0]{0,6}|[ \\t\\u00A0]{1,6})';
const PHONE_RE = new RegExp(
  `(?<![$€£¥§\\d])(?:\\+\\d{1,3}${PHONE_SEP_SRC}?)?(?:\\(${D3_WRAP_SRC}\\)|${D3_WRAP_SRC})${PHONE_SEP_SRC}${D3_WRAP_SRC}${PHONE_SEP_SRC}${D4_WRAP_SRC}\\b(?!\\d)`,
  'g',
);
const SECRET_CONT_GUARD =
  '(?=[A-Za-z0-9_-]*(?:\\d|[a-z][A-Z]|[A-Z][a-z][A-Z]|[_-])|[A-Za-z0-9_-]{10,64})';
const SECRET_KEY_RE = new RegExp(
  `\\b(?:sk-(?:[A-Za-z0-9]|\\s{0,2}[_-]\\s{0,2}[A-Za-z0-9]){2,96}(?:(?:[ \\t]{1,3}|\\r?\\n[ \\t]{0,8})${SECRET_CONT_GUARD}[A-Za-z0-9_-]{4,64}){0,4}|AKIA(?:[ \\t]{0,2}|\\r?\\n[ \\t]{0,8})?[0-9A-Z]{4,16}(?:(?:[ \\t]{1,3}|\\r?\\n[ \\t]{0,8})[0-9A-Z]{4,16}){0,3}|AIza(?:[ \\t]{0,2}|\\r?\\n[ \\t]{0,8})?[0-9A-Za-z_-]{6,35}(?:(?:[ \\t]{1,3}|\\r?\\n[ \\t]{0,8})${SECRET_CONT_GUARD}[0-9A-Za-z_-]{4,35}){0,3}|ghp_(?:[ \\t]{0,2}|\\r?\\n[ \\t]{0,8})?[A-Za-z0-9]{6,64}(?:(?:[ \\t]{1,3}|\\r?\\n[ \\t]{0,8})${SECRET_CONT_GUARD}[A-Za-z0-9]{4,64}){0,3})\\b`,
  'g',
);

const ENGLISH_PROSE_CONTINUATION_WORDS = new Set([
  'subscription',
  'cancellation',
  'termination',
  'modification',
  'confidential',
  'organization',
  'registration',
  'jurisdiction',
  'arbitration',
  'indemnification',
  'representative',
  'automatically',
  'international',
  'responsibility',
  'documentation',
  'communication',
  'administration',
  'authorization',
  'nonrefundable',
  'installments',
  'installment',
  'applicable',
  'provisions',
  'agreement',
]);

const EMAIL_LEAD_STOPLIST = new Set([
  'email',
  'e-mail',
  'mailto',
  'contact',
  'reach',
  'write',
  'send',
  'notify',
  'to',
  'at',
  'from',
  'by',
  'via',
  'for',
  'and',
  'or',
  'of',
  'in',
  'on',
  'is',
  'as',
  'cc',
  'bcc',
  'user',
  'account',
  'address',
  'notice',
  'notices',
  'support',
  'billing',
  'legal',
  'subscriber',
  'customer',
  'client',
  'member',
  'dear',
  'hello',
  'attn',
  'attention',
  'name',
  'signed',
  'author',
  'owner',
  'admin',
  'agent',
]);

function trimSecretMatchProseTail(raw: string): string {
  const parts = raw.split(/([ \t]+|\r?\n[ \t]*)/);
  if (parts.length <= 1) return raw;
  let end = parts.length;
  while (end >= 3) {
    const lastSeg = parts[end - 1];
    if (
      /^[A-Za-z]+$/.test(lastSeg) &&
      (ENGLISH_PROSE_CONTINUATION_WORDS.has(lastSeg.toLowerCase()) || /^[A-Z][a-z]+$/.test(lastSeg))
    ) {
      end -= 2;
    } else {
      break;
    }
  }
  return parts.slice(0, end).join('');
}

function isValidSecretKeyMatch(raw: string): boolean {
  const compact = raw.replace(/\s+/g, '');
  if (compact.startsWith('AKIA')) return compact.length === 20;
  if (compact.startsWith('AIza')) return compact.length === 39;
  if (compact.startsWith('ghp_')) return compact.length >= 24;
  if (compact.startsWith('sk-')) return compact.length >= 19;
  return false;
}

interface NumericSpanHit {
  start: number;
  end: number;
  kind: 'cn_id' | 'card';
  raw: string;
}

function scanNumericClusterForCredentials(cluster: string): NumericSpanHit[] {
  const chunks: Array<{ start: number; end: number; raw: string }> = [];
  const chunkRe = /[0-9Xx]+/g;
  let m: RegExpExecArray | null;
  while ((m = chunkRe.exec(cluster)) !== null) {
    chunks.push({ start: m.index, end: m.index + m[0].length, raw: m[0] });
  }

  const bestAtStart = new Array<{ endIdx: number; len: number; kind: 'cn_id' | 'card' } | null>(
    chunks.length,
  ).fill(null);

  for (let i = 0; i < chunks.length; i++) {
    let matchedEndIdx = -1;
    let matchedLen = 0;
    let matchedKind: 'cn_id' | 'card' = 'card';
    let concat = '';
    for (let j = i; j < chunks.length; j++) {
      concat += chunks[j].raw;
      if (concat.length > 19) break;
      if (concat.length === 18 && GB_CN_ID_STRICT_RE.test(concat)) {
        matchedEndIdx = j;
        matchedLen = 18;
        matchedKind = 'cn_id';
        break;
      }
      if (concat.length >= 13 && /^\d+$/.test(concat) && passesLuhnCheck(concat)) {
        matchedEndIdx = j;
        matchedLen = concat.length;
        matchedKind = 'card';
      }
    }
    if (matchedEndIdx >= i) {
      bestAtStart[i] = { endIdx: matchedEndIdx, len: matchedLen, kind: matchedKind };
    }
  }

  const countNewlinesBetween = (fromChar: number, toChar: number): number => {
    let n = 0;
    for (let p = fromChar; p < toChar; p++) {
      if (cluster.charCodeAt(p) === 10) n++;
    }
    return n;
  };

  const hits: NumericSpanHit[] = [];
  let i = 0;
  while (i < chunks.length) {
    const curr = bestAtStart[i];
    if (!curr) {
      i++;
      continue;
    }
    const currNewlines = countNewlinesBetween(chunks[i].start, chunks[curr.endIdx].end);
    let supersededByBetter = false;
    for (let k = i + 1; k <= curr.endIdx; k++) {
      const alt = bestAtStart[k];
      if (!alt || alt.endIdx <= curr.endIdx || (alt.kind !== 'cn_id' && alt.len < curr.len)) {
        continue;
      }
      const altNewlines = countNewlinesBetween(chunks[k].start, chunks[alt.endIdx].end);
      if (chunks[i].raw.length <= 3 || altNewlines < currNewlines) {
        supersededByBetter = true;
        break;
      }
    }
    if (supersededByBetter) {
      i++;
      continue;
    }
    const start = chunks[i].start;
    const end = chunks[curr.endIdx].end;
    hits.push({ start, end, kind: curr.kind, raw: cluster.slice(start, end) });
    i = curr.endIdx + 1;
  }
  return hits;
}

const KNOWN_WRAPPED_TLDS = new Set([
  'com', 'org', 'net', 'edu', 'gov', 'mil', 'int', 'io', 'co', 'ai', 'app', 'dev',
  'uk', 'us', 'ca', 'de', 'fr', 'jp', 'cn', 'au', 'eu', 'ch', 'nl', 'se', 'no',
  'fi', 'dk', 'es', 'it', 'br', 'in', 'kr', 'sg', 'hk', 'tw', 'nz', 'ie', 'il',
  'za', 'mx', 'ar', 'cl', 'pl', 'cz', 'at', 'be', 'pt', 'gr', 'ru', 'ua', 'tr',
  'info', 'biz', 'name', 'pro', 'xyz', 'tech', 'online', 'site', 'store', 'cloud',
  'digital', 'studio', 'agency', 'email', 'legal', 'law', 'lawyer', 'attorney',
  'finance', 'capital', 'ventures', 'partners', 'solutions', 'services', 'consulting',
  'health', 'clinic', 'dental', 'media', 'network', 'systems', 'company', 'support',
  'center', 'group', 'team', 'work', 'world', 'global', 'today', 'live', 'life',
  'news', 'press', 'blog', 'shop', 'market', 'club', 'design', 'space', 'academy',
  'university', 'college', 'school', 'institute', 'foundation', 'software', 'security',
]);

const TLD_PROSE_NEXT_LINE_STOPWORDS = new Set([
  'to', 'in', 'on', 'at', 'by', 'or', 'as', 'is', 'it', 'of', 'up', 'so', 'no',
  'do', 'go', 'we', 'be', 'he', 'me', 'my', 'us', 'an', 'if', 'for', 'and', 'the',
  'are', 'not', 'all', 'can', 'new', 'now', 'out', 'see', 'get', 'use', 'may',
  'day', 'per', 'fee', 'end', 'active', 'clause', 'section', 'terms', 'notice',
]);

const EMAIL_HEADER_LABEL_ONLY_STOPLIST = new Set([
  'email',
  'e-mail',
  'mailto',
  'contact',
  'reach',
  'write',
  'notify',
  'attn',
  'attention',
  'dear',
  'hello',
  'signed',
]);

function trimEmailMatchProseTail(rawMatch: string): string | null {
  const atIdx = rawMatch.indexOf('@');
  if (atIdx < 0) return null;
  const lastDotIdx = rawMatch.lastIndexOf('.');
  if (lastDotIdx < atIdx) return null;
  const rawAfterDot = rawMatch.slice(lastDotIdx + 1);
  const dotGap = rawAfterDot.match(/^(?:[ \t]{0,4}(?:\r?\n[ \t]{0,6})?)/)?.[0] ?? '';
  const prefixBeforeLastDot = rawMatch.slice(0, lastDotIdx).replace(/[ \t\r\n]+$/, '');
  const prefixThroughDot = rawMatch.slice(0, lastDotIdx + 1 + dotGap.length);
  const tldBody = rawAfterDot.slice(dotGap.length);
  const parts = tldBody.split(/(\r?\n[ \t]*)/);

  // Guard sentence-ending period followed by a newline prose heading (e.g. `alex@studio.org.\nSection 14.3`)
  if (
    dotGap.includes('\n') &&
    prefixBeforeLastDot.indexOf('.', atIdx) > atIdx &&
    (/^[A-Z][a-z]+$/.test(parts[0]) || TLD_PROSE_NEXT_LINE_STOPWORDS.has(parts[0].toLowerCase())) &&
    !KNOWN_WRAPPED_TLDS.has(parts[0].toLowerCase())
  ) {
    return trimEmailMatchProseTail(prefixBeforeLastDot);
  }

  if (parts.length === 1) {
    return /^[A-Za-z]{2,24}$/.test(parts[0]) ? prefixThroughDot + parts[0] : null;
  }

  for (let k = parts.length - 1; k >= 2; k -= 2) {
    let joined = '';
    for (let idx = 0; idx <= k; idx += 2) {
      joined += parts[idx];
    }
    if (!/^[A-Za-z]{2,24}$/.test(joined)) continue;
    const lowerJoined = joined.toLowerCase();
    const secondLower = parts[2].toLowerCase();
    const isSingleCharLeadTldWrap =
      k === 2 && parts[0].length === 1 && (joined.length <= 6 || KNOWN_WRAPPED_TLDS.has(lowerJoined));
    const isSingleCharTailTldWrap =
      k === 2 &&
      parts[0].length >= 2 &&
      parts[2].length === 1 &&
      parts[2] !== 'I' &&
      secondLower !== 'a' &&
      joined.length <= 10;
    const isKnownMultiCharTldWrap =
      !TLD_PROSE_NEXT_LINE_STOPWORDS.has(secondLower) && KNOWN_WRAPPED_TLDS.has(lowerJoined);
    if (isSingleCharLeadTldWrap || isSingleCharTailTldWrap || isKnownMultiCharTldWrap) {
      return prefixThroughDot + parts.slice(0, k + 1).join('');
    }
  }

  return /^[A-Za-z]{2,24}$/.test(parts[0]) ? prefixThroughDot + parts[0] : null;
}

function splitEmailLeadProsePrefix(validEmail: string): { leadPrefix: string; coreEmail: string } {
  const atIdx = validEmail.indexOf('@');
  if (atIdx < 0) return { leadPrefix: '', coreEmail: validEmail };
  const localPart = validEmail.slice(0, atIdx);
  if (!localPart.includes('\n')) return { leadPrefix: '', coreEmail: validEmail };

  const lineParts = localPart.split(/(\r?\n[ \t]*)/);
  let cutAfterPartIdx = -1;
  let p = 0;
  while (p <= lineParts.length - 3) {
    const rawSeg = lineParts[p].trim();
    const lowerSeg = rawSeg.toLowerCase();
    const nextLower = p + 2 <= lineParts.length - 3 ? lineParts[p + 2].trim().toLowerCase() : '';
    const isFieldHeader = EMAIL_HEADER_LABEL_ONLY_STOPLIST.has(lowerSeg);
    const isNumericBeforeHeader =
      /^\d[\dXx-]*$/.test(rawSeg) && EMAIL_HEADER_LABEL_ONLY_STOPLIST.has(nextLower);
    if (isFieldHeader || isNumericBeforeHeader) {
      cutAfterPartIdx = p + 1;
      p += 2;
      continue;
    }
    break;
  }

  if (cutAfterPartIdx >= 1) {
    const leadPrefix = lineParts.slice(0, cutAfterPartIdx + 1).join('');
    const candidateCore = validEmail.slice(leadPrefix.length);
    const coreAtIdx = candidateCore.indexOf('@');
    const remainingLocal = coreAtIdx >= 0 ? candidateCore.slice(0, coreAtIdx).trim() : '';
    if (/^[A-Za-z0-9]/.test(remainingLocal)) {
      return { leadPrefix, coreEmail: candidateCore };
    }
  }
  return { leadPrefix: '', coreEmail: validEmail };
}

function isValidPhoneMatch(rawMatch: string): boolean {
  return /[()+.\-\u2010-\u2014 \t\r\n\u00A0]/.test(rawMatch);
}

const INVISIBLE_OBFUSCATION_RE = /[\x00\u00AD\u200B-\u200D\u2060\uFEFF]/g;
const HTML_INLINE_SENTINEL = '\uE000';

interface PiiRedactionInterval {
  start: number;
  end: number;
  placeholder: string;
  redactedSpan: string;
}

function collectNonOverlappingPiiIntervals(cleanText: string): PiiRedactionInterval[] {
  const intervals: PiiRedactionInterval[] = [];
  let masked = cleanText;

  const maskRange = (start: number, end: number) => {
    if (end <= start) return;
    masked = masked.slice(0, start) + '\uFFFD'.repeat(end - start) + masked.slice(end);
  };

  SECRET_KEY_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SECRET_KEY_RE.exec(masked)) !== null) {
    const trimmedKey = trimSecretMatchProseTail(m[0]);
    if (!isValidSecretKeyMatch(trimmedKey)) continue;
    const start = m.index;
    const end = start + trimmedKey.length;
    intervals.push({
      start,
      end,
      placeholder: '[SECRET_REDACTED_ON_DEVICE]',
      redactedSpan: cleanText.slice(start, end).trim(),
    });
    maskRange(start, end);
  }

  EMAIL_RE.lastIndex = 0;
  while ((m = EMAIL_RE.exec(masked)) !== null) {
    const validEmail = trimEmailMatchProseTail(m[0]);
    if (!validEmail) continue;
    const { leadPrefix, coreEmail } = splitEmailLeadProsePrefix(validEmail);
    const start = m.index + leadPrefix.length;
    const end = start + coreEmail.length;
    if (end <= start) continue;
    intervals.push({
      start,
      end,
      placeholder: '[EMAIL_REDACTED_ON_DEVICE]',
      redactedSpan: cleanText.slice(start, end).trim(),
    });
    maskRange(start, end);
    EMAIL_RE.lastIndex = end;
  }

  const scanSimpleRegex = (
    re: RegExp,
    placeholder: string,
    validator?: (raw: string) => boolean,
  ) => {
    re.lastIndex = 0;
    let hit: RegExpExecArray | null;
    while ((hit = re.exec(masked)) !== null) {
      if (validator && !validator(hit[0])) continue;
      const start = hit.index;
      const end = start + hit[0].length;
      intervals.push({
        start,
        end,
        placeholder,
        redactedSpan: cleanText.slice(start, end).trim(),
      });
      maskRange(start, end);
    }
  };

  scanSimpleRegex(SSN_RE, '[ID_REDACTED_ON_DEVICE]');
  scanSimpleRegex(MASKED_CARD_TAIL_RE, '[CARD_REDACTED_ON_DEVICE]');

  NUMERIC_CREDENTIAL_CLUSTER_RE.lastIndex = 0;
  while ((m = NUMERIC_CREDENTIAL_CLUSTER_RE.exec(masked)) !== null) {
    const clusterHits = scanNumericClusterForCredentials(m[0]);
    for (const ch of clusterHits) {
      const start = m.index + ch.start;
      const end = m.index + ch.end;
      intervals.push({
        start,
        end,
        placeholder: ch.kind === 'cn_id' ? '[ID_REDACTED_ON_DEVICE]' : '[CARD_REDACTED_ON_DEVICE]',
        redactedSpan: cleanText.slice(start, end).trim(),
      });
      maskRange(start, end);
    }
  }

  scanSimpleRegex(PHONE_RE, '[PHONE_REDACTED_ON_DEVICE]', isValidPhoneMatch);

  intervals.sort((a, b) => a.start - b.start || b.end - a.end);
  return intervals;
}

function scrubSinglePassIntervals(cleanText: string): ScrubbedTextResult {
  const intervals = collectNonOverlappingPiiIntervals(cleanText);
  if (intervals.length === 0) {
    return { sanitizedText: cleanText, redactedSpans: [], redactionCount: 0 };
  }
  const redactedSpans: string[] = [];
  const out: string[] = [];
  let cursor = 0;
  for (const iv of intervals) {
    if (iv.start < cursor) continue;
    if (iv.start > cursor) out.push(cleanText.slice(cursor, iv.start));
    out.push(iv.placeholder);
    redactedSpans.push(iv.redactedSpan);
    cursor = iv.end;
  }
  if (cursor < cleanText.length) out.push(cleanText.slice(cursor));
  return {
    sanitizedText: out.join(''),
    redactedSpans,
    redactionCount: redactedSpans.length,
  };
}

export function scrubPersonalIdentifiers(rawText: string): ScrubbedTextResult {
  const cleanText = rawText.replace(INVISIBLE_OBFUSCATION_RE, '');
  const pass1 = scrubSinglePassIntervals(cleanText);
  if (!/%[0-9A-Fa-f]{2}/.test(pass1.sanitizedText)) {
    return pass1;
  }

  const fullDecoded = percentDecodeMultiPass(pass1.sanitizedText).replace(INVISIBLE_OBFUSCATION_RE, '');
  const pass2 = scrubSinglePassIntervals(fullDecoded);
  if (pass2.redactionCount === 0) {
    return pass1;
  }
  const allSpans = [...pass1.redactedSpans, ...pass2.redactedSpans];
  return {
    sanitizedText: pass2.sanitizedText,
    redactedSpans: allSpans,
    redactionCount: allSpans.length,
  };
}

/**
 * Safely decodes up to 3 layers of percent-encoding (`%40` -> `@`, `%2540` -> `@`),
 * falling back to byte-wise printable ASCII decoding if invalid UTF-8 sequences are mixed in.
 */
function percentDecodeMultiPass(input: string): string {
  let current = input;
  for (let pass = 0; pass < 3; pass++) {
    if (!/%[0-9A-Fa-f]{2}/.test(current)) break;
    const next = current.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq.replace(/%([0-9A-Fa-f]{2})/g, (pair, hex: string) => {
          const code = parseInt(hex, 16);
          return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : pair;
        });
      }
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

export function isPdfExternalUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  const decoded = percentDecodeMultiPass(trimmed);
  const pdfPattern =
    /\.pdf(?:$|[\/;?#&])|[?&](?:format|type|ext|mime|output)=(?:application\/)?pdf(?:$|[&#])/i;
  return pdfPattern.test(trimmed) || pdfPattern.test(decoded);
}

function scrubUrlComponentTwoPass(rawDecoded: string): ScrubbedTextResult {
  // Pass 1: Scrub with `+` preserved so Gmail/RFC plus-addressed emails (`alex+vip@studio.org`) are redacted whole
  const pass1 = scrubPersonalIdentifiers(rawDecoded);
  const redactedSpans = [...pass1.redactedSpans];
  let sanitized = pass1.sanitizedText;

  // Pass 2: Normalize `+` spaces (`(415)+890-2311`, `+1+415+890+2311`, `4532+0151+1283+0366`) and scrub remaining PII
  if (sanitized.includes('+')) {
    const plusNormalized = sanitized.replace(/(?<=\S)\+(?=\S)/g, ' ');
    const pass2 = scrubPersonalIdentifiers(plusNormalized);
    if (pass2.redactionCount > 0) {
      sanitized = pass2.sanitizedText;
      redactedSpans.push(...pass2.redactedSpans);
    }
  }

  return {
    sanitizedText: sanitized,
    redactedSpans,
    redactionCount: redactedSpans.length,
  };
}

export function sanitizeExternalUrlForAirlock(
  rawUrl: string,
): ScrubbedTextResult & { isPdfUrl: boolean } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PdfAirlockExtractionError('Airlock blocked egress: invalid external URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PdfAirlockExtractionError('Airlock blocked egress: unsupported URL protocol.');
  }

  const isPdfUrl = isPdfExternalUrl(trimmed);
  const redactedSpans: string[] = [];

  if (parsed.username || parsed.password) {
    if (parsed.username) redactedSpans.push(percentDecodeMultiPass(parsed.username));
    if (parsed.password) redactedSpans.push(percentDecodeMultiPass(parsed.password));
    parsed.username = '';
    parsed.password = '';
  }

  const decodedPath = percentDecodeMultiPass(parsed.pathname);
  const pathScrub = scrubUrlComponentTwoPass(decodedPath);
  redactedSpans.push(...pathScrub.redactedSpans);
  parsed.pathname = pathScrub.sanitizedText
    .split('/')
    .map((seg) =>
      encodeURIComponent(seg).replace(/%5B/gi, '[').replace(/%5D/gi, ']'),
    )
    .join('/');

  if (parsed.search && parsed.search.length > 1) {
    const rawPairs = parsed.search.slice(1).split('&').filter(Boolean);
    parsed.search = '';
    const rebuiltPairs: string[] = [];
    for (const pair of rawPairs) {
      const eqIdx = pair.indexOf('=');
      const rawK = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
      const rawV = eqIdx >= 0 ? pair.slice(eqIdx + 1) : '';
      const kScrub = scrubUrlComponentTwoPass(percentDecodeMultiPass(rawK));
      const vScrub = scrubUrlComponentTwoPass(percentDecodeMultiPass(rawV));
      redactedSpans.push(...kScrub.redactedSpans, ...vScrub.redactedSpans);
      const encK = encodeURIComponent(kScrub.sanitizedText);
      const encV = encodeURIComponent(vScrub.sanitizedText);
      rebuiltPairs.push(eqIdx >= 0 ? `${encK}=${encV}` : encK);
    }
    if (rebuiltPairs.length > 0) {
      parsed.search = `?${rebuiltPairs.join('&')}`;
    }
  }

  if (parsed.hash) {
    const rawHash = percentDecodeMultiPass(parsed.hash.slice(1));
    const hashScrub = scrubUrlComponentTwoPass(rawHash);
    redactedSpans.push(...hashScrub.redactedSpans);
    parsed.hash = hashScrub.sanitizedText ? `#${encodeURIComponent(hashScrub.sanitizedText)}` : '';
  }

  const sanitizedUrl = parsed.toString();
  assertZeroPiiEgress(sanitizedUrl, redactedSpans);

  return {
    sanitizedText: sanitizedUrl,
    redactedSpans,
    redactionCount: redactedSpans.length,
    isPdfUrl,
  };
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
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

export async function fetchAndScrubRemotePdfAirlock(
  rawUrl: string,
): Promise<PdfAirlockInspectionResult & { urlRedactedSpans: string[]; urlRedactionCount: number }> {
  const urlScrub = sanitizeExternalUrlForAirlock(rawUrl);
  let res: Response;
  try {
    res = await fetch(rawUrl.trim(), { credentials: 'omit' });
  } catch {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: external .pdf URL could not be fetched locally (CORS/network Fail-Closed). Download and attach the PDF file directly.',
    );
  }
  if (!res.ok) {
    throw new PdfAirlockExtractionError(
      `PDF Airlock blocked egress: external .pdf URL returned HTTP ${res.status} (Fail-Closed).`,
    );
  }
  const rawBytes = new Uint8Array(await res.arrayBuffer());
  if (rawBytes.byteLength > 8 * 1024 * 1024) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: external .pdf exceeds 8 MB local inspection limit (Fail-Closed).',
    );
  }
  const pdfAudit = inspectAndScrubPdfPayload(uint8ToBase64(rawBytes));
  assertZeroPiiEgress(pdfAudit.scrubbedExtractedText, [
    ...urlScrub.redactedSpans,
    ...pdfAudit.redactedSpans,
  ]);
  return {
    ...pdfAudit,
    urlRedactedSpans: urlScrub.redactedSpans,
    urlRedactionCount: urlScrub.redactionCount,
  };
}

const HTML_NAMED_ENTITY_MAP: Record<string, string> = {
  nbsp: ' ',
  nonbreakingspace: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  hairsp: ' ',
  tab: ' ',
  newline: '\n',
  sect: '§',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
  commat: '@',
  period: '.',
  colon: ':',
  semi: ';',
  percnt: '%',
  equals: '=',
  quest: '?',
  plus: '+',
  hyphen: '-',
  dash: '-',
  minus: '-',
  ndash: '-',
  mdash: '-',
  horbar: '-',
  lowbar: '_',
  underbar: '_',
  num: '#',
  sol: '/',
  bsol: '\\',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  lcub: '{',
  rcub: '}',
  dollar: '$',
  euro: '€',
  pound: '£',
  yen: '¥',
  shy: '',
  zerowidthspace: '',
  negativeverythinspace: '',
  negativethinspace: '',
  negativemediumspace: '',
  negativethickspace: '',
  zwnj: '',
  zwj: '',
  lrm: '',
  rlm: '',
  wj: '',
  wordjoiner: '',
  nobreak: '',
  af: '',
  applyfunction: '',
  ic: '',
  invisiblecomma: '',
  it: '',
  invisibletimes: '',
};

const HTML_INLINE_JOIN_TAGS = new Set([
  'wbr',
  'span',
  'b',
  'i',
  'em',
  'strong',
  'u',
  's',
  'strike',
  'del',
  'ins',
  'small',
  'big',
  'mark',
  'code',
  'kbd',
  'samp',
  'var',
  'tt',
  'font',
  'sub',
  'sup',
  'abbr',
  'acronym',
  'bdi',
  'bdo',
  'a',
  'q',
  'cite',
  'dfn',
  'time',
  'data',
  'label',
  'ruby',
  'rt',
  'rp',
  'nobr',
]);

const HTML_BLOCK_BREAK_TAGS = new Set([
  'br',
  'hr',
  'p',
  'div',
  'li',
  'tr',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'blockquote',
  'pre',
  'dt',
  'dd',
  'header',
  'footer',
  'nav',
  'aside',
  'main',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'ul',
  'ol',
  'dl',
  'details',
  'summary',
  'figure',
  'figcaption',
  'fieldset',
  'form',
  'address',
]);

const HTML_IGNORED_SUBTREE_TAGS = new Set(['script', 'style', 'svg', 'noscript', 'template']);
const HTML_ENTITY_SINGLE_PASS_RE = /&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|([A-Za-z][A-Za-z0-9]{1,23}));/g;

function isAsciiAlphaCode(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isTagNameContinuationCode(c: number): boolean {
  return isAsciiAlphaCode(c) || (c >= 48 && c <= 57) || c === 45 || c === 58;
}

function findHtmlTagCloseGt(html: string, startPos: number): number {
  const n = html.length;
  let quote = 0;
  for (let j = startPos; j < n; j++) {
    const ch = html.charCodeAt(j);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
    } else if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      return j;
    }
  }
  return -1;
}

function findIgnoredSubtreeEnd(html: string, tagName: string, afterOpenGt: number): number {
  const n = html.length;
  const tagLen = tagName.length;
  for (let k = afterOpenGt; k + 2 + tagLen <= n; k++) {
    if (html.charCodeAt(k) !== 60 || html.charCodeAt(k + 1) !== 47) continue;
    let matchesName = true;
    for (let m = 0; m < tagLen; m++) {
      const c = html.charCodeAt(k + 2 + m) | 32;
      if (c !== tagName.charCodeAt(m)) {
        matchesName = false;
        break;
      }
    }
    if (!matchesName) continue;
    const boundaryIdx = k + 2 + tagLen;
    const bc = boundaryIdx < n ? html.charCodeAt(boundaryIdx) : 62;
    if (bc !== 62 && bc !== 47 && bc !== 32 && bc !== 9 && bc !== 10 && bc !== 13 && bc !== 12) {
      continue;
    }
    const closeGt = html.indexOf('>', boundaryIdx);
    return closeGt >= 0 ? closeGt + 1 : n;
  }
  return n;
}

function normalizeAirlockMultiline(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v\u00A0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Single-pass linear O(N) HTML state-machine stripper + single-pass HTML5 entity decoder.
 * When `emitInlineSentinels` is true, non-`<wbr>` phrasing tags emit `\uE000` so dual-view
 * interval-union scrubbing catches both interior tag-split tokens (`alex@<span>&#100;</span>io.org`)
 * and adjacent sibling badges (`<span>alex@studio.org</span><span>2026</span>`).
 */
function stripHtmlToPlainText(rawHtml: string, emitInlineSentinels = false): string {
  const sanitizedInput = rawHtml.includes(HTML_INLINE_SENTINEL)
    ? rawHtml.replace(/\uE000/g, '')
    : rawHtml;
  const html =
    sanitizedInput.length > 2_000_000 ? sanitizedInput.slice(0, 2_000_000) : sanitizedInput;
  const n = html.length;
  const out: string[] = [];
  let textStart = 0;
  let i = 0;

  while (i < n) {
    if (html.charCodeAt(i) !== 60) {
      i++;
      continue;
    }

    if (i + 1 >= n) {
      i++;
      break;
    }

    if (
      i + 3 < n &&
      html.charCodeAt(i + 1) === 33 &&
      html.charCodeAt(i + 2) === 45 &&
      html.charCodeAt(i + 3) === 45
    ) {
      if (i > textStart) out.push(html.slice(textStart, i));
      const closeComment = html.indexOf('-->', i + 4);
      i = closeComment >= 0 ? closeComment + 3 : n;
      textStart = i;
      continue;
    }

    if (i + 8 < n && html.slice(i, i + 9).toUpperCase() === '<![CDATA[') {
      if (i > textStart) out.push(html.slice(textStart, i));
      const closeCdata = html.indexOf(']]>', i + 9);
      if (closeCdata >= 0) {
        out.push(html.slice(i + 9, closeCdata));
        i = closeCdata + 3;
      } else {
        out.push(html.slice(i + 9));
        i = n;
      }
      textStart = i;
      continue;
    }

    const c1 = html.charCodeAt(i + 1);
    if ((c1 === 33 && i + 2 < n && isAsciiAlphaCode(html.charCodeAt(i + 2))) || c1 === 63) {
      if (i > textStart) out.push(html.slice(textStart, i));
      const closeDecl = findHtmlTagCloseGt(html, i + 2);
      out.push(' ');
      i = closeDecl >= 0 ? closeDecl + 1 : n;
      textStart = i;
      continue;
    }

    const isClosing = c1 === 47;
    const nameStart = isClosing ? i + 2 : i + 1;
    if (nameStart >= n || !isAsciiAlphaCode(html.charCodeAt(nameStart))) {
      i++;
      continue;
    }

    if (i > textStart) out.push(html.slice(textStart, i));

    let nameEnd = nameStart + 1;
    while (nameEnd < n && isTagNameContinuationCode(html.charCodeAt(nameEnd))) {
      nameEnd++;
    }
    const tagName = html.slice(nameStart, nameEnd).toLowerCase();
    const closeGt = findHtmlTagCloseGt(html, nameEnd);
    if (closeGt < 0) {
      i = n;
      textStart = n;
      break;
    }

    const isSelfClosing = html.charCodeAt(closeGt - 1) === 47;
    if (!isClosing && HTML_IGNORED_SUBTREE_TAGS.has(tagName)) {
      out.push(' ');
      i =
        tagName === 'svg' && isSelfClosing
          ? closeGt + 1
          : findIgnoredSubtreeEnd(html, tagName, closeGt + 1);
      textStart = i;
      continue;
    }

    if (tagName === 'wbr') {
      // `<wbr>` is strictly zero-width word break opportunity
    } else if (HTML_INLINE_JOIN_TAGS.has(tagName)) {
      out.push(emitInlineSentinels ? HTML_INLINE_SENTINEL : ' ');
    } else if (HTML_BLOCK_BREAK_TAGS.has(tagName)) {
      out.push('\n');
    } else {
      out.push(' ');
    }

    i = closeGt + 1;
    textStart = i;
  }

  if (n > textStart) {
    out.push(html.slice(textStart, n));
  }

  const decoded = out.join('').replace(
    HTML_ENTITY_SINGLE_PASS_RE,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined || dec !== undefined) {
        const cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec!, 10);
        if (cp === 0) return '';
        if (cp === 9) return ' ';
        if (cp === 10 || cp === 13) return '\n';
        if (cp < 0x20) return '';
        if ((cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) return '\uFFFD';
        return String.fromCodePoint(cp);
      }
      if (named !== undefined) {
        const key = named.toLowerCase();
        return Object.prototype.hasOwnProperty.call(HTML_NAMED_ENTITY_MAP, key)
          ? HTML_NAMED_ENTITY_MAP[key]
          : match;
      }
      return match;
    },
  );

  const normalized = normalizeAirlockMultiline(decoded.replace(INVISIBLE_OBFUSCATION_RE, ''));
  if (!emitInlineSentinels) {
    return normalized.slice(0, 180000);
  }
  return normalized
    .replace(/\uE000+/g, HTML_INLINE_SENTINEL)
    .replace(/([ \n])\uE000+|\uE000+([ \n])/g, '$1$2')
    .replace(/^\uE000+|\uE000+$/g, '')
    .slice(0, 180000);
}

function scrubHtmlDocumentToPlainText(rawHtml: string): ScrubbedTextResult {
  const marked = stripHtmlToPlainText(rawHtml, true);
  if (!marked.includes(HTML_INLINE_SENTINEL)) {
    return scrubPersonalIdentifiers(marked);
  }

  const separated = marked.replace(/\uE000/g, ' ');
  const sepIntervals = collectNonOverlappingPiiIntervals(separated);
  const coveredBySep = new Uint8Array(marked.length);
  for (const iv of sepIntervals) {
    for (let k = iv.start; k < iv.end; k++) {
      coveredBySep[k] = 1;
    }
  }

  const joinedChars: string[] = [];
  const joinedToMarked = new Int32Array(marked.length);
  let jLen = 0;
  for (let k = 0; k < marked.length; k++) {
    if (marked.charCodeAt(k) !== 0xe000) {
      joinedChars.push(marked[k]);
      joinedToMarked[jLen++] = k;
    }
  }
  const joined = joinedChars.join('');
  const rawJoinIntervals = collectNonOverlappingPiiIntervals(joined);

  const combined: PiiRedactionInterval[] = [...sepIntervals];
  for (const jiv of rawJoinIntervals) {
    if (jiv.end <= jiv.start) continue;
    const mStart = joinedToMarked[jiv.start];
    const mEnd = joinedToMarked[jiv.end - 1] + 1;
    let hasUncoveredChar = false;
    for (let k = mStart; k < mEnd; k++) {
      if (marked.charCodeAt(k) !== 0xe000 && coveredBySep[k] === 0) {
        hasUncoveredChar = true;
        break;
      }
    }
    if (hasUncoveredChar) {
      combined.push({
        start: mStart,
        end: mEnd,
        placeholder: jiv.placeholder,
        redactedSpan: jiv.redactedSpan,
      });
    }
  }

  combined.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: PiiRedactionInterval[] = [];
  for (const iv of combined) {
    const prev = merged[merged.length - 1];
    if (!prev || iv.start >= prev.end) {
      merged.push({ ...iv });
    } else if (iv.end > prev.end) {
      prev.end = iv.end;
      prev.redactedSpan = marked
        .slice(prev.start, prev.end)
        .replace(/\uE000/g, '')
        .trim();
    }
  }

  const redactedSpans: string[] = [];
  const out: string[] = [];
  let cursor = 0;
  for (const iv of merged) {
    if (iv.start > cursor) {
      out.push(marked.slice(cursor, iv.start).replace(/\uE000/g, ' '));
    }
    out.push(iv.placeholder);
    redactedSpans.push(iv.redactedSpan);
    cursor = iv.end;
  }
  if (cursor < marked.length) {
    out.push(marked.slice(cursor).replace(/\uE000/g, ' '));
  }

  return {
    sanitizedText: out.join(''),
    redactedSpans,
    redactionCount: redactedSpans.length,
  };
}

const ALLOWED_SINGLE_OR_CJK_CHARSETS = new Set([
  'us-ascii',
  'ascii',
  'iso-8859-1',
  'latin1',
  'windows-1252',
  'gbk',
  'gb18030',
  'big5',
  'shift_jis',
  'euc-jp',
  'euc-kr',
]);

function normalizeAllowedCharset(rawCharset: string): string {
  const clean = rawCharset.trim().toLowerCase();
  if (!clean || clean === 'utf-8' || clean === 'utf8') return 'utf-8';
  if (clean === 'utf-16le' || clean === 'utf-16be' || clean === 'utf-16') return clean;
  if (ALLOWED_SINGLE_OR_CJK_CHARSETS.has(clean)) {
    return clean === 'ascii' || clean === 'us-ascii' || clean === 'latin1' || clean === 'iso-8859-1'
      ? 'windows-1252'
      : clean;
  }
  throw new PdfAirlockExtractionError(
    `Airlock blocked egress: unsupported external text charset "${clean}" (Fail-Closed).`,
  );
}

function hasByteSwappedAsciiRun(decoded: string): boolean {
  let run = 0;
  for (let i = 0; i < decoded.length; i++) {
    const cu = decoded.charCodeAt(i);
    if ((cu & 0xff) === 0 && cu >>> 8 >= 0x20 && cu >>> 8 <= 0x7e) {
      run++;
      if (run >= 6) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

function decodeVerifiedExternalTextBytes(rawBytes: Uint8Array, contentType: string): string {
  if (
    rawBytes.byteLength >= 4 &&
    ((rawBytes[0] === 0xff && rawBytes[1] === 0xfe && rawBytes[2] === 0x00 && rawBytes[3] === 0x00) ||
      (rawBytes[0] === 0x00 && rawBytes[1] === 0x00 && rawBytes[2] === 0xfe && rawBytes[3] === 0xff))
  ) {
    throw new PdfAirlockExtractionError(
      'Airlock blocked egress: unsupported UTF-32 external text encoding (Fail-Closed).',
    );
  }

  const charsetMatch = contentType.match(/;\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s;]+))/i);
  const rawHttpCharset = (charsetMatch?.[1] ?? charsetMatch?.[2] ?? charsetMatch?.[3] ?? '')
    .trim()
    .toLowerCase();
  // Validate HTTP charset header upfront so BOM never silently masks an unsupported charset
  const declaredCharset = rawHttpCharset ? normalizeAllowedCharset(rawHttpCharset) : '';

  let bodySlice = rawBytes;
  let encodingLabel = '';

  if (rawBytes.byteLength >= 2 && rawBytes[0] === 0xff && rawBytes[1] === 0xfe) {
    if (declaredCharset && declaredCharset !== 'utf-16le' && declaredCharset !== 'utf-16') {
      throw new PdfAirlockExtractionError(
        `Airlock blocked egress: UTF-16LE BOM conflicts with declared charset "${rawHttpCharset}" (Fail-Closed).`,
      );
    }
    bodySlice = rawBytes.subarray(2);
    if (bodySlice.byteLength % 2 !== 0) {
      throw new PdfAirlockExtractionError(
        'Airlock blocked egress: truncated UTF-16LE external byte stream (Fail-Closed).',
      );
    }
    encodingLabel = 'utf-16le';
  } else if (rawBytes.byteLength >= 2 && rawBytes[0] === 0xfe && rawBytes[1] === 0xff) {
    if (declaredCharset && declaredCharset !== 'utf-16be' && declaredCharset !== 'utf-16') {
      throw new PdfAirlockExtractionError(
        `Airlock blocked egress: UTF-16BE BOM conflicts with declared charset "${rawHttpCharset}" (Fail-Closed).`,
      );
    }
    bodySlice = rawBytes.subarray(2);
    if (bodySlice.byteLength % 2 !== 0) {
      throw new PdfAirlockExtractionError(
        'Airlock blocked egress: truncated UTF-16BE external byte stream (Fail-Closed).',
      );
    }
    encodingLabel = 'utf-16be';
  } else if (
    rawBytes.byteLength >= 3 &&
    rawBytes[0] === 0xef &&
    rawBytes[1] === 0xbb &&
    rawBytes[2] === 0xbf
  ) {
    if (
      declaredCharset === 'utf-16le' ||
      declaredCharset === 'utf-16be' ||
      declaredCharset === 'utf-16'
    ) {
      throw new PdfAirlockExtractionError(
        `Airlock blocked egress: UTF-8 BOM conflicts with declared charset "${rawHttpCharset}" (Fail-Closed).`,
      );
    }
    bodySlice = rawBytes.subarray(3);
    encodingLabel = 'utf-8';
  } else {
    let effectiveCharset = declaredCharset;
    if (!effectiveCharset && /^(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
      const headAscii = uint8ToLatin1(rawBytes.subarray(0, Math.min(rawBytes.length, 2048)));
      const metaMatch = headAscii.match(
        /<meta\b[^<>]{0,240}?\bcharset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"';/>]+))/i,
      );
      const rawMetaCharset = metaMatch?.[1] ?? metaMatch?.[2] ?? metaMatch?.[3] ?? '';
      if (rawMetaCharset) {
        effectiveCharset = normalizeAllowedCharset(rawMetaCharset);
      }
    }
    if (!effectiveCharset) {
      effectiveCharset = 'utf-8';
    }
    if (effectiveCharset === 'utf-16') {
      throw new PdfAirlockExtractionError(
        'Airlock blocked egress: ambiguous BOM-less charset=utf-16 external stream (Fail-Closed).',
      );
    }
    if (effectiveCharset === 'utf-16le' || effectiveCharset === 'utf-16be') {
      if (bodySlice.byteLength % 2 !== 0) {
        throw new PdfAirlockExtractionError(
          `Airlock blocked egress: odd byte length for ${effectiveCharset} stream (Fail-Closed).`,
        );
      }
    }
    encodingLabel = effectiveCharset;
  }

  let decoded: string;
  try {
    const decoder = new TextDecoder(encodingLabel, { fatal: true });
    if (decoder.encoding === 'replacement') {
      throw new Error('replacement encoding');
    }
    decoded = decoder.decode(bodySlice);
  } catch {
    throw new PdfAirlockExtractionError(
      `Airlock blocked egress: invalid ${encodingLabel} byte sequence in external document (Fail-Closed).`,
    );
  }

  if (decoded.includes('\x00')) {
    throw new PdfAirlockExtractionError(
      'Airlock blocked egress: external text contains binary NUL bytes or mislabeled encoding (Fail-Closed).',
    );
  }
  if (
    (encodingLabel === 'utf-16le' || encodingLabel === 'utf-16be') &&
    hasByteSwappedAsciiRun(decoded)
  ) {
    throw new PdfAirlockExtractionError(
      `Airlock blocked egress: byte-swapped UTF-16 endianness mismatch under ${encodingLabel} (Fail-Closed).`,
    );
  }
  return decoded;
}

async function fetchVerifiedExternalBody(rawUrl: string): Promise<
  | { kind: 'pdf'; pdfAudit: PdfAirlockInspectionResult; urlScrub: ScrubbedTextResult }
  | { kind: 'text'; decodedText: string; urlScrub: ScrubbedTextResult }
> {
  const urlScrub = sanitizeExternalUrlForAirlock(rawUrl);
  if (urlScrub.isPdfUrl) {
    const pdfAudit = await fetchAndScrubRemotePdfAirlock(rawUrl);
    return { kind: 'pdf', pdfAudit, urlScrub };
  }

  let res: Response;
  try {
    res = await fetch(rawUrl.trim(), { credentials: 'omit' });
  } catch {
    throw new PdfAirlockExtractionError(
      'Airlock blocked egress: cross-origin URL cannot be verified locally due to CORS (cannot rule out unredacted PDF). Download and attach the PDF or paste the contract text directly.',
    );
  }
  if (!res.ok) {
    throw new PdfAirlockExtractionError(
      `Airlock blocked egress: external URL returned HTTP ${res.status} and MIME could not be verified locally (Fail-Closed).`,
    );
  }

  const contentType = (res.headers?.get('content-type') ?? '').trim();
  const rawBytes = new Uint8Array(await res.arrayBuffer());
  const headLatin = uint8ToLatin1(rawBytes.subarray(0, Math.min(rawBytes.length, 4096)));
  if (/application\/pdf/i.test(contentType) || headLatin.includes('%PDF-')) {
    if (rawBytes.byteLength > 8 * 1024 * 1024) {
      throw new PdfAirlockExtractionError(
        'PDF Airlock blocked egress: external PDF response exceeds 8 MB local inspection limit (Fail-Closed).',
      );
    }
    const pdfAudit = inspectAndScrubPdfPayload(uint8ToBase64(rawBytes));
    assertZeroPiiEgress(pdfAudit.scrubbedExtractedText, [
      ...urlScrub.redactedSpans,
      ...pdfAudit.redactedSpans,
    ]);
    return { kind: 'pdf', pdfAudit, urlScrub };
  }

  if (!contentType || !/^(?:text\/|application\/(?:xhtml\+xml|xml|json)\b)/i.test(contentType)) {
    throw new PdfAirlockExtractionError(
      `Airlock blocked egress: missing or non-text external MIME "${contentType ? contentType.split(';')[0].trim() : 'unknown'}" (Fail-Closed).`,
    );
  }
  if (rawBytes.byteLength > 10 * 1024 * 1024) {
    throw new PdfAirlockExtractionError(
      'Airlock blocked egress: external document exceeds 10 MB local inspection limit (Fail-Closed).',
    );
  }

  const decodedText = decodeVerifiedExternalTextBytes(rawBytes, contentType);
  return { kind: 'text', decodedText, urlScrub };
}

export interface VerifiedExternalUrlResult {
  scrubbedPlainText: string;
  redactedSpans: string[];
  redactionCount: number;
  urlRedactedSpans: string[];
  urlRedactionCount: number;
  isPdf: boolean;
}

/**
 * Fetches an external URL once and enforces strict local Fail-Closed MIME & PII scrubbing
 * so neither raw PDFs nor unredacted HTML pages ever reconnect via cloud `urlContext`.
 */
export async function fetchAndScrubVerifiedExternalUrl(
  rawUrl: string,
): Promise<VerifiedExternalUrlResult> {
  const fetched = await fetchVerifiedExternalBody(rawUrl);
  if (fetched.kind === 'pdf') {
    return {
      scrubbedPlainText: fetched.pdfAudit.scrubbedExtractedText,
      redactedSpans: fetched.pdfAudit.redactedSpans,
      redactionCount: fetched.pdfAudit.redactionCount,
      urlRedactedSpans: fetched.urlScrub.redactedSpans,
      urlRedactionCount: fetched.urlScrub.redactionCount,
      isPdf: true,
    };
  }

  const scrubbed = scrubHtmlDocumentToPlainText(fetched.decodedText);
  const compactSanitized = scrubbed.sanitizedText.replace(/\s+/g, ' ').trim().slice(0, 160000);
  assertZeroPiiEgress(compactSanitized, [
    ...fetched.urlScrub.redactedSpans,
    ...scrubbed.redactedSpans,
  ]);
  return {
    scrubbedPlainText: compactSanitized,
    redactedSpans: scrubbed.redactedSpans,
    redactionCount: scrubbed.redactionCount,
    urlRedactedSpans: fetched.urlScrub.redactedSpans,
    urlRedactionCount: fetched.urlScrub.redactionCount,
    isPdf: false,
  };
}

/**
 * Probes an extensionless external URL locally before allowing cloud egress:
 * - Invalid URLs, cross-origin CORS errors, HTTP failures, empty `Content-Type`, or non-text binary MIME types FAIL CLOSED.
 * - `application/pdf` or `%PDF-` responses are decompressed & scrubbed locally via `inspectAndScrubPdfPayload`.
 * - Explicitly verified `text/*`, `application/xhtml+xml`, `application/xml`, or `application/json` pages return `null`.
 */
export async function probeExtensionlessUrlForPdfAirlock(
  rawUrl: string,
): Promise<PdfAirlockInspectionResult | null> {
  const fetched = await fetchVerifiedExternalBody(rawUrl);
  return fetched.kind === 'pdf' ? fetched.pdfAudit : null;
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

function decodeAscii85Bytes(src: Uint8Array): Uint8Array {
  let start = 0;
  for (let i = 0; i < Math.min(src.length - 1, 16); i++) {
    if (src[i] === 0x3c && src[i + 1] === 0x7e) {
      start = i + 2;
      break;
    }
  }

  const out: number[] = [];
  const tuple = [0, 0, 0, 0, 0];
  let count = 0;

  for (let i = start; i < src.length; i++) {
    const b = src[i];
    if (b === 0x7e && src[i + 1] === 0x3e) break; // `~>` EOD
    if (b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20) {
      continue;
    }
    if (b === 0x7a) {
      // `z` -> four zero bytes
      if (count !== 0) {
        throw new PdfAirlockExtractionError(
          'PDF Airlock blocked egress: invalid mid-tuple z in /ASCII85Decode stream (Fail-Closed).',
        );
      }
      out.push(0, 0, 0, 0);
      continue;
    }
    if (b < 0x21 || b > 0x75) {
      throw new PdfAirlockExtractionError(
        'PDF Airlock blocked egress: invalid byte in /ASCII85Decode stream (Fail-Closed).',
      );
    }
    tuple[count++] = b - 33;
    if (count === 5) {
      const val =
        tuple[0] * 52200625 +
        tuple[1] * 614125 +
        tuple[2] * 7225 +
        tuple[3] * 85 +
        tuple[4];
      if (val > 0xffffffff) {
        throw new PdfAirlockExtractionError(
          'PDF Airlock blocked egress: /ASCII85Decode tuple overflow (Fail-Closed).',
        );
      }
      out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
      count = 0;
    }
  }

  if (count === 1) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: truncated /ASCII85Decode stream (Fail-Closed).',
    );
  }
  if (count >= 2) {
    for (let k = count; k < 5; k++) tuple[k] = 84; // pad with 'u'
    const val =
      tuple[0] * 52200625 +
      tuple[1] * 614125 +
      tuple[2] * 7225 +
      tuple[3] * 85 +
      tuple[4];
    const emitBytes = count - 1;
    for (let j = 0; j < emitBytes; j++) {
      out.push((val >>> (24 - j * 8)) & 0xff);
    }
  }

  return new Uint8Array(out);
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

function extractFilterPipeline(dict: string): string[] {
  const arrMatch = dict.match(/\/Filter\s*\[([\s\S]*?)\]/);
  if (arrMatch) {
    const names: string[] = [];
    const nameRe = /\/([A-Za-z0-9]+)/g;
    let m: RegExpExecArray | null;
    while ((m = nameRe.exec(arrMatch[1])) !== null) {
      names.push(m[1]);
    }
    return names;
  }
  const singleMatch = dict.match(/\/Filter\s*\/([A-Za-z0-9]+)/);
  return singleMatch ? [singleMatch[1]] : [];
}

function applyStreamFilters(
  rawPayload: Uint8Array,
  dict: string,
): { decoded: Uint8Array; didDecompress: boolean } {
  const filters = extractFilterPipeline(dict);
  if (
    filters.length === 0 &&
    /\/(?:LZWDecode|LZW|RunLengthDecode|RL|Crypt)\b/.test(dict)
  ) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: PDF stream uses unsupported compression filter (Fail-Closed).',
    );
  }

  let cur = rawPayload;
  let didDecompress = false;

  for (const f of filters) {
    if (f === 'ASCIIHexDecode' || f === 'AHx') {
      cur = decodeAsciiHexBytes(cur);
    } else if (f === 'ASCII85Decode' || f === 'A85') {
      cur = decodeAscii85Bytes(cur);
      didDecompress = true;
    } else if (f === 'FlateDecode' || f === 'Fl') {
      const inflated = inflatePdfStream(cur);
      if (!inflated) {
        throw new PdfAirlockExtractionError(
          'PDF Airlock blocked egress: corrupt or undecodable /FlateDecode stream (Fail-Closed).',
        );
      }
      const predMatch = dict.match(/\/Predictor\s+(\d+)/);
      const colMatch = dict.match(/\/Columns\s+(\d+)/);
      const predictor = predMatch ? Number(predMatch[1]) : 1;
      const columns = colMatch ? Number(colMatch[1]) : 0;
      cur = predictor >= 10 && columns > 0 ? undoPngPredictor(inflated, columns) : inflated;
      didDecompress = true;
    } else {
      throw new PdfAirlockExtractionError(
        `PDF Airlock blocked egress: unsupported PDF stream filter /${f} (Fail-Closed).`,
      );
    }
  }

  return { decoded: cur, didDecompress };
}

interface FontCMapInfo {
  map: Map<number, string>;
  codeByteWidth: 1 | 2;
}

interface ResolvedFontInfo {
  isTwoByteCid: boolean;
  isDescendantCidFont: boolean;
  hasStandardAsciiEncoding: boolean;
  toUnicodeObjId: number | null;
}

interface PdfDecodeState {
  cmapsByObjId: Map<number, FontCMapInfo>;
  singleFallbackCMap: FontCMapInfo | null;
  hasConflictingCMaps: boolean;
  hasGlobalIdentityH: boolean;
  sawUnmappedGlyphs: boolean;
}

function decodeUtf16BeUnits(hexRaw: string): string {
  const hexClean = hexRaw.replace(/\s+/g, '');
  let out = '';
  for (let i = 0; i + 3 < hexClean.length; i += 4) {
    const code = parseInt(hexClean.slice(i, i + 4), 16);
    if (code > 0 && code !== 0xfeff) {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

function parseToUnicodeCMapInfo(cmapLatin: string): FontCMapInfo {
  const map = new Map<number, string>();
  let sawTwoByteCodes = false;
  let sawOneByteCodes = false;

  const csMatch = cmapLatin.match(/begincodespacerange([\s\S]*?)endcodespacerange/);
  if (csMatch) {
    const hexRe = /<([0-9A-Fa-f\s]+)>/g;
    let hm: RegExpExecArray | null;
    while ((hm = hexRe.exec(csMatch[1])) !== null) {
      const clean = hm[1].replace(/\s+/g, '');
      if (clean.length >= 4) sawTwoByteCodes = true;
      else if (clean.length === 2) sawOneByteCodes = true;
    }
  }

  const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
  let block: RegExpExecArray | null;
  while ((block = bfcharRe.exec(cmapLatin)) !== null) {
    const pairRe = /<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>/g;
    let m: RegExpExecArray | null;
    while ((m = pairRe.exec(block[1])) !== null) {
      const srcHex = m[1].replace(/\s+/g, '');
      const dstHex = m[2].replace(/\s+/g, '');
      if (srcHex.length >= 3) sawTwoByteCodes = true;
      else sawOneByteCodes = true;
      const srcCode = parseInt(srcHex, 16);
      const dstStr =
        dstHex.length >= 4 ? decodeUtf16BeUnits(dstHex) : String.fromCharCode(parseInt(dstHex, 16));
      if (Number.isFinite(srcCode) && dstStr) {
        map.set(srcCode, dstStr);
      }
    }
  }

  const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((block = bfrangeRe.exec(cmapLatin)) !== null) {
    const rangeLineRe =
      /<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*(?:<([0-9A-Fa-f\s]+)>|\[([\s\S]*?)\])/g;
    let m: RegExpExecArray | null;
    while ((m = rangeLineRe.exec(block[1])) !== null) {
      const loHex = m[1].replace(/\s+/g, '');
      const hiHex = m[2].replace(/\s+/g, '');
      if (loHex.length >= 3) sawTwoByteCodes = true;
      else sawOneByteCodes = true;
      const lo = parseInt(loHex, 16);
      const hi = parseInt(hiHex, 16);
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo || hi - lo > 4096) continue;
      if (m[3] !== undefined) {
        const dstClean = m[3].replace(/\s+/g, '');
        if (dstClean.length > 4) {
          // Multi-UTF16BE ligature target (ISO 32000-1 §9.10.3: increment final 16-bit unit)
          const prefix = decodeUtf16BeUnits(dstClean.slice(0, -4));
          const baseLast = parseInt(dstClean.slice(-4), 16);
          for (let code = lo; code <= hi; code++) {
            const unit = (baseLast + (code - lo)) & 0xffff;
            map.set(code, prefix + String.fromCharCode(unit));
          }
        } else {
          const baseTarget = parseInt(dstClean, 16);
          for (let code = lo; code <= hi; code++) {
            const cp = baseTarget + (code - lo);
            if (cp > 0 && cp <= 0x10ffff) map.set(code, String.fromCodePoint(cp));
          }
        }
      } else if (m[4] !== undefined) {
        const itemRe = /<([0-9A-Fa-f\s]+)>/g;
        let item: RegExpExecArray | null;
        let offset = 0;
        while ((item = itemRe.exec(m[4])) !== null && lo + offset <= hi) {
          const itemClean = item[1].replace(/\s+/g, '');
          const dst =
            itemClean.length >= 4
              ? decodeUtf16BeUnits(itemClean)
              : String.fromCharCode(parseInt(itemClean, 16));
          if (dst) map.set(lo + offset, dst);
          offset++;
        }
      }
    }
  }

  const codeByteWidth: 1 | 2 = sawTwoByteCodes || !sawOneByteCodes ? 2 : 1;
  return { map, codeByteWidth };
}

function decodePossibleUtf16Be(latin: string): string {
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

function resolveActiveCMap(
  activeFont: ResolvedFontInfo | undefined,
  state: PdfDecodeState,
): FontCMapInfo | null {
  if (activeFont) {
    if (activeFont.toUnicodeObjId !== null) {
      return state.cmapsByObjId.get(activeFont.toUnicodeObjId) ?? null;
    }
    if (activeFont.isTwoByteCid && !state.hasConflictingCMaps) {
      return state.singleFallbackCMap;
    }
    return null;
  }
  if (state.hasConflictingCMaps) {
    return null;
  }
  return state.singleFallbackCMap;
}

function mapTwoByteCidBytes(
  bytes: Uint8Array,
  cmap: FontCMapInfo | null,
  state: PdfDecodeState,
): string {
  if (!cmap) {
    state.sawUnmappedGlyphs = true;
    return '';
  }
  let mapped = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const cid = (bytes[i] << 8) | bytes[i + 1];
    const ch = cmap.map.get(cid);
    if (ch !== undefined) {
      mapped += ch;
      continue;
    }
    if (cid === 0) continue;
    state.sawUnmappedGlyphs = true;
    return '';
  }
  return mapped;
}

function mapOneByteSubsetBytes(
  bytes: Uint8Array,
  cmap: FontCMapInfo,
  activeFont: ResolvedFontInfo | undefined,
  state: PdfDecodeState,
): string {
  let mapped = '';
  for (let i = 0; i < bytes.length; i++) {
    const code = bytes[i];
    const ch = cmap.map.get(code);
    if (ch !== undefined) {
      mapped += ch;
    } else if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      mapped += String.fromCharCode(code);
    } else if (activeFont?.hasStandardAsciiEncoding && code >= 0x21 && code <= 0x7e) {
      mapped += String.fromCharCode(code);
    } else {
      state.sawUnmappedGlyphs = true;
      return '';
    }
  }
  return mapped;
}

function decodeRawBytesWithActiveFont(
  bytes: Uint8Array,
  activeFont: ResolvedFontInfo | undefined,
  state: PdfDecodeState,
): string {
  let hasNullByte = false;
  let hasControlGlyphIndex = false;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0) hasNullByte = true;
    else if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) hasControlGlyphIndex = true;
  }

  const cmap = resolveActiveCMap(activeFont, state);
  if (cmap?.codeByteWidth === 1) {
    return mapOneByteSubsetBytes(bytes, cmap, activeFont, state);
  }
  if (
    (hasNullByte ||
      activeFont?.isTwoByteCid ||
      cmap?.codeByteWidth === 2 ||
      (!activeFont && state.hasGlobalIdentityH)) &&
    bytes.length % 2 === 0
  ) {
    return mapTwoByteCidBytes(bytes, cmap, state);
  }
  if (hasControlGlyphIndex) {
    state.sawUnmappedGlyphs = true;
    return '';
  }

  let latin = '';
  for (let i = 0; i < bytes.length; i++) {
    latin += String.fromCharCode(bytes[i]);
  }
  return latin;
}

function decodePdfLiteralString(
  inner: string,
  activeFont: ResolvedFontInfo | undefined,
  state: PdfDecodeState,
): string {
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

  const rawBytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) {
    rawBytes[i] = out.charCodeAt(i) & 0xff;
  }
  return decodeRawBytesWithActiveFont(rawBytes, activeFont, state);
}

function decodePdfHexToken(
  hexRaw: string,
  activeFont: ResolvedFontInfo | undefined,
  state: PdfDecodeState,
): string {
  const clean = hexRaw.replace(/[^0-9A-Fa-f]/g, '');
  if (clean.length < 2) return '';
  const padded = clean.length % 2 === 1 ? clean + '0' : clean;

  if (padded.length >= 8 && /^feff/i.test(padded)) {
    return decodeUtf16BeUnits(padded.slice(4));
  }

  const byteCount = padded.length / 2;
  const bytes = new Uint8Array(byteCount);
  for (let i = 0; i < byteCount; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return decodeRawBytesWithActiveFont(bytes, activeFont, state);
}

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

type PdfToken =
  | { kind: 'str'; raw: string }
  | { kind: 'hex'; raw: string }
  | { kind: 'name'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'arr'; items: PdfToken[] }
  | { kind: 'op'; value: string };

function isPdfDelimiterOrSpace(code: number): boolean {
  return (
    code === 0x00 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0c ||
    code === 0x0d ||
    code === 0x20 ||
    code === 0x28 || // (
    code === 0x29 || // )
    code === 0x3c || // <
    code === 0x3e || // >
    code === 0x5b || // [
    code === 0x5d || // ]
    code === 0x2f || // /
    code === 0x25 // %
  );
}

/**
 * ISO 32000-1 §7.2 & §7.3.4.2 compliant PDF content-stream lexical tokenizer.
 * Preserves arbitrary-depth unescaped balanced parentheses `(ten (10) days)` inside `(...)`
 * and `[...]` arrays while cleanly skipping `%` comments and `<< ... >>` inline dictionaries.
 */
function tokenizePdfContentStream(src: string): PdfToken[] {
  const tokens: PdfToken[] = [];
  let i = 0;
  const n = src.length;

  const readBalancedLiteral = (): string => {
    i++; // skip opening `(`
    let depth = 1;
    let raw = '';
    while (i < n && depth > 0) {
      const ch = src[i];
      if (ch === '\\') {
        raw += ch;
        i++;
        if (i < n) {
          raw += src[i];
          i++;
        }
        continue;
      }
      if (ch === '(') {
        depth++;
        raw += ch;
        i++;
        continue;
      }
      if (ch === ')') {
        depth--;
        i++;
        if (depth > 0) raw += ')';
        continue;
      }
      raw += ch;
      i++;
    }
    return raw;
  };

  const skipInlineDict = (): void => {
    i += 2; // skip `<<`
    let depth = 1;
    while (i < n && depth > 0) {
      const ch = src[i];
      if (ch === '%') {
        while (i < n && src[i] !== '\n' && src[i] !== '\r') i++;
        continue;
      }
      if (ch === '(') {
        readBalancedLiteral();
        continue;
      }
      if (ch === '<' && src[i + 1] === '<') {
        depth++;
        i += 2;
        continue;
      }
      if (ch === '>' && src[i + 1] === '>') {
        depth--;
        i += 2;
        continue;
      }
      i++;
    }
  };

  const readArray = (): PdfToken[] => {
    i++; // skip `[`
    const items: PdfToken[] = [];
    while (i < n) {
      const code = src.charCodeAt(i);
      if (
        code === 0x00 ||
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0c ||
        code === 0x0d ||
        code === 0x20
      ) {
        i++;
        continue;
      }
      if (code === 0x5d) {
        // `]`
        i++;
        break;
      }
      if (code === 0x25) {
        while (i < n && src[i] !== '\n' && src[i] !== '\r') i++;
        continue;
      }
      if (code === 0x28) {
        items.push({ kind: 'str', raw: readBalancedLiteral() });
        continue;
      }
      if (code === 0x3c && src[i + 1] !== '<') {
        i++;
        const start = i;
        while (i < n && src[i] !== '>') i++;
        const raw = src.slice(start, i);
        if (i < n) i++;
        items.push({ kind: 'hex', raw });
        continue;
      }
      if (code === 0x3c && src[i + 1] === '<') {
        skipInlineDict();
        continue;
      }
      if (code === 0x5b) {
        items.push({ kind: 'arr', items: readArray() });
        continue;
      }
      if (code === 0x2f) {
        i++;
        const start = i;
        while (i < n && !isPdfDelimiterOrSpace(src.charCodeAt(i))) i++;
        items.push({ kind: 'name', value: src.slice(start, i) });
        continue;
      }
      const start = i;
      while (i < n && !isPdfDelimiterOrSpace(src.charCodeAt(i))) i++;
      const word = src.slice(start, i);
      const numVal = Number(word);
      if (word.length > 0 && Number.isFinite(numVal)) {
        items.push({ kind: 'num', value: numVal });
      }
    }
    return items;
  };

  while (i < n) {
    const code = src.charCodeAt(i);
    if (
      code === 0x00 ||
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0c ||
      code === 0x0d ||
      code === 0x20
    ) {
      i++;
      continue;
    }
    if (code === 0x25) {
      while (i < n && src[i] !== '\n' && src[i] !== '\r') i++;
      continue;
    }
    if (code === 0x28) {
      tokens.push({ kind: 'str', raw: readBalancedLiteral() });
      continue;
    }
    if (code === 0x3c) {
      if (src[i + 1] === '<') {
        skipInlineDict();
      } else {
        i++;
        const start = i;
        while (i < n && src[i] !== '>') i++;
        const raw = src.slice(start, i);
        if (i < n) i++;
        tokens.push({ kind: 'hex', raw });
      }
      continue;
    }
    if (code === 0x5b) {
      tokens.push({ kind: 'arr', items: readArray() });
      continue;
    }
    if (code === 0x2f) {
      i++;
      const start = i;
      while (i < n && !isPdfDelimiterOrSpace(src.charCodeAt(i))) i++;
      tokens.push({ kind: 'name', value: src.slice(start, i) });
      continue;
    }
    if (code === 0x5d || code === 0x3e || code === 0x29) {
      i++;
      continue;
    }
    const start = i;
    while (i < n && !isPdfDelimiterOrSpace(src.charCodeAt(i))) i++;
    const word = src.slice(start, i);
    if (!word) continue;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      tokens.push({ kind: 'num', value: Number(word) });
    } else {
      tokens.push({ kind: 'op', value: word });
    }
  }

  return tokens;
}

function extractPageTextOperators(
  contentLatin: string,
  fontBindings: Map<string, ResolvedFontInfo>,
  state: PdfDecodeState,
): string {
  const tokens = tokenizePdfContentStream(contentLatin);
  const operands: PdfToken[] = [];

  let out = '';
  let activeFontName = '';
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

  const shouldJoinTightIdentifierTokens = (left: string, right: string): boolean => {
    const prevChar = left[left.length - 1] ?? '';
    const nextChar = right[0] ?? '';
    if (prevChar === '@' || nextChar === '@') return true;
    if (/^\.[A-Za-z0-9]/.test(right) && /[A-Za-z0-9]$/.test(left)) return true;
    if (/[A-Za-z0-9][+_-]$/.test(left) && /^[A-Za-z0-9]/.test(right)) return true;
    if ((/\d$/.test(left) && /^-\d/.test(right)) || (/\d-$/.test(left) && /^\d/.test(right))) {
      return true;
    }
    if (/@[A-Za-z0-9-]+\.$/.test(left) && /^[A-Za-z0-9]/.test(right)) return true;
    if (!/@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\.$/.test(left)) {
      if (/[a-z0-9]\.$/.test(left) && /^[a-z0-9]/.test(right)) return true;
      if (/[A-Z]{2,}\.$/.test(left) && /^[A-Z]{2,}/.test(right)) return true;
    }
    const leftDigits = left.match(/(?:^|\D)(\d{3,17})$/)?.[1];
    const rightDigits = right.match(/^(\d{3,17}[\dXx]?)(?![0-9A-Za-z])/)?.[1];
    if (leftDigits && rightDigits) {
      const totalLen = leftDigits.length + rightDigits.length;
      if (totalLen >= 13 && totalLen <= 19) return true;
    }
    if (
      (/(?:\(\d{3}\)|\b\d{3})[ \t.-]+\d{3}[ \t.-]+\d{1,3}$/.test(left) && /^\d{1,3}\b/.test(right)) ||
      (/(?:\(\d{3}\)|\b\d{3})[ \t.-]+\d{1,2}$/.test(left) && /^\d{1,2}[ \t.-]+\d{4}\b/.test(right))
    ) {
      return true;
    }
    if (
      (/(?:^|\D)\d{1,2}$/.test(left) && /^\d{1,2}-\d{2}-\d{4}\b/.test(right)) ||
      (/\b\d{3}-\d$/.test(left) && /^\d-\d{4}\b/.test(right)) ||
      (/\b\d{3}-\d{2}-\d{1,3}$/.test(left) && /^\d{1,3}\b/.test(right))
    ) {
      return true;
    }
    if (
      /(?:••••|\*{4}|xxxx)[\s-]*(?:(?:••••|\*{4}|xxxx)[\s-]*){0,2}\d{1,3}$/i.test(left) &&
      /^\d{1,3}\b/.test(right)
    ) {
      return true;
    }
    if (
      (/(?:^|\s)AK$/.test(left) && /^IA[0-9A-Z]{8,}/.test(right)) ||
      (/(?:^|\s)AI$/.test(left) && /^za[0-9A-Za-z_-]{10,}/.test(right)) ||
      (/(?:^|\s)sk$/i.test(left) && /^-[A-Za-z0-9_-]{6,}/.test(right)) ||
      (/(?:^|\s)gh$/.test(left) && /^p_[A-Za-z0-9]{8,}/.test(right))
    ) {
      return true;
    }
    const leftKey = left.match(
      /(?:^|\s)(sk-[A-Za-z0-9_-]{1,80}|AKIA[0-9A-Z]{0,16}|AIza[0-9A-Za-z_-]{0,35}|ghp_[A-Za-z0-9]{0,60})$/,
    )?.[1];
    const rightTok = right.match(/^(\S+)/)?.[1] ?? '';
    if (leftKey && rightTok) {
      if (
        leftKey.startsWith('AKIA') &&
        /^[0-9A-Z]+$/.test(rightTok) &&
        leftKey.length + rightTok.length <= 20
      ) {
        return true;
      }
      if (
        !leftKey.startsWith('AKIA') &&
        /^[A-Za-z0-9_-]+$/.test(rightTok) &&
        (/(?:\d|[a-z][A-Z]|[A-Z][a-z][A-Z]|[_-])/.test(rightTok) ||
          (rightTok.length >= 10 && !ENGLISH_PROSE_CONTINUATION_WORDS.has(rightTok.toLowerCase())))
      ) {
        return true;
      }
    }
    if (
      /@[A-Za-z0-9-]{1,63}$/.test(left) &&
      /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}\b/.test(right)
    ) {
      return true;
    }
    const leftLocal = left.match(/(?:^|\s)([A-Za-z0-9._+-]{2,24})$/)?.[1];
    if (
      leftLocal &&
      !EMAIL_LEAD_STOPLIST.has(leftLocal.toLowerCase()) &&
      /^[A-Za-z0-9._+-]{1,32}@/.test(right)
    ) {
      return true;
    }
    return false;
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
      if (
        shouldJoinTightIdentifierTokens(out, seg) ||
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

  for (const tok of tokens) {
    if (tok.kind !== 'op') {
      operands.push(tok);
      if (operands.length > 16) operands.shift();
      continue;
    }

    const op = tok.value;
    const activeFont = activeFontName ? fontBindings.get(activeFontName) : undefined;

    if (op === 'BT' || op === 'ET') {
      tmScale = 1;
      lineX = 0;
      lineY = 0;
      curX = 0;
      curY = 0;
      if (hasDrawnOnLine) pendingLineBreak = true;
      hasDrawnOnLine = false;
      movedHorizontally = false;
    } else if (op === 'T*') {
      pendingLineBreak = true;
      movedHorizontally = false;
    } else if (op === 'Tf') {
      const sizeTok = operands[operands.length - 1];
      const nameTok = operands[operands.length - 2];
      if (nameTok?.kind === 'name') activeFontName = nameTok.value;
      if (sizeTok?.kind === 'num' && Math.abs(sizeTok.value) > 0) {
        tfSize = Math.abs(sizeTok.value);
      }
    } else if (op === 'Tm' && operands.length >= 6) {
      const base = operands.length - 6;
      const numAt = (idx: number, def = 0): number => {
        const tokAt = operands[idx];
        return tokAt?.kind === 'num' ? tokAt.value : def;
      };
      const a = numAt(base, 1);
      const b = numAt(base + 1, 0);
      const e = numAt(base + 4, 0);
      const f = numAt(base + 5, 0);
      const scale = Math.hypot(a, b);
      if (scale > 0) tmScale = scale;
      updatePositionOrLineBreak(e, f, Math.max(4, tfSize * tmScale));
    } else if ((op === 'Td' || op === 'TD') && operands.length >= 2) {
      const txTok = operands[operands.length - 2];
      const tyTok = operands[operands.length - 1];
      if (txTok?.kind === 'num' && tyTok?.kind === 'num') {
        const tx = txTok.value * tmScale;
        const ty = tyTok.value * tmScale;
        updatePositionOrLineBreak(lineX + tx, lineY + ty, Math.max(4, tfSize * tmScale));
      }
    } else if (op === 'TJ') {
      const arrTok = operands[operands.length - 1];
      if (arrTok?.kind === 'arr') {
        const effSize = Math.max(4, tfSize * tmScale);
        let line = '';
        let kernAdvancePx = 0;
        let pendingSpace = false;
        for (const item of arrTok.items) {
          if (item.kind === 'str' || item.kind === 'hex') {
            const seg =
              item.kind === 'str'
                ? decodePdfLiteralString(item.raw, activeFont, state)
                : decodePdfHexToken(item.raw, activeFont, state);
            if (seg) {
              if (pendingSpace && line && !/\s$/.test(line) && !/^\s/.test(seg)) {
                if (!shouldJoinTightIdentifierTokens(line, seg)) {
                  line += ' ';
                  kernAdvancePx -= 0.32 * effSize;
                }
              }
              line += seg;
              pendingSpace = false;
            }
          } else if (item.kind === 'num') {
            kernAdvancePx += (-item.value / 1000) * effSize;
            if (item.value <= -260) {
              pendingSpace = true;
            }
          }
        }
        if (line) appendSegment(line, kernAdvancePx);
      }
    } else if (op === 'Tj' || op === "'" || op === '"') {
      if (op === "'" || op === '"') {
        pendingLineBreak = true;
        movedHorizontally = false;
      }
      const strTok = operands[operands.length - 1];
      if (strTok?.kind === 'str') {
        const seg = decodePdfLiteralString(strTok.raw, activeFont, state);
        if (seg) appendSegment(seg);
      } else if (strTok?.kind === 'hex') {
        const seg = decodePdfHexToken(strTok.raw, activeFont, state);
        if (seg) appendSegment(seg);
      }
    }

    operands.length = 0;
  }

  return out.trim();
}

/**
 * Extracts balanced `<< ... >>` dictionaries while ignoring `%` comments,
 * balanced `(...)` literal strings, and `<...>` hex strings per ISO 32000-1 §7.2.
 */
function extractBalancedPdfDictAt(src: string, openIdx: number): { dict: string; endIdx: number } | null {
  if (src[openIdx] !== '<' || src[openIdx + 1] !== '<') return null;
  let depth = 0;
  let inParen = 0;
  let inHexStr = false;

  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (inParen > 0) {
      if (ch === '\\') i++;
      else if (ch === '(') inParen++;
      else if (ch === ')') inParen--;
      continue;
    }
    if (inHexStr) {
      if (ch === '>') inHexStr = false;
      continue;
    }
    if (ch === '%') {
      while (i + 1 < src.length && src[i + 1] !== '\n' && src[i + 1] !== '\r') i++;
      continue;
    }
    if (ch === '(') {
      inParen = 1;
      continue;
    }
    if (ch === '<') {
      if (src[i + 1] === '<') {
        depth++;
        i++;
      } else {
        inHexStr = true;
      }
      continue;
    }
    if (ch === '>' && src[i + 1] === '>' && depth > 0) {
      depth--;
      i++;
      if (depth === 0) {
        return { dict: src.slice(openIdx, i + 1), endIdx: i + 1 };
      }
    }
  }
  return { dict: src.slice(openIdx), endIdx: src.length };
}

function isolateStreamDictionary(rawLatin: string, streamIndex: number): string {
  const prevEndObj = rawLatin.lastIndexOf('endobj', streamIndex);
  const afterPrevObj =
    prevEndObj >= 0 ? rawLatin.slice(prevEndObj + 6, streamIndex) : rawLatin.slice(0, streamIndex);

  let lastDict = '';
  for (let i = 0; i < afterPrevObj.length - 1; i++) {
    const ch = afterPrevObj[i];
    if (ch === '%') {
      while (i + 1 < afterPrevObj.length && afterPrevObj[i + 1] !== '\n' && afterPrevObj[i + 1] !== '\r') {
        i++;
      }
      continue;
    }
    if (ch === '(') {
      let pDepth = 1;
      i++;
      while (i < afterPrevObj.length && pDepth > 0) {
        if (afterPrevObj[i] === '\\') i += 2;
        else {
          if (afterPrevObj[i] === '(') pDepth++;
          else if (afterPrevObj[i] === ')') pDepth--;
          i++;
        }
      }
      i--;
      continue;
    }
    if (ch === '<' && afterPrevObj[i + 1] === '<') {
      const parsed = extractBalancedPdfDictAt(afterPrevObj, i);
      if (parsed) {
        lastDict = parsed.dict;
        i = parsed.endIdx - 1;
      }
    } else if (ch === '<') {
      while (i + 1 < afterPrevObj.length && afterPrevObj[i + 1] !== '>') i++;
    }
  }

  return lastDict || afterPrevObj;
}

function unpackObjStmDictionaries(
  decodedObjStm: string,
  outerDict: string,
  targetObjDicts: Map<number, string>,
): void {
  const nMatch = outerDict.match(/\/N\s+(\d+)/);
  const firstMatch = outerDict.match(/\/First\s+(\d+)/);
  if (!nMatch || !firstMatch) return;
  const count = Number(nMatch[1]);
  const firstOffset = Number(firstMatch[1]);
  if (count <= 0 || firstOffset <= 0 || firstOffset >= decodedObjStm.length) return;

  const headerNums = decodedObjStm
    .slice(0, firstOffset)
    .trim()
    .split(/\s+/)
    .map((t) => Number(t));
  const entries: Array<{ objId: number; absStart: number }> = [];
  for (let idx = 0; idx < count && idx * 2 + 1 < headerNums.length; idx++) {
    const objId = headerNums[idx * 2];
    const relOff = headerNums[idx * 2 + 1];
    if (Number.isFinite(objId) && Number.isFinite(relOff)) {
      entries.push({ objId, absStart: firstOffset + relOff });
    }
  }
  for (let k = 0; k < entries.length; k++) {
    const start = entries[k].absStart;
    const end = k + 1 < entries.length ? entries[k + 1].absStart : decodedObjStm.length;
    if (start >= 0 && end > start) {
      targetObjDicts.set(entries[k].objId, decodedObjStm.slice(start, end));
    }
  }
}

function parseFontInfoFromDict(dict: string): ResolvedFontInfo {
  const tuMatch = dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R\b/);
  const isDescendantCidFont = /\/Subtype\s*\/CIDFontType[02]\b/.test(dict);
  return {
    isTwoByteCid: !isDescendantCidFont && /\/Identity-H\b|\/Subtype\s*\/Type0\b/.test(dict),
    isDescendantCidFont,
    hasStandardAsciiEncoding: /\/(?:WinAnsiEncoding|MacRomanEncoding|StandardEncoding)\b/.test(dict),
    toUnicodeObjId: tuMatch ? Number(tuMatch[1]) : null,
  };
}

function collectFontBindingsFromDict(
  containerDict: string,
  objDictById: Map<number, string>,
  fontInfoByObjId: Map<number, ResolvedFontInfo>,
  outBindings: Map<string, ResolvedFontInfo>,
  visited = new Set<number>(),
): void {
  const resRefMatch = containerDict.match(/\/Resources\s+(\d+)\s+\d+\s+R\b/);
  if (resRefMatch) {
    const resId = Number(resRefMatch[1]);
    if (!visited.has(resId) && objDictById.has(resId)) {
      visited.add(resId);
      collectFontBindingsFromDict(
        objDictById.get(resId)!,
        objDictById,
        fontInfoByObjId,
        outBindings,
        visited,
      );
    }
  }

  const fontIndirectMatch = containerDict.match(/\/Font\s+(\d+)\s+\d+\s+R\b/);
  const fontSubDicts: string[] = [];
  if (fontIndirectMatch) {
    const fDictObj = objDictById.get(Number(fontIndirectMatch[1]));
    if (fDictObj) fontSubDicts.push(fDictObj);
  }

  let searchPos = 0;
  while (searchPos < containerDict.length) {
    const fIdx = containerDict.indexOf('/Font', searchPos);
    if (fIdx < 0) break;
    let after = fIdx + 5;
    if (after < containerDict.length && /[A-Za-z0-9]/.test(containerDict[after])) {
      // Skip `/FontDescriptor`, `/FontFile2`, `/FontBBox`, `/FontName`, etc.
      searchPos = after;
      continue;
    }
    while (after < containerDict.length && /\s/.test(containerDict[after])) after++;
    if (containerDict[after] === '<' && containerDict[after + 1] === '<') {
      const sub = extractBalancedPdfDictAt(containerDict, after);
      if (sub) {
        fontSubDicts.push(sub.dict);
        searchPos = sub.endIdx;
        continue;
      }
    }
    searchPos = after;
  }

  for (const fSub of fontSubDicts) {
    // 1. Indirect font references: `/F1 2 0 R`
    const refRe = /\/([A-Za-z0-9_.+-]+)\s+(\d+)\s+\d+\s+R\b/g;
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(fSub)) !== null) {
      const fName = m[1];
      const fObjId = Number(m[2]);
      const resolved =
        fontInfoByObjId.get(fObjId) ??
        (objDictById.has(fObjId) ? parseFontInfoFromDict(objDictById.get(fObjId)!) : undefined);
      if (resolved) outBindings.set(fName, resolved);
    }
    // 2. Inline font dictionaries: `/F1 << /Type /Font ... /ToUnicode 3 0 R >>`
    const inlineRe = /\/([A-Za-z0-9_.+-]+)\s*<</g;
    while ((m = inlineRe.exec(fSub)) !== null) {
      const openPos = fSub.indexOf('<<', m.index);
      const sub = openPos >= 0 ? extractBalancedPdfDictAt(fSub, openPos) : null;
      if (sub) {
        outBindings.set(m[1], parseFontInfoFromDict(sub.dict));
        inlineRe.lastIndex = sub.endIdx;
      }
    }
  }
}

export interface PdfAirlockInspectionResult {
  scrubbedExtractedText: string;
  redactedSpans: string[];
  redactionCount: number;
  decompressedStreamCount: number;
}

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

  const objDictById = new Map<number, string>();
  const objHeaderRe = /(?:^|[\r\n\s])(\d+)\s+\d+\s+obj\b/g;
  let objMatch: RegExpExecArray | null;
  while ((objMatch = objHeaderRe.exec(rawLatin)) !== null) {
    const id = Number(objMatch[1]);
    const bodyStart = objMatch.index + objMatch[0].length;
    const streamIdx = rawLatin.indexOf('stream', bodyStart);
    const endObjIdx = rawLatin.indexOf('endobj', bodyStart);
    const bound =
      streamIdx >= 0 && (endObjIdx < 0 || streamIdx < endObjIdx)
        ? streamIdx
        : endObjIdx >= 0
          ? endObjIdx
          : Math.min(rawLatin.length, bodyStart + 4096);
    objDictById.set(id, rawLatin.slice(bodyStart, bound));
  }

  const cmapsByObjId = new Map<number, FontCMapInfo>();
  const candidateStreams: Array<{ objId: number | null; dict: string; decodedLatin: string }> = [];
  let hasGlobalIdentityH = /\/Identity-H\b/.test(rawLatin);
  let decompressedStreamCount = 0;

  const streamMarkerRe = /stream(?:\r\n|\n|\r)/g;
  let match: RegExpExecArray | null;
  while ((match = streamMarkerRe.exec(rawLatin)) !== null) {
    const dataStart = match.index + match[0].length;
    const endIdx = rawLatin.indexOf('endstream', dataStart);
    if (endIdx < 0) break;

    const prevEndObj = rawLatin.lastIndexOf('endobj', match.index);
    const headerSlice =
      prevEndObj >= 0 ? rawLatin.slice(prevEndObj + 6, match.index) : rawLatin.slice(0, match.index);
    const ownerObjMatch = headerSlice.match(/(\d+)\s+\d+\s+obj\b/);
    const ownerObjId = ownerObjMatch ? Number(ownerObjMatch[1]) : null;
    const dict = isolateStreamDictionary(rawLatin, match.index);

    if (
      /\/Subtype\s*\/(?:Image|XML)\b|\/Type\s*\/(?:Metadata|XRef|FontDescriptor)\b|\/Length1\b|\/DCTDecode\b|\/JPXDecode\b|\/JBIG2Decode\b|\/CCITTFaxDecode\b/.test(
        dict,
      )
    ) {
      streamMarkerRe.lastIndex = endIdx + 9;
      continue;
    }

    const isObjStm = /\/Type\s*\/ObjStm\b/.test(dict);
    const rawSlice = pdfBytes.subarray(dataStart, endIdx);
    const { decoded, didDecompress } = applyStreamFilters(rawSlice, dict);
    if (didDecompress) decompressedStreamCount++;

    const decodedLatin = uint8ToLatin1(decoded);
    if (isObjStm) {
      if (/\/Encrypt\b/.test(decodedLatin)) {
        throw new PdfAirlockExtractionError(
          'PDF Airlock blocked egress: encrypted PDF object stream cannot be audited locally (Fail-Closed).',
        );
      }
      if (/\/Identity-H\b/.test(decodedLatin)) hasGlobalIdentityH = true;
      unpackObjStmDictionaries(decodedLatin, dict, objDictById);
    } else if (/begincmap\b|beginbfchar\b|beginbfrange\b/.test(decodedLatin)) {
      const cmapInfo = parseToUnicodeCMapInfo(decodedLatin);
      cmapsByObjId.set(ownerObjId ?? -(cmapsByObjId.size + 1), cmapInfo);
    } else {
      candidateStreams.push({ objId: ownerObjId, dict, decodedLatin });
    }

    streamMarkerRe.lastIndex = endIdx + 9;
  }

  // Build Font table & verify every top-level /Type0 (/Identity-H) font has a valid ToUnicode CMap
  const fontInfoByObjId = new Map<number, ResolvedFontInfo>();
  for (const [objId, dict] of objDictById.entries()) {
    if (/\/Type\s*\/Font\b|\/ToUnicode\s+\d+\s+\d+\s+R\b|\/Identity-H\b/.test(dict)) {
      const info = parseFontInfoFromDict(dict);
      fontInfoByObjId.set(objId, info);
      if (
        !info.isDescendantCidFont &&
        info.isTwoByteCid &&
        ((info.toUnicodeObjId !== null && !cmapsByObjId.has(info.toUnicodeObjId)) ||
          (info.toUnicodeObjId === null && cmapsByObjId.size !== 1))
      ) {
        throw new PdfAirlockExtractionError(
          'PDF Airlock blocked egress: /Identity-H CID font lacks mapped ToUnicode CMap (Fail-Closed).',
        );
      }
    }
  }

  if (hasGlobalIdentityH && cmapsByObjId.size === 0) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: /Identity-H CID font lacks ToUnicode CMap (Fail-Closed).',
    );
  }

  // Collect unambiguous global fallback bindings (deleting any font name that collides across scopes!)
  const unambiguousGlobalFonts = new Map<string, ResolvedFontInfo>();
  const collidingFontNames = new Set<string>();
  for (const [, dict] of objDictById.entries()) {
    const localMap = new Map<string, ResolvedFontInfo>();
    collectFontBindingsFromDict(dict, objDictById, fontInfoByObjId, localMap);
    for (const [fName, fInfo] of localMap.entries()) {
      if (collidingFontNames.has(fName)) continue;
      const existing = unambiguousGlobalFonts.get(fName);
      if (
        existing &&
        (existing.toUnicodeObjId !== fInfo.toUnicodeObjId ||
          existing.isTwoByteCid !== fInfo.isTwoByteCid)
      ) {
        collidingFontNames.add(fName);
        unambiguousGlobalFonts.delete(fName);
      } else {
        unambiguousGlobalFonts.set(fName, fInfo);
      }
    }
  }

  const streamFontBindings = new Map<number, Map<string, ResolvedFontInfo>>();
  for (const [, dict] of objDictById.entries()) {
    if (!/\/Type\s*\/Page\b/.test(dict)) continue;
    const pageFonts = new Map<string, ResolvedFontInfo>(unambiguousGlobalFonts);
    // Inherit ancestor `/Pages` `/Resources` up the `/Parent` chain first
    const parentChain: string[] = [];
    let curDict = dict;
    const seenParents = new Set<number>();
    while (true) {
      const pMatch = curDict.match(/\/Parent\s+(\d+)\s+\d+\s+R\b/);
      if (!pMatch) break;
      const pId = Number(pMatch[1]);
      if (seenParents.has(pId) || !objDictById.has(pId)) break;
      seenParents.add(pId);
      const pDict = objDictById.get(pId)!;
      parentChain.unshift(pDict);
      curDict = pDict;
    }
    for (const ancestorDict of parentChain) {
      collectFontBindingsFromDict(ancestorDict, objDictById, fontInfoByObjId, pageFonts);
    }
    collectFontBindingsFromDict(dict, objDictById, fontInfoByObjId, pageFonts);

    const contentsArr = dict.match(/\/Contents\s*\[([\s\S]*?)\]/);
    if (contentsArr) {
      const refRe = /(\d+)\s+\d+\s+R\b/g;
      let rm: RegExpExecArray | null;
      while ((rm = refRe.exec(contentsArr[1])) !== null) {
        streamFontBindings.set(Number(rm[1]), pageFonts);
      }
    } else {
      const singleContent = dict.match(/\/Contents\s+(\d+)\s+\d+\s+R\b/);
      if (singleContent) {
        streamFontBindings.set(Number(singleContent[1]), pageFonts);
      }
    }
  }

  // Isolate Form XObject (`/Subtype /Form`) or self-resourced streams with their own `/Resources` `/Font`!
  for (const cs of candidateStreams) {
    if (cs.objId !== null && (/\/Resources\b/.test(cs.dict) || /\/Font\b/.test(cs.dict))) {
      const ownFonts = new Map<string, ResolvedFontInfo>(
        streamFontBindings.get(cs.objId) ?? unambiguousGlobalFonts,
      );
      collectFontBindingsFromDict(cs.dict, objDictById, fontInfoByObjId, ownFonts);
      streamFontBindings.set(cs.objId, ownFonts);
    }
  }

  // Detect conflicting CMaps for unbound synthetic streams
  let hasConflictingCMaps = false;
  if (cmapsByObjId.size > 1) {
    const seen = new Map<number, string>();
    for (const cmap of cmapsByObjId.values()) {
      for (const [k, v] of cmap.map.entries()) {
        const prev = seen.get(k);
        if (prev !== undefined && prev !== v) {
          hasConflictingCMaps = true;
          break;
        }
        seen.set(k, v);
      }
      if (hasConflictingCMaps) break;
    }
  }

  const decodeState: PdfDecodeState = {
    cmapsByObjId,
    singleFallbackCMap: cmapsByObjId.size === 1 ? Array.from(cmapsByObjId.values())[0] : null,
    hasConflictingCMaps,
    hasGlobalIdentityH,
    sawUnmappedGlyphs: false,
  };

  const extractedSegments: string[] = [];
  for (const cs of candidateStreams) {
    const bindings =
      (cs.objId !== null ? streamFontBindings.get(cs.objId) : undefined) ?? unambiguousGlobalFonts;
    const pageText = extractPageTextOperators(cs.decodedLatin, bindings, decodeState);
    if (pageText) {
      extractedSegments.push(pageText);
    }
  }

  if (decodeState.sawUnmappedGlyphs) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: unmapped subset or 2-byte glyph stream cannot be decoded safely (Fail-Closed).',
    );
  }

  const combinedMultilineText = normalizeAirlockMultiline(extractedSegments.join('\n'));
  const scrubbed = scrubPersonalIdentifiers(combinedMultilineText);
  const collapsedOnce = scrubbed.sanitizedText.replace(/\s+/g, ' ').trim();
  const postCollapseScrub = scrubPersonalIdentifiers(collapsedOnce);
  const normalizedSanitized = postCollapseScrub.sanitizedText;
  const combinedPdfSpans = [...scrubbed.redactedSpans, ...postCollapseScrub.redactedSpans];

  const readableAlphaWords =
    normalizedSanitized
      .replace(/\[[A-Z_]+_REDACTED_ON_DEVICE\]/g, ' ')
      .match(/[A-Za-z]{3,}/g) ?? [];
  if (readableAlphaWords.length < 4) {
    throw new PdfAirlockExtractionError(
      'PDF Airlock blocked egress: scanned image or custom-glyph PDF has no extractable text layer (Fail-Closed).',
    );
  }

  assertZeroPiiEgress(normalizedSanitized, combinedPdfSpans);

  return {
    scrubbedExtractedText: normalizedSanitized.slice(0, 160000),
    redactedSpans: combinedPdfSpans,
    redactionCount: combinedPdfSpans.length,
    decompressedStreamCount,
  };
}

export function assertZeroPiiEgress(outboundPayloadText: string, knownPrivateSpans: string[] = []): void {
  const leaked: string[] = [];
  if (outboundPayloadText.includes('\x00')) {
    leaked.push('NUL_BYTE_OBFUSCATION');
  }
  const decodedPercent = percentDecodeMultiPass(outboundPayloadText);
  const decodedPlus = decodedPercent.includes('+')
    ? decodedPercent.replace(/\S+/g, (tok) =>
        tok.includes('+') && /[=:?&%/]/.test(tok) ? tok.replace(/\+/g, ' ') : tok,
      )
    : decodedPercent;
  const strippedPercent = decodedPercent.replace(INVISIBLE_OBFUSCATION_RE, '');
  const strippedPlus = decodedPlus.replace(INVISIBLE_OBFUSCATION_RE, '');
  const plusReplacedSet = new Set<string>();
  if (decodedPlus !== decodedPercent) plusReplacedSet.add(decodedPlus);
  if (strippedPlus !== strippedPercent) plusReplacedSet.add(strippedPlus);
  const variants = Array.from(
    new Set([outboundPayloadText, decodedPercent, decodedPlus, strippedPercent, strippedPlus]),
  );

  for (const variant of variants) {
    const isPlusVariant = plusReplacedSet.has(variant);
    const plusSource = variant === strippedPlus ? strippedPercent : decodedPercent;
    const normalizedOut = variant.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
    for (const span of knownPrivateSpans) {
      const clean = span
        .replace(INVISIBLE_OBFUSCATION_RE, '')
        .trim()
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\s+/g, ' ');
      if (clean.length >= 4 && normalizedOut.includes(clean)) {
        leaked.push(span);
      }
    }

    for (const item of variant.match(EMAIL_RE) ?? []) {
      const validEmail = trimEmailMatchProseTail(item);
      if (validEmail) {
        leaked.push(validEmail);
      }
    }

    PHONE_RE.lastIndex = 0;
    let phoneHit: RegExpExecArray | null;
    while ((phoneHit = PHONE_RE.exec(variant)) !== null) {
      const item = phoneHit[0];
      if (!isValidPhoneMatch(item)) continue;
      if (isPlusVariant) {
        const origSlice = plusSource.slice(phoneHit.index, phoneHit.index + item.length);
        const beforeCtx = plusSource.slice(Math.max(0, phoneHit.index - 24), phoneHit.index);
        const hasPhonePunct = /[().\-\u2010-\u2014]/.test(origSlice) || origSlice.trimStart().startsWith('+');
        const hasPhoneFieldCue = /(?:phone|tel|mobile|cell|sms|fax|call|contact)\s*[:=]\s*$/i.test(
          beforeCtx,
        );
        // Do not misclassify bare arithmetic sums like `250+500+1000` or `total=250+500+1000` as phone numbers
        if (origSlice.includes('+') && !hasPhonePunct && !hasPhoneFieldCue) {
          continue;
        }
      }
      leaked.push(item);
    }

    for (const re of [SSN_RE, MASKED_CARD_TAIL_RE]) {
      const matches = variant.match(re) ?? [];
      for (const item of matches) {
        leaked.push(item);
      }
    }

    const secretCandidates = variant.match(SECRET_KEY_RE) ?? [];
    for (const cand of secretCandidates) {
      const trimmedKey = trimSecretMatchProseTail(cand);
      if (isValidSecretKeyMatch(trimmedKey)) {
        leaked.push(trimmedKey);
      }
    }

    const numericClusters = variant.match(NUMERIC_CREDENTIAL_CLUSTER_RE) ?? [];
    for (const cluster of numericClusters) {
      const hits = scanNumericClusterForCredentials(cluster);
      for (const hit of hits) {
        leaked.push(hit.raw);
      }
    }
  }

  if (leaked.length > 0) {
    throw new PiiAirlockEgressError(Array.from(new Set(leaked)));
  }
}
