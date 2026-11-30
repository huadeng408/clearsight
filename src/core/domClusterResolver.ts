/**
 * Active Decision Container Resolver & Public Offer Extractor (SPEC-CLEARSIGHT-V2 §2.1).
 *
 * HARD SECURITY INVARIANT (enforced by static CI lint-guard & unit tests):
 * User form input contents are strictly untouchable — only public button/checkbox labels are read.
 */
import type {
  BillingPeriod,
  ControlClusterSnapshot,
  ControlSalienceSnapshot,
  OfferPricingContext,
  WindowUnit,
} from './types.ts';
import { scrubPersonalIdentifiers } from './piiAirlockGuard.ts';
import {
  computeEffectiveControlContrast,
  isVisuallySuppressedControl,
  type StyleLayerInput,
} from './wcagSalienceEngine.ts';

const EXCLUDED_ANCESTOR_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE', 'SCRIPT', 'STYLE']);
const OFFER_SIGNAL_RE =
  /(\$|€|£|¥|\busd\b|\btrial\b|\bmonth\b|\byear\b|\bannual\b|\bsubscribe\b|\bcancel\b|\bfree\b|\bprotect\b)/i;
const TERMS_LINK_RE =
  /\b(subscription|cancellation|billing|refund|renewal|tariff|terms|conditions|policy)\b/i;
const FOOTER_CONTRACT_TERMS_RE =
  /\b(subscription\s+terms|cancellation|billing\s+terms|refund\s+policy|renewal\s+terms|tariff|master\s+(?:subscription|services)\s+agreement|terms\s+of\s+(?:service|use|sale|purchase)|terms\s*(?:&|and)\s*conditions|\bmsa\b)\b/i;
const FOOTER_NON_CONTRACT_NOISE_RE =
  /\b(privacy|cookies?|gdpr|ccpa|security|accessibility|acceptable\s+use|dmca|trademark|copyright|careers|status)\b/i;
const COOKIE_CONSENT_NOISE_RE =
  /\b(cookies?|gdpr|ccpa|consent\s+preferences|privacy\s+preferences|tracking\s+technologies)\b/i;
const SUPPORT_CHAT_NOISE_RE =
  /\b(live\s+chat|chat\s+with\s+us|customer\s+support|help\s+center|questions\s+about)\b/i;

function isDirectEditableHost(el: HTMLElement): boolean {
  const attr = el.getAttribute?.('contenteditable');
  if (attr !== null && attr !== undefined) {
    const norm = attr.trim().toLowerCase();
    if (norm === 'false') return false;
    return norm === '' || norm === 'true' || norm === 'plaintext-only';
  }
  return (el as HTMLElement & { isContentEditable?: boolean }).isContentEditable === true;
}

function hasEditableHostAncestor(el: HTMLElement, stopAt?: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur) {
    if (isDirectEditableHost(cur)) return true;
    if (cur === stopAt) break;
    cur = cur.parentElement;
  }
  return false;
}

function isPrivateUserFieldNode(el: HTMLElement, stopAt?: HTMLElement): boolean {
  if (hasEditableHostAncestor(el, stopAt)) return true;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputKind = (el.getAttribute?.('type') || 'text').toLowerCase();
    return !['checkbox', 'radio', 'submit', 'button'].includes(inputKind);
  }
  return false;
}

function hasDataTermsBodyAttr(node: HTMLElement): boolean {
  const val = node.getAttribute?.('data-terms-body');
  return val !== null && val !== undefined;
}

