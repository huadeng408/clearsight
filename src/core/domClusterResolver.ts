/**
 * Active Decision Container Resolver & Public Offer Extractor (SPEC-CLEARSIGHT-V2 §2.1).
 *
 * HARD SECURITY INVARIANT (enforced by static CI lint-guard & unit tests):
 * NEVER access `.value` or `.defaultValue` on any <input>, <textarea>, <select>, or contenteditable node.
 */
import type {
  BillingPeriod,
  ControlClusterSnapshot,
  ControlSalienceSnapshot,
  OfferPricingContext,
} from './types.ts';
import {
  computeEffectiveControlContrast,
  isVisuallySuppressedControl,
  type StyleLayerInput,
} from './wcagSalienceEngine.ts';

const EXCLUDED_ANCESTOR_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE', 'SCRIPT', 'STYLE']);
const OFFER_SIGNAL_RE = /(\$|€|£|¥|\busd\b|\btrial\b|\bmonth\b|\byear\b|\bannual\b|\bsubscribe\b|\bcancel\b|\bfree\b|\bprotect\b)/i;
const TERMS_LINK_RE = /\b(subscription|cancellation|billing|refund|renewal|tariff|terms|conditions|policy)\b/i;

function getCleanVisibleLabel(el: HTMLElement): string {
  const aria = el.getAttribute('aria-label')?.trim();
  const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const chosen = txt || aria || el.getAttribute('title')?.trim() || '';
  return chosen.slice(0, 140);
}

function isElementVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return false;
  const st = window.getComputedStyle(el);
  return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.02;
}

function collectStyleChain(el: HTMLElement): StyleLayerInput[] {
  const chain: StyleLayerInput[] = [];
  let cur: HTMLElement | null = el;
  let guard = 0;
  while (cur && guard++ < 18) {
    const cs = window.getComputedStyle(cur);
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

  // Trial / intro window
  let trialDays = 14;
  let windowUnit: 'days' | 'hours' = 'days';
  const dayMatch = clean.match(/(\d{1,3})\s*[- ]?\s*day\s+(?:free\s+|intro(?:ductory)?\s+)?(?:trial|access|offer)/i);
  const hourMatch = clean.match(/(\d{1,2})\s*[- ]?\s*hour\s+(?:full[- ]refund|dot|free\s+cancel)/i);
  if (dayMatch) {
    trialDays = Math.max(1, Number(dayMatch[1]));
  } else if (hourMatch) {
    trialDays = Math.max(1, Number(hourMatch[1]));
    windowUnit = 'hours';
  }

  // Recurring price ($59.99/mo, $29/seat/mo, etc.)
  let recurringPrice = 59.99;
  let billingPeriod: BillingPeriod = 'month';
  const recMatch = clean.match(/(?:us)?[$€£¥]\s*(\d+(?:\.\d{1,2})?)\s*(?:\/\s*|\s+per\s+)(?:user\/|seat\/)?(mo(?:nth)?|yr|year|wk|week|qtr|quarter)/i);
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

  // Intro price ($0.99 today / for $0.99 / free trial)
  let introPrice = 0;
  const introMatch = clean.match(/(?:for\s+|pay\s+|start[^$€£¥]{0,36})[$€£¥]\s*(\d+(?:\.\d{1,2})?)(?:\s+today|\s+intro|\b)/i);
  if (introMatch && Number(introMatch[1]) < recurringPrice) {
    introPrice = Number(introMatch[1]);
  } else if (/\bfree\s+trial\b/i.test(clean)) {
    introPrice = 0;
  }

  // Prechecked add-on price (+$14.99/mo, +$38, $19 Priority SMS)
  let precheckedAddonPrice = 0;
  const addonMatch = clean.match(/\+\s*[$€£¥]\s*(\d+(?:\.\d{1,2})?)/);
  if (addonMatch) {
    precheckedAddonPrice = Number(addonMatch[1]);
  }

  // Minimum seats if mentioned ("minimum 3 seats" / "3-seat")
  let seats = 1;
  const seatMatch = clean.match(/(?:min(?:imum)?\s+(\d+)\s+seats?|(\d+)[- ]seat\s+minimum)/i);
  if (seatMatch) {
    seats = Math.max(1, Number(seatMatch[1] || seatMatch[2]));
  }

  return {
    currency: curr.code,
    currencySymbol: curr.sym,
    introPrice,
    trialDays,
    recurringPrice,
    billingPeriod,
    precheckedAddonPrice,
    seats,
    windowUnit,
  };
}

/**
 * Resolves the highest-priority active subscription/checkout container on a live DOM document.
 */
export function resolveActiveDecisionContainer(doc: Document = document): HTMLElement | null {
  // Priority 1: Open native <dialog>, [role="dialog"], [aria-modal="true"], or fixed high-z modal
  const dialogs = Array.from(
    doc.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"], [aria-modal="true"]'),
  ).filter((el) => el.id !== 'clearsight-top-layer' && isElementVisible(el));

  if (dialogs.length > 0) {
    return dialogs[dialogs.length - 1];
  }

  // Priority 2: Compact checkout/subscription card with 2..12 interactive controls & offer copy
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>('section, form, article, main, div'))
    .filter((el) => {
      if (el.id === 'clearsight-top-layer' || hasExcludedAncestor(el)) return false;
      if (!isElementVisible(el)) return false;
      const text = (el.innerText || '').slice(0, 1200);
      if (!OFFER_SIGNAL_RE.test(text)) return false;
      const ctrls = el.querySelectorAll('button, a[href], input[type="checkbox"], [role="button"]');
      return ctrls.length >= 2 && ctrls.length <= 12;
    })
    .sort((a, b) => {
      const areaA = a.getBoundingClientRect().width * a.getBoundingClientRect().height;
      const areaB = b.getBoundingClientRect().width * b.getBoundingClientRect().height;
      return areaA - areaB; // Tightest enclosing decision card first
    });

  return candidates[0] ?? doc.body;
}

