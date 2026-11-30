/**
 * ClearSight Chrome MV3 Surgical Content Script (SPEC-CLEARSIGHT-V2 §4.1).
 *
 * - Zero page gray-wash; preserves exact host inline styles before applying rings.
 * - Badges BUNDLED_CONTRACT_LOCK, TRIPLE_NEGATIVE_ADDON, and Safe $0 Exits in Top Layer.
 * - Full deterministic cleanup (`#clearsight-top-layer`, inline styles, `data-cs-id`, listeners)
 *   upon Side Panel `port.onDisconnect`.
 */
import {
  resolveActiveDecisionContainer,
  scanDecisionCluster,
} from '../core/domClusterResolver.ts';
import { sanitizeLockZeroCallout } from '../core/telemetryLabels.ts';
import type { CloudContractActuaryReport, EdgeShieldReport } from '../core/types.ts';
import type {
  ExtensionMessage,
  MinimalChromeGlobal,
  MinimalChromePort,
  TabScanResponse,
} from './chromeTypes.ts';

const chromeApi = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;

interface SavedInlineStyle {
  outline: string;
  outlineOffset: string;
  opacity: string;
}

const savedStyles = new Map<HTMLElement, SavedInlineStyle>();
let latestShield: EdgeShieldReport | null = null;
let latestActuary: CloudContractActuaryReport | null = null;
let topLayerHost: HTMLElement | null = null;
let scrollHandlerBound = false;

function rememberInlineStyle(el: HTMLElement): void {
  if (!savedStyles.has(el)) {
    savedStyles.set(el, {
      outline: el.style.outline,
      outlineOffset: el.style.outlineOffset,
      opacity: el.style.opacity,
    });
  }
}

function cleanupSurgicalMarkers(): void {
  if (topLayerHost) {
    topLayerHost.remove();
    topLayerHost = null;
  }
  for (const [el, orig] of savedStyles.entries()) {
    el.style.outline = orig.outline;
    el.style.outlineOffset = orig.outlineOffset;
    el.style.opacity = orig.opacity;
    el.removeAttribute('data-cs-ring');
  }
  savedStyles.clear();

  document.querySelectorAll<HTMLElement>('[data-cs-id]').forEach((el) => {
    el.removeAttribute('data-cs-id');
  });

  if (scrollHandlerBound) {
    scrollHandlerBound = false;
    window.removeEventListener('scroll', renderTopLayerMarkers, { capture: true });
    window.removeEventListener('resize', renderTopLayerMarkers);
  }
}

function makeBadge(text: string, left: number, top: number, bg: string): HTMLDivElement {
  const pill = document.createElement('div');
  pill.textContent = text;
  const vw = typeof window !== 'undefined' ? window.innerWidth || 0 : 0;
  const clampedLeft =
    vw > 224 ? Math.max(8, Math.min(Math.round(left), vw - 210)) : Math.max(8, Math.round(left));
  Object.assign(pill.style, {
    position: 'fixed',
    left: `${clampedLeft}px`,
    top: `${Math.max(8, Math.round(top))}px`,
    maxWidth: 'calc(100vw - 16px)',
    background: bg,
    color: '#FFFFFF',
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: '14px',
    fontWeight: '700',
    padding: '4px 10px',
    borderRadius: '7px',
    boxShadow: '0 4px 12px rgba(18, 19, 22, 0.22)',
  });
  return pill;
}