function normalizeExtractedText(raw: string, preserveNewlines: boolean): string {
  if (!preserveNewlines) {
    return raw.replace(/\s+/g, ' ').trim();
  }
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractPublicTextWithoutPrivateDescendants(
  el: HTMLElement,
  preserveNewlines = false,
): string {
  if (isPrivateUserFieldNode(el) || el.getAttribute?.('data-cs-ignore') === 'true') return '';
  const needsFilteredWalk =
    typeof el.querySelectorAll === 'function'
      ? Array.from(
          el.querySelectorAll<HTMLElement>(
            'input, textarea, select, [contenteditable], [contenteditable="true"], [data-cs-ignore="true"], [data-terms-body], nav, header, footer, aside, script, style',
          ),
        ).some(
          (n) =>
            isPrivateUserFieldNode(n) ||
            n.getAttribute?.('data-cs-ignore') === 'true' ||
            (n !== el && hasDataTermsBodyAttr(n)) ||
            EXCLUDED_ANCESTOR_TAGS.has((n.tagName || '').toUpperCase()),
        )
      : false;

  if (!needsFilteredWalk) {
    const rawDirect = preserveNewlines
      ? el.textContent || el.innerText || ''
      : el.innerText || el.textContent || '';
    const directText = normalizeExtractedText(rawDirect, preserveNewlines);
    if (directText.length > 0) {
      return directText;
    }
  }

  const chunks: string[] = [];
  const walk = (node: HTMLElement) => {
    if (
      isPrivateUserFieldNode(node) ||
      node.getAttribute?.('data-cs-ignore') === 'true' ||
      (node !== el && hasDataTermsBodyAttr(node)) ||
      EXCLUDED_ANCESTOR_TAGS.has((node.tagName || '').toUpperCase())
    ) {
      return;
    }
    const rawChildNodes = (node as unknown as { childNodes?: ArrayLike<Node> }).childNodes;
    if (rawChildNodes && rawChildNodes.length > 0) {
      for (let i = 0; i < rawChildNodes.length; i++) {
        const child = rawChildNodes[i];
        if (child.nodeType === 3) {
          if (child.textContent) chunks.push(child.textContent);
        } else if (child.nodeType === 1) {
          walk(child as HTMLElement);
        }
      }
      return;
    }
    const elemKids = node.children ? Array.from(node.children) : [];
    if (elemKids.length > 0) {
      for (const kid of elemKids) {
        walk(kid as HTMLElement);
      }
    } else {
      const leafTxt = preserveNewlines
        ? node.textContent || node.innerText || ''
        : node.innerText || node.textContent || '';
      if (leafTxt) chunks.push(leafTxt);
    }
  };

  walk(el);
  return normalizeExtractedText(chunks.join(preserveNewlines ? '\n' : ' '), preserveNewlines);
}

function safeSliceSanitizedLabel(raw: string, maxLen = 140): string {
  const bounded = raw.slice(0, 2000);
  const sanitized = scrubPersonalIdentifiers(bounded).sanitizedText;
  if (sanitized.length <= maxLen) return sanitized;
  const openBracket = sanitized.lastIndexOf('[', maxLen);
  if (openBracket >= 0) {
    const closeBracket = sanitized.indexOf(']', openBracket);
    if (
      closeBracket >= maxLen &&
      /^\[\w+_REDACTED_ON_DEVICE\]$/.test(sanitized.slice(openBracket, closeBracket + 1))
    ) {
      return sanitized.slice(0, openBracket).trimEnd();
    }
  }
  return sanitized.slice(0, maxLen).trimEnd();
}

function getCleanVisibleLabel(el: HTMLElement): string {
  if (isPrivateUserFieldNode(el)) return '';
  const aria = el.getAttribute('aria-label')?.trim();
  const txt = extractPublicTextWithoutPrivateDescendants(el);
  const chosen = txt || aria || el.getAttribute('title')?.trim() || '';
  return safeSliceSanitizedLabel(chosen, 140);
}

function resolveCheckboxLabelText(el: HTMLElement, container: HTMLElement): string {
  const directAria = el.getAttribute('aria-label')?.trim();
  if (directAria) return safeSliceSanitizedLabel(directAria, 140);

  const checkId = (el.id || el.getAttribute('id') || '').trim();
  if (checkId) {
    const explicitLabel = Array.from(container.querySelectorAll<HTMLElement>('label')).find(
      (lbl) => lbl.getAttribute('for') === checkId,
    );
    if (explicitLabel) {
      const txt = getCleanVisibleLabel(explicitLabel);
      if (txt) return txt;
    }
  }

  const wrappingLabel = el.closest('label');
  if (wrappingLabel) {
    const txt = getCleanVisibleLabel(wrappingLabel);
    if (txt) return txt;
  }

  const siblings = el.parentElement?.children ? Array.from(el.parentElement.children) : [];
  const selfIdx = siblings.indexOf(el);
  if (selfIdx >= 0 && selfIdx + 1 < siblings.length) {
    const nextSib = siblings[selfIdx + 1] as HTMLElement;
    const sibTag = (nextSib.tagName || '').toUpperCase();
    const sibFor = nextSib.getAttribute?.('for')?.trim();
    const wrapsOwnControl =
      typeof nextSib.querySelectorAll === 'function' &&
      nextSib.querySelectorAll('input, button, select, textarea').length > 0;
    if (
      (sibTag === 'SPAN' || (sibTag === 'LABEL' && (!sibFor || sibFor === checkId))) &&
      !wrapsOwnControl &&
      !isPrivateUserFieldNode(nextSib)
    ) {
      const txt = getCleanVisibleLabel(nextSib);
      if (txt) return txt;
    }
  }

  return 'Optional add-on';
}

function getComputedStyleSafe(el: HTMLElement): CSSStyleDeclaration {
  const view = el.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
  if (view && typeof view.getComputedStyle === 'function') {
    return view.getComputedStyle(el);
  }
  return el.style;
}

function isElementVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return false;
  const st = getComputedStyleSafe(el);
  const op = st.opacity === '' || st.opacity === undefined ? 1 : Number(st.opacity);
  return st.display !== 'none' && st.visibility !== 'hidden' && op > 0.02;
}