/**
 * Captures a zero-PII ControlClusterSnapshot from a target container element
 * and tags candidate elements with `data-cs-id` for surgical non-destructive highlighting.
 */
export function scanDecisionCluster(container: HTMLElement): ControlClusterSnapshot {
  const headingEl = container.querySelector<HTMLElement>('h1, h2, h3, [role="heading"]');
  const containerHeading = headingEl ? getCleanVisibleLabel(headingEl) : 'Subscription Offer';

  const pEl = container.querySelector<HTMLElement>('p');
  const containerLeadCopy = pEl ? getCleanVisibleLabel(pEl) : '';

  // Count private input fields WITHOUT ever reading their values!
  const privateInputs = container.querySelectorAll(
    'input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"]',
  );
  const protectedPrivateFieldCount = privateInputs.length;

  const rawInteractive = Array.from(
    container.querySelectorAll<HTMLElement>('button, a[href], input[type="checkbox"], [role="button"]'),
  ).filter((el) => !hasExcludedAncestor(el, container) && isElementVisible(el));

  let maxButtonArea = 1;
  const measuredRects = new Map<HTMLElement, DOMRect>();
  for (const el of rawInteractive) {
    const r = el.getBoundingClientRect();
    measuredRects.set(el, r);
    if (el.tagName !== 'INPUT') {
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

    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      const labelEl = el.closest('label') ?? el.parentElement;
      const labelText = labelEl ? getCleanVisibleLabel(labelEl) : 'Optional add-on';
      const rect = measuredRects.get(el)!;
      controls.push({
        controlId,
        role: 'checkbox',
        visibleText: labelText,
        widthPx: Math.round(rect.width),
        heightPx: Math.round(rect.height),
        areaRatioVsLargest: 0.1,
        effectiveAlpha: 1,
        wcagContrastMin: 10,
        hasGradientBg: false,
        defaultChecked: el.checked,
        visuallySuppressed: false,
      });
      return;
    }

    const visibleText = getCleanVisibleLabel(el);
    if (!visibleText) return;

    if (el instanceof HTMLAnchorElement && el.href && TERMS_LINK_RE.test(visibleText)) {
      discoveredTermsUrl = el.href;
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
      role: el.tagName === 'A' ? 'link' : 'button',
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

  // Check if container has an inline fine-print drawer/details block
  const inlineTermsNode = container.querySelector<HTMLElement>('[data-terms-body], details, .fine-print-drawer');
  const inlineTermsText = inlineTermsNode ? (inlineTermsNode.innerText || '').trim().slice(0, 28000) : null;

  const combinedPublicCopy = [
    containerHeading,
    containerLeadCopy,
    ...controls.map((c) => c.visibleText),
  ].join(' | ');

  return {
    containerHeading,
    containerLeadCopy,
    protectedPrivateFieldCount,
    controls,
    discoveredTermsUrl,
    discoveredTermsLabel,
    inlineTermsText,
    extractedOffer: extractOfferPricingFromCopy(combinedPublicCopy),
  };
}