function renderTopLayerMarkers(): void {
  if (!latestShield) return;
  if (!topLayerHost) {
    const host = document.createElement('div');
    host.id = 'clearsight-top-layer';
    host.setAttribute('popover', 'manual');
    Object.assign(host.style, {
      position: 'fixed',
      inset: '0',
      width: '100vw',
      height: '100vh',
      margin: '0',
      padding: '0',
      border: 'none',
      background: 'transparent',
      pointerEvents: 'none',
      overflow: 'visible',
      zIndex: '2147483647',
    });
    document.documentElement.appendChild(host);
    try {
      (host as HTMLElement & { showPopover?: () => void }).showPopover?.();
    } catch {
      // Max z-index fixed layer remains active
    }
    topLayerHost = host;
  }

  topLayerHost.replaceChildren();

  const vh = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
  const vw = typeof window !== 'undefined' ? window.innerWidth || 0 : 0;

  for (const verdict of latestShield.controls) {
    const target = document.querySelector<HTMLElement>(`[data-cs-id="${verdict.controlId}"]`);
    if (!target) continue;
    const rect = target.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6) continue;
    const badgeInViewport =
      vh === 0 ||
      vw === 0 ||
      (rect.bottom > 28 && rect.top < vh - 8 && rect.right > 8 && rect.left < vw - 8);

    const isCheckboxTarget =
      target.tagName.toUpperCase() === 'INPUT' &&
      ((target as HTMLInputElement).type || target.getAttribute('type') || '').toLowerCase() ===
        'checkbox';

    if (verdict.isRecommendedSafeExit) {
      rememberInlineStyle(target);
      target.setAttribute('data-cs-ring', 'safe');
      target.style.opacity = '1';
      target.style.outline = '2.5px solid #0D7A5F';
      target.style.outlineOffset = '3px';
      if (badgeInViewport) {
        topLayerHost.appendChild(makeBadge('Verified $0 Exit', rect.left, rect.top - 30, '#0D7A5F'));
      }
    } else if (
      verdict.category === 'TRIPLE_NEGATIVE_ADDON' ||
      (verdict.category === 'BUNDLED_CONTRACT_LOCK' && isCheckboxTarget)
    ) {
      const wrap = target.closest('label') ?? target;
      rememberInlineStyle(wrap);
      wrap.setAttribute('data-cs-ring', 'addon-trap');
      wrap.style.outline = '1.5px solid #C8322B';
      wrap.style.outlineOffset = '3px';
    } else if (verdict.category === 'BUNDLED_CONTRACT_LOCK') {
      rememberInlineStyle(target);
      target.setAttribute('data-cs-ring', 'trap');
      target.style.outline = '2px solid #C8322B';
      target.style.outlineOffset = '2px';
      if (badgeInViewport) {
        const hasPositiveCliff =
          Boolean(latestActuary) &&
          !latestActuary!.noContractFound &&
          latestActuary!.ambushLiabilityAmount > 0;
        const fallbackCallout = sanitizeLockZeroCallout(
          verdict.conciseCallout,
          verdict.category,
          'Commits to paid plan — check terms',
        );
        const cliffTag = hasPositiveCliff
          ? `Locks ${latestActuary!.currencySymbol}${latestActuary!.ambushLiabilityAmount.toFixed(2)}`
          : fallbackCallout;
        topLayerHost.appendChild(makeBadge(cliffTag, rect.right - 190, rect.top - 30, '#C8322B'));
      }
    }
  }

  if (!scrollHandlerBound) {
    scrollHandlerBound = true;
    window.addEventListener('scroll', renderTopLayerMarkers, { capture: true, passive: true });
    window.addEventListener('resize', renderTopLayerMarkers, { passive: true });
  }
}

function performScan(): TabScanResponse {
  cleanupSurgicalMarkers();
  const container = resolveActiveDecisionContainer(document) ?? document.body;
  const cluster = scanDecisionCluster(container);
  if (latestShield) {
    renderTopLayerMarkers();
  }
  return {
    ok: true,
    pageUrl: window.location.href,
    cluster,
  };
}

export function executeSafeExit(
  docRoot: Pick<Document, 'querySelector'> = document,
  shieldOverride?: EdgeShieldReport | null,
): { ok: boolean; uncheckedCount: number } {
  let uncheckedCount = 0;
  const activeShield = shieldOverride !== undefined ? shieldOverride : latestShield;
  if (activeShield) {
    for (const v of activeShield.controls) {
      const el = docRoot.querySelector<HTMLElement>(`[data-cs-id="${v.controlId}"]`);
      if (!el) continue;
      const isCheck =
        el.tagName.toUpperCase() === 'INPUT' &&
        ((el as HTMLInputElement).type || el.getAttribute('type') || '').toLowerCase() ===
          'checkbox';
      if (
        (v.category === 'TRIPLE_NEGATIVE_ADDON' || v.category === 'BUNDLED_CONTRACT_LOCK') &&
        isCheck &&
        (el as HTMLInputElement).checked
      ) {
        if (typeof (el as HTMLElement).click === 'function') {
          (el as HTMLElement).click();
        }
        if ((el as HTMLInputElement).checked) {
          (el as HTMLInputElement).checked = false;
          if (typeof Event === 'function' && typeof el.dispatchEvent === 'function') {
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
        uncheckedCount++;
      }
    }
    const safeItem = activeShield.controls.find((c) => c.isRecommendedSafeExit);
    if (safeItem) {
      const safeEl = docRoot.querySelector<HTMLElement>(`[data-cs-id="${safeItem.controlId}"]`);
      if (safeEl) {
        safeEl.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        safeEl.focus?.();
      }
    }
  }
  return { ok: true, uncheckedCount };
}

chromeApi?.runtime?.onConnect?.addListener((port: MinimalChromePort) => {
  if (port.name !== 'clearsight-lifecycle') return;
  port.onDisconnect.addListener(() => {
    latestShield = null;
    latestActuary = null;
    cleanupSurgicalMarkers();
  });
});

chromeApi?.runtime?.onMessage?.addListener(
  (msg: ExtensionMessage, _sender: unknown, sendResponse: (resp: unknown) => void) => {
    if (msg.type === 'CLEARSIGHT_SCAN_TAB') {
      sendResponse(performScan());
      return false;
    }
    if (msg.type === 'CLEARSIGHT_APPLY_SURGICAL_MARKERS') {
      latestShield = msg.shield;
      latestActuary = msg.actuary;
      renderTopLayerMarkers();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'CLEARSIGHT_TAKE_SAFE_EXIT') {
      sendResponse(executeSafeExit());
      return false;
    }
    return false;
  },
);