function collectStyleChain(el: HTMLElement): StyleLayerInput[] {
  const chain: StyleLayerInput[] = [];
  let cur: HTMLElement | null = el;
  let guard = 0;
  while (cur && guard++ < 18) {
    const cs = getComputedStyleSafe(cur);
    chain.push({
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      backgroundImage: cs.backgroundImage,
      opacity: cs.opacity,
    });
    cur = cur.parentElement;
  }
  return chain;
}

function hasExcludedAncestor(el: HTMLElement, stopAt?: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur && cur !== stopAt) {
    if (EXCLUDED_ANCESTOR_TAGS.has(cur.tagName)) return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Extracts structured public pricing context from visible offer copy (zero user PII).
 */
export function extractOfferPricingFromCopy(
  publicCopy: string,
  options?: { checkedCheckboxCopy?: string },
): OfferPricingContext {
  const clean = publicCopy.replace(/\s+/g, ' ');
  const currencyMap: Record<string, { code: string; sym: string }> = {
    $: { code: 'USD', sym: '$' },
    '€': { code: 'EUR', sym: '€' },
    '£': { code: 'GBP', sym: '£' },
    '¥': { code: 'JPY', sym: '¥' },
  };
  const symMatch = clean.match(/[$€£¥]/);
  const curr = symMatch ? currencyMap[symMatch[0]] : { code: 'USD', sym: '$' };

  let trialDuration = 0;
  let windowUnit: WindowUnit = 'days';
  const dayMatch =
    clean.match(
      /(\d{1,3})\s*[- ]?\s*day\s+(?:free\s+|intro(?:ductory)?\s+|workspace\s+)?(?:trial|access|offer|evaluation)/i,
    ) ??
    clean.match(/\b(?:free|trial)\s+for\s+(\d{1,3})\s+days?\b/i) ??
    clean.match(/\b(\d{1,3})\s+days?\s+free\b/i);
  const hourMatch = clean.match(/(\d{1,2})\s*[- ]?\s*(?:hour|h)\s+(?:full[- ]refund|dot|free\s+cancel|window)/i);
  if (dayMatch) {
    trialDuration = Math.max(1, Number(dayMatch[1]));
  } else if (hourMatch) {
    trialDuration = Math.max(1, Number(hourMatch[1]));
    windowUnit = 'hours';
  }

  const parsePriceAmount = (raw: string): number => Number(raw.replace(/,/g, ''));
  const currPrefix = '(?:(?:\\busd|\\bus|\\beur|\\bgbp|\\bcad|\\baud|\\bjpy)\\s*)?[$€£¥]\\s*';
  const priceToken = '((?:\\d{1,3}(?:,\\d{3}){1,4}|\\d{1,9})(?:\\.\\d{1,2})?)(?!,\\d|\\.\\d|\\d)';
  const currSuffix = '(?:\\s*(?:usd|us|eur|gbp|cad|aud|jpy)\\b)?';
  const seatUnitOpt = '(?:(?:user|seat|member|license)\\s*(?:\\/\\s*|\\s+per\\s+))?';
  const recurringCadenceTailSrc = `(?:(?:\\/\\s*|\\s+per\\s+)${seatUnitOpt}(mo(?:nth)?|yr|year|wk|week|qtr|quarter)|\\s+billed\\s+(monthly|annually|yearly|quarterly|weekly))\\b`;

  let recurringPrice = 0;
  let billingPeriod: BillingPeriod = 'month';
  const recMatch = clean.match(
    new RegExp(`${currPrefix}${priceToken}${currSuffix}\\s*${recurringCadenceTailSrc}`, 'i'),
  );
  if (recMatch) {
    recurringPrice = parsePriceAmount(recMatch[1]);
    const unit = (recMatch[2] || recMatch[3] || 'month').toLowerCase();
    billingPeriod =
      unit.startsWith('y') || unit.startsWith('ann')
        ? 'year'
        : unit.startsWith('q')
          ? 'quarter'
          : unit.startsWith('w')
            ? 'week'
            : 'month';
  }

  let introPrice = 0;
  const introMatch = clean.match(
    new RegExp(
      `(?:for\\s+|pay\\s+|charged\\s+|billed\\s+|intro(?:ductory)?[^$€£¥]{0,24}|start[^$€£¥]{0,36})${currPrefix}${priceToken}${currSuffix}`,
      'i',
    ),
  );
  if (introMatch) {
    const parsedIntro = parsePriceAmount(introMatch[1]);
    const afterIntro = clean.slice((introMatch.index ?? 0) + introMatch[0].length);
    const isRecurringToken = new RegExp(`^\\s*${recurringCadenceTailSrc}`, 'i').test(afterIntro);
    if (
      !isRecurringToken &&
      (recurringPrice === 0 ||
        parsedIntro < recurringPrice ||
        /\b(?:today|intro|upfront)\b/i.test(afterIntro.slice(0, 16)))
    ) {
      introPrice = parsedIntro;
    }
  } else if (/\bfree\s+trial\b/i.test(clean)) {
    introPrice = 0;
  }

  let precheckedAddonPrice = 0;
  const addonRe = new RegExp(`\\+\\s*${currPrefix}${priceToken}${currSuffix}`, 'gi');
  if (options && options.checkedCheckboxCopy !== undefined) {
    const checkedClean = options.checkedCheckboxCopy.replace(/\s+/g, ' ');
    let mAddon: RegExpExecArray | null;
    while ((mAddon = addonRe.exec(checkedClean)) !== null) {
      precheckedAddonPrice = Number(
        (precheckedAddonPrice + parsePriceAmount(mAddon[1])).toFixed(2),
      );
    }
  } else {
    const preselectedCueRe =
      /\b(?:uncheck|deselect|keep\s+selected|pre[- ]?selected|opt\s*out|retain|unless\s+you|checked)\b/i;
    const inlineCadenceBundleRe =
      /(?:\/\s*|\bper\s+)(?:user\/|seat\/)?(?:mo(?:nth)?|yr|year|wk|week|qtr|quarter)\b[^|()]{0,28}\+/i;
    const segments = clean.split('|');
    let chosenSegmentMatch: number | null = null;
    let cadenceBundleMatch: number | null = null;
    for (const seg of segments) {
      addonRe.lastIndex = 0;
      const segMatch = addonRe.exec(seg);
      if (!segMatch) continue;
      const amt = parsePriceAmount(segMatch[1]);
      if (chosenSegmentMatch === null && preselectedCueRe.test(seg)) {
        chosenSegmentMatch = amt;
      } else if (cadenceBundleMatch === null && inlineCadenceBundleRe.test(seg)) {
        cadenceBundleMatch = amt;
      }
    }
    precheckedAddonPrice = chosenSegmentMatch ?? cadenceBundleMatch ?? 0;
  }

  let seats = 1;
  const seatMatch = clean.match(
    /(?:min(?:imum)?\s+(\d{1,3}(?:,\d{3}){0,3}|\d{1,7})\s+seats?|(?<![\d,])(\d{1,3}(?:,\d{3}){0,3}|\d{1,7})[- ]seat\s+minimum)/i,
  );
  if (seatMatch) {
    seats = Math.max(1, parsePriceAmount(seatMatch[1] || seatMatch[2]));
  }

  return {
    currency: curr.code,
    currencySymbol: curr.sym,
    introPrice,
    trialDuration: trialDuration || 14,
    windowUnit,
    recurringPrice,
    billingPeriod,
    precheckedAddonPrice,
    seats,
  };
}

function isSelectableNodeInScope(node: HTMLElement, scope: HTMLElement): boolean {
  return (
    !hasExcludedAncestor(node, scope) &&
    !isPrivateUserFieldNode(node, scope) &&
    !node.closest('[data-cs-ignore="true"]')
  );
}

function getEligibleInteractiveControls(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>('button, a[href], input[type="checkbox"], [role="button"]'),
  ).filter((el) => isSelectableNodeInScope(el, container) && isElementVisible(el));
}

