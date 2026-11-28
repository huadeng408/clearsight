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

function extractPublicTextWithoutPrivateDescendants(el: HTMLElement): string {
  if (isPrivateUserFieldNode(el)) return '';
  const maybePrivate =
    typeof el.querySelectorAll === 'function'
      ? Array.from(
          el.querySelectorAll<HTMLElement>(
            'input, textarea, select, [contenteditable], [contenteditable="true"]',
          ),
        ).some((n) => isPrivateUserFieldNode(n))
      : false;

  if (!maybePrivate) {
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  const chunks: string[] = [];
  const walk = (node: HTMLElement) => {
    if (isPrivateUserFieldNode(node) || EXCLUDED_ANCESTOR_TAGS.has((node.tagName || '').toUpperCase())) {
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
      const leafTxt = node.innerText || node.textContent || '';
      if (leafTxt) chunks.push(leafTxt);
    }
  };

  walk(el);
  return chunks.join(' ').replace(/\s+/g, ' ').trim();
}

function getCleanVisibleLabel(el: HTMLElement): string {
  if (isPrivateUserFieldNode(el)) return '';
  const aria = el.getAttribute('aria-label')?.trim();
  const txt = extractPublicTextWithoutPrivateDescendants(el);
  const chosen = txt || aria || el.getAttribute('title')?.trim() || '';
  return chosen.slice(0, 140);
}

function resolveCheckboxLabelText(el: HTMLElement, container: HTMLElement): string {
  const directAria = el.getAttribute('aria-label')?.trim();
  if (directAria) return directAria.slice(0, 140);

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
export function extractOfferPricingFromCopy(publicCopy: string): OfferPricingContext {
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
  const dayMatch = clean.match(
    /(\d{1,3})\s*[- ]?\s*day\s+(?:free\s+|intro(?:ductory)?\s+)?(?:trial|access|offer)/i,
  );
  const hourMatch = clean.match(/(\d{1,2})\s*[- ]?\s*(?:hour|h)\s+(?:full[- ]refund|dot|free\s+cancel|window)/i);
  if (dayMatch) {
    trialDuration = Math.max(1, Number(dayMatch[1]));
  } else if (hourMatch) {
    trialDuration = Math.max(1, Number(hourMatch[1]));
    windowUnit = 'hours';
  }

  let recurringPrice = 0;
  let billingPeriod: BillingPeriod = 'month';
  const recMatch = clean.match(
    /(?:us)?[$€£¥]\s*(\d+(?:\.\d{1,2})?)\s*(?:\/\s*|\s+per\s+)(?:user\/|seat\/)?(mo(?:nth)?|yr|year|wk|week|qtr|quarter)/i,
  );
  if (recMatch) {
    recurringPrice = Number(recMatch[1]);
    const unit = recMatch[2].toLowerCase();
    billingPeriod = unit.startsWith('y')
      ? 'year'
      : unit.startsWith('q')
        ? 'quarter'
        : unit.startsWith('w')
          ? 'week'
          : 'month';
  }

  let introPrice = 0;
  const introMatch = clean.match(
    /(?:for\s+|pay\s+|charged\s+|billed\s+|intro(?:ductory)?[^$€£¥]{0,24}|start[^$€£¥]{0,36})(?:us)?[$€£¥]\s*(\d+(?:\.\d{1,2})?)(?:\s+today|\s+intro|\b)/i,
  );
  if (introMatch && (recurringPrice === 0 || Number(introMatch[1]) < recurringPrice)) {
    introPrice = Number(introMatch[1]);
  } else if (/\bfree\s+trial\b/i.test(clean)) {
    introPrice = 0;
  }

  let precheckedAddonPrice = 0;
  const addonMatch = clean.match(/\+\s*[$€£¥]\s*(\d+(?:\.\d{1,2})?)/);
  if (addonMatch) {
    precheckedAddonPrice = Number(addonMatch[1]);
  }

  let seats = 1;
  const seatMatch = clean.match(/(?:min(?:imum)?\s+(\d+)\s+seats?|(\d+)[- ]seat\s+minimum)/i);
  if (seatMatch) {
    seats = Math.max(1, Number(seatMatch[1] || seatMatch[2]));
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

/**
 * Resolves the highest-priority active subscription/checkout container on a live DOM document.
 */
export function resolveActiveDecisionContainer(doc: Document = document): HTMLElement | null {
  // Priority 1a: Open native <dialog>, [role="dialog"], or [aria-modal="true"]
  const dialogs = Array.from(
    doc.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"], [aria-modal="true"]'),
  ).filter((el) => el.id !== 'clearsight-top-layer' && isElementVisible(el));

  if (dialogs.length > 0) {
    return dialogs[dialogs.length - 1];
  }

  // Priority 1b: Centered high-z-index modal container (SPEC-CLEARSIGHT-V2 §2.1)
  const allBlocks = Array.from(doc.querySelectorAll<HTMLElement>('div, section, form, article'));
  const highZModals = allBlocks
    .filter((el) => {
      if (el.id === 'clearsight-top-layer' || hasExcludedAncestor(el)) return false;
      if (!isElementVisible(el)) return false;
      const cs = getComputedStyleSafe(el);
      const pos = cs.position;
      const z = Number(cs.zIndex);
      if ((pos !== 'fixed' && pos !== 'absolute') || !Number.isFinite(z) || z < 20) return false;
      const ctrls = el.querySelectorAll('button, a[href], input[type="checkbox"], [role="button"]');
      return ctrls.length >= 2 && ctrls.length <= 12;
    })
    .sort((a, b) => Number(getComputedStyleSafe(b).zIndex) - Number(getComputedStyleSafe(a).zIndex));

  if (highZModals.length > 0) {
    return highZModals[0];
  }

  // Priority 2: Compact checkout/subscription card with 2..12 interactive controls & offer copy
  const candidates = allBlocks
    .filter((el) => {
      if (el.id === 'clearsight-top-layer' || hasExcludedAncestor(el)) return false;
      if (!isElementVisible(el)) return false;
      const text = extractPublicTextWithoutPrivateDescendants(el).slice(0, 1200);
      if (!OFFER_SIGNAL_RE.test(text)) return false;
      const ctrls = el.querySelectorAll('button, a[href], input[type="checkbox"], [role="button"]');
      return ctrls.length >= 2 && ctrls.length <= 12;
    })
    .sort((a, b) => {
      const areaA = a.getBoundingClientRect().width * a.getBoundingClientRect().height;
      const areaB = b.getBoundingClientRect().width * b.getBoundingClientRect().height;
      return areaA - areaB;
    });

  return candidates[0] ?? doc.body;
}

/**
 * Captures a zero-PII ControlClusterSnapshot from a target container element
 * and tags candidate elements with `data-cs-id` for surgical non-destructive highlighting.
 */
export function scanDecisionCluster(container: HTMLElement): ControlClusterSnapshot {
  const headingEl = Array.from(
    container.querySelectorAll<HTMLElement>('h1, h2, h3, [role="heading"]'),
  ).find((n) => !hasExcludedAncestor(n, container) && !isPrivateUserFieldNode(n, container));
  const containerHeading = headingEl ? getCleanVisibleLabel(headingEl) : 'Subscription Offer';

  const pEl = Array.from(container.querySelectorAll<HTMLElement>('p')).find(
    (n) => !hasExcludedAncestor(n, container) && !isPrivateUserFieldNode(n, container),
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

  const rawInteractive = Array.from(
    container.querySelectorAll<HTMLElement>('button, a[href], input[type="checkbox"], [role="button"]'),
  ).filter(
    (el) =>
      !hasExcludedAncestor(el, container) &&
      !isPrivateUserFieldNode(el, container) &&
      !el.closest('[data-cs-ignore="true"]') &&
      isElementVisible(el),
  );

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
  ).find((n) => !isPrivateUserFieldNode(n, container));
  const inlineTermsText = inlineTermsNode
    ? extractPublicTextWithoutPrivateDescendants(inlineTermsNode).slice(0, 160000)
    : null;

  const combinedPublicCopy = [
    containerHeading,
    containerLeadCopy,
    ...controls.map((c) => c.visibleText),
  ].join(' | ');

  const extractedOffer = extractOfferPricingFromCopy(combinedPublicCopy);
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
}