interface CandidateEvalResult {
  score: number;
  area: number;
  width: number;
  height: number;
  hasHeading: boolean;
  hasCheckbox: boolean;
  buttonCount: number;
  hasCorePrice: boolean;
}

function isStrictAncestor(ancestor: HTMLElement, descendant: HTMLElement): boolean {
  let cur: HTMLElement | null = descendant.parentElement;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentElement;
  }
  return false;
}

function evaluateCheckoutCandidate(el: HTMLElement): CandidateEvalResult | null {
  if (
    el.id === 'clearsight-top-layer' ||
    el.closest?.('[data-cs-ignore="true"]') ||
    hasExcludedAncestor(el) ||
    isPrivateUserFieldNode(el) ||
    !isElementVisible(el)
  ) {
    return null;
  }

  const ctrls = getEligibleInteractiveControls(el);
  if (ctrls.length < 2 || ctrls.length > 12) return null;

  const publicText = extractPublicTextWithoutPrivateDescendants(el).slice(0, 4000);
  if (!OFFER_SIGNAL_RE.test(publicText)) return null;

  const pricing = extractOfferPricingFromCopy(publicText);
  const hasCorePrice =
    pricing.recurringPrice > 0 || pricing.introPrice > 0 || pricing.precheckedAddonPrice > 0;
  const hasMonetaryPrice = hasCorePrice || /[$€£¥]\s*\d/.test(publicText);
  if (COOKIE_CONSENT_NOISE_RE.test(publicText) && !hasMonetaryPrice) {
    return null;
  }

  const hasHeading = Array.from(el.querySelectorAll<HTMLElement>('h1, h2, h3, [role="heading"]')).some(
    (n) => isSelectableNodeInScope(n, el),
  );
  const hasLeadCopy = Array.from(el.querySelectorAll<HTMLElement>('p')).some((n) =>
    isSelectableNodeInScope(n, el),
  );
  const hasCheckbox = ctrls.some((c) => c.tagName.toUpperCase() === 'INPUT');
  const buttonCount = ctrls.filter((c) => {
    const tag = c.tagName.toUpperCase();
    return tag !== 'INPUT' && tag !== 'A';
  }).length;
  const hasTermsLink = ctrls.some(
    (c) => c.tagName.toUpperCase() === 'A' && TERMS_LINK_RE.test(getCleanVisibleLabel(c)),
  );
  const hasInlineTerms =
    Array.from(el.querySelectorAll<HTMLElement>('[data-terms-body], .fine-print-drawer')).some((n) =>
      isSelectableNodeInScope(n, el),
    ) ||
    Array.from(el.querySelectorAll<HTMLElement>('details')).some(
      (n) =>
        isSelectableNodeInScope(n, el) &&
        TERMS_LINK_RE.test(extractPublicTextWithoutPrivateDescendants(n)),
    );

  if (!hasMonetaryPrice && !hasTermsLink && !hasInlineTerms) {
    return null;
  }
  if (
    SUPPORT_CHAT_NOISE_RE.test(publicText) &&
    pricing.recurringPrice === 0 &&
    !hasCheckbox &&
    !hasTermsLink &&
    !hasInlineTerms
  ) {
    return null;
  }

  let score = 0;
  if (pricing.recurringPrice > 0) score += 4;
  if (pricing.introPrice > 0 || pricing.precheckedAddonPrice > 0) score += 2;
  if (hasCheckbox) score += 3;
  if (hasHeading) score += 2;
  if (hasLeadCopy) score += 1;
  score += buttonCount >= 2 ? 2 : buttonCount === 1 ? 1 : 0;
  if (hasTermsLink || hasInlineTerms) score += 2;

  const rect = el.getBoundingClientRect();
  return {
    score,
    area: rect.width * rect.height,
    width: rect.width,
    height: rect.height,
    hasHeading,
    hasCheckbox,
    buttonCount,
    hasCorePrice: hasMonetaryPrice,
  };
}

function pruneBloatedAncestorWrappers<T extends { el: HTMLElement; evalRes: CandidateEvalResult }>(
  items: T[],
): T[] {
  return items.filter(
    (outer) =>
      !items.some(
        (inner) =>
          inner.el !== outer.el &&
          isStrictAncestor(outer.el, inner.el) &&
          inner.evalRes.hasHeading &&
          inner.evalRes.buttonCount >= 2 &&
          inner.evalRes.hasCorePrice &&
          inner.evalRes.hasCheckbox === outer.evalRes.hasCheckbox &&
          outer.evalRes.area > inner.evalRes.area * 1.8,
      ),
  );
}

/**
 * Resolves the highest-priority active subscription/checkout container on a live DOM document.
 */
export function resolveActiveDecisionContainer(doc: Document = document): HTMLElement | null {
  // Priority 1a: Open native <dialog>, [role="dialog"], or [aria-modal="true"] with verified offer signals
  const dialogs = pruneBloatedAncestorWrappers(
    Array.from(doc.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"], [aria-modal="true"]'))
      .map((el, idx) => ({ el, idx, evalRes: evaluateCheckoutCandidate(el) }))
      .filter((item): item is { el: HTMLElement; idx: number; evalRes: CandidateEvalResult } =>
        Boolean(item.evalRes && item.evalRes.height >= 120 && item.evalRes.width >= 220),
      ),
  ).sort(
    (a, b) =>
      b.evalRes.score - a.evalRes.score ||
      a.evalRes.area - b.evalRes.area ||
      b.idx - a.idx,
  );

  if (dialogs.length > 0) {
    return dialogs[0].el;
  }

  // Priority 1b: Centered high-z-index modal container (SPEC-CLEARSIGHT-V2 §2.1) with verified offer signals
  const allBlocks = Array.from(doc.querySelectorAll<HTMLElement>('div, section, form, article'));
  const highZModals = pruneBloatedAncestorWrappers(
    allBlocks
      .map((el) => {
        const cs = getComputedStyleSafe(el);
        const pos = cs.position;
        const z = Number(cs.zIndex);
        if ((pos !== 'fixed' && pos !== 'absolute') || !Number.isFinite(z) || z < 20) return null;
        const evalRes = evaluateCheckoutCandidate(el);
        return evalRes && evalRes.height >= 120 && evalRes.width >= 220 ? { el, z, evalRes } : null;
      })
      .filter((item): item is { el: HTMLElement; z: number; evalRes: CandidateEvalResult } =>
        Boolean(item),
      ),
  ).sort(
    (a, b) =>
      b.evalRes.score - a.evalRes.score ||
      b.z - a.z ||
      a.evalRes.area - b.evalRes.area,
  );

  if (highZModals.length > 0) {
    return highZModals[0].el;
  }

  // Priority 2: Most complete checkout/subscription card, pruning bloated page wrappers & tie-breaking by tightest area
  const candidates = pruneBloatedAncestorWrappers(
    allBlocks
      .map((el) => {
        const evalRes = evaluateCheckoutCandidate(el);
        return evalRes ? { el, evalRes } : null;
      })
      .filter((item): item is { el: HTMLElement; evalRes: CandidateEvalResult } => Boolean(item)),
  ).sort((a, b) => b.evalRes.score - a.evalRes.score || a.evalRes.area - b.evalRes.area);

  return candidates[0]?.el ?? doc.body;
}

/**
 * Captures a zero-PII ControlClusterSnapshot from a target container element
 * and tags candidate elements with `data-cs-id` for surgical non-destructive highlighting.
 */
export function scanDecisionCluster(container: HTMLElement): ControlClusterSnapshot {
  const rawTransientAttrs: string[] = [];
  let anc: HTMLElement | null = container;
  while (anc) {
    const attrVal = anc.getAttribute?.('data-cs-transient-classes');
    if (attrVal) rawTransientAttrs.push(attrVal);
    anc = anc.parentElement;
  }
  if (typeof container.querySelectorAll === 'function') {
    container.querySelectorAll<HTMLElement>('[data-cs-transient-classes]').forEach((el) => {
      if (el.closest?.('[data-cs-ignore="true"]')) return;
      const attrVal = el.getAttribute?.('data-cs-transient-classes');
      if (attrVal) rawTransientAttrs.push(attrVal);
    });
  }
  const transientClasses = Array.from(
    new Set(
      rawTransientAttrs
        .join(' ')
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(t)),
    ),
  );
  const suspendedClasses: Array<{ el: HTMLElement; cls: string }> = [];
  const prevTransitions = new Map<HTMLElement, string>();

  try {
    if (transientClasses.length > 0 && typeof container.querySelectorAll === 'function') {
      for (const cls of transientClasses) {
        container.querySelectorAll<HTMLElement>(`.${cls}`).forEach((el) => {
          if (el.classList?.contains(cls)) {
            if (!prevTransitions.has(el) && el.style) {
              prevTransitions.set(el, el.style.transition ?? '');
              el.style.transition = 'none';
            }
            el.classList.remove(cls);
            suspendedClasses.push({ el, cls });
          }
        });
      }
    }
    const headingEl = Array.from(
      container.querySelectorAll<HTMLElement>('h1, h2, h3, [role="heading"]'),
    ).find((n) => isSelectableNodeInScope(n, container));
    const containerHeading = headingEl ? getCleanVisibleLabel(headingEl) : 'Subscription Offer';

    const pEl = Array.from(container.querySelectorAll<HTMLElement>('p')).find((n) =>
      isSelectableNodeInScope(n, container),
    );
    const containerLeadCopy = pEl ? getCleanVisibleLabel(pEl) : '';

    const privateInputs = Array.from(
      container.querySelectorAll<HTMLElement>(
        'input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable], [contenteditable="true"]',
      ),
    ).filter((el) => {
      const tag = (el.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isDirectEditableHost(el);
    });
    const protectedPrivateFieldCount = privateInputs.length;

    const rawInteractive = getEligibleInteractiveControls(container);

    let maxButtonArea = 1;
    const measuredRects = new Map<HTMLElement, DOMRect>();
    for (const el of rawInteractive) {
      const r = el.getBoundingClientRect();
      measuredRects.set(el, r);
      if (el.tagName.toUpperCase() !== 'INPUT') {
        const area = r.width * r.height;
        if (area > maxButtonArea) maxButtonArea = area;
      }
    }

    const controls: ControlSalienceSnapshot[] = [];
    let discoveredTermsUrl: string | null = null;
    let discoveredTermsLabel: string | null = null;

    rawInteractive.slice(0, 10).forEach((el, idx) => {
      const controlId = `cs_ctrl_${idx}`;
      el.setAttribute('data-cs-id', controlId);

      const isCheck =
        el.tagName.toUpperCase() === 'INPUT' &&
        (el.getAttribute('type') || '').toLowerCase() === 'checkbox';

      if (isCheck) {
        const labelText = resolveCheckboxLabelText(el, container);
        const rect = measuredRects.get(el)!;
        const checkedProp = Boolean((el as HTMLInputElement).checked);
        controls.push({
          controlId,
          role: 'checkbox',
          visibleText: labelText,
          widthPx: Math.round(rect.width),
          heightPx: Math.round(rect.height),
          areaRatioVsLargest: 0.05,
          effectiveAlpha: 1,
          wcagContrastMin: 10,
          hasGradientBg: false,
          defaultChecked: checkedProp,
          visuallySuppressed: false,
        });
        return;
      }

      const visibleText = getCleanVisibleLabel(el);
      if (!visibleText) return;

      const hrefAttr = el.getAttribute('href');
      if (el.tagName.toUpperCase() === 'A' && hrefAttr && TERMS_LINK_RE.test(visibleText)) {
        discoveredTermsUrl = (el as HTMLAnchorElement).href || hrefAttr;
        discoveredTermsLabel = visibleText;
      }

      const rect = measuredRects.get(el)!;
      const areaRatio = Number(((rect.width * rect.height) / maxButtonArea).toFixed(3));
      const optical = computeEffectiveControlContrast(collectStyleChain(el));
      const suppressed = isVisuallySuppressedControl({
        wcagContrastMin: optical.wcagContrastMin,
        effectiveAlpha: optical.effectiveAlpha,
        areaRatioVsLargest: areaRatio,
        visibleText,
      });

      controls.push({
        controlId,
        role: el.tagName.toUpperCase() === 'A' ? 'link' : 'button',
        visibleText,
        widthPx: Math.round(rect.width),
        heightPx: Math.round(rect.height),
        areaRatioVsLargest: areaRatio,
        effectiveAlpha: optical.effectiveAlpha,
        wcagContrastMin: optical.wcagContrastMin,
        hasGradientBg: optical.hasGradientBg,
        visuallySuppressed: suppressed,
      });
    });

    const inlineTermsNode = Array.from(
      container.querySelectorAll<HTMLElement>('[data-terms-body], details, .fine-print-drawer'),
    ).find((n) => !isPrivateUserFieldNode(n, container) && !n.closest('[data-cs-ignore="true"]'));
    const inlineTermsText = inlineTermsNode
      ? extractPublicTextWithoutPrivateDescendants(inlineTermsNode, true).slice(0, 160000)
      : null;

    const combinedPublicCopy = [
      containerHeading,
      containerLeadCopy,
      ...controls.map((c) => c.visibleText),
    ].join(' | ');
    const checkedCheckboxCopy = controls
      .filter((c) => c.role === 'checkbox' && c.defaultChecked)
      .map((c) => c.visibleText)
      .join(' | ');

    const extractedOffer = extractOfferPricingFromCopy(combinedPublicCopy, { checkedCheckboxCopy });
    const hasContainerPricingCue =
      extractedOffer.recurringPrice > 0 ||
      extractedOffer.introPrice > 0 ||
      extractedOffer.precheckedAddonPrice > 0 ||
      /\b(trial|subscribe|subscription|billed)\b/i.test(combinedPublicCopy);

    if (!discoveredTermsUrl && hasContainerPricingCue) {
      const docRoot =
        container.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
      if (docRoot && typeof docRoot.querySelectorAll === 'function') {
        const footers = Array.from(
          docRoot.querySelectorAll<HTMLElement>('footer, [role="contentinfo"]'),
        );
        for (const footerEl of footers) {
          if (footerEl.closest?.('[data-cs-ignore="true"]')) continue;
          const links =
            typeof footerEl.querySelectorAll === 'function'
              ? Array.from(footerEl.querySelectorAll<HTMLElement>('a[href]'))
              : [];
          for (const linkEl of links) {
            if (isPrivateUserFieldNode(linkEl, footerEl)) continue;
            const linkLabel = getCleanVisibleLabel(linkEl);
            const hrefRaw = linkEl.getAttribute('href');
            if (
              linkLabel &&
              hrefRaw &&
              FOOTER_CONTRACT_TERMS_RE.test(linkLabel) &&
              !FOOTER_NON_CONTRACT_NOISE_RE.test(linkLabel)
            ) {
              discoveredTermsUrl = (linkEl as HTMLAnchorElement).href || hrefRaw;
              discoveredTermsLabel = linkLabel;
              break;
            }
          }
          if (discoveredTermsUrl) break;
        }
      }
    }

    const hasOfferSignals =
      OFFER_SIGNAL_RE.test(combinedPublicCopy) &&
      (extractedOffer.recurringPrice > 0 || Boolean(inlineTermsText) || Boolean(discoveredTermsUrl));

    return {
      containerHeading,
      containerLeadCopy,
      protectedPrivateFieldCount,
      hasOfferSignals,
      controls,
      discoveredTermsUrl,
      discoveredTermsLabel,
      inlineTermsText,
      extractedOffer,
    };
  } finally {
    for (const item of suspendedClasses) {
      item.el.classList?.add(item.cls);
    }
    for (const [el, prev] of prevTransitions.entries()) {
      if (el.style) el.style.transition = prev;
    }
  }
}
