/**
 * ClearSight Chrome MV3 Surgical Content Script (SPEC-CLEARSIGHT-V2 §4.1).
 *
 * - Zero page gray-wash: leaves the host website 100% crisp and untouched until Side Panel scans.
 * - Zero form `.value` reads via `domClusterResolver`.
 * - Non-occluding Top-Layer (`popover="manual"`) surgical badges anchored above deceptive controls.
 * - Instant cleanup on Side Panel disconnect (`port.onDisconnect`).
 */
import {
  resolveActiveDecisionContainer,
  scanDecisionCluster,
} from '../core/domClusterResolver.ts';
import type { CloudContractActuaryReport, EdgeShieldReport } from '../core/types.ts';
import type {
  ExtensionMessage,
  MinimalChromeGlobal,
  MinimalChromePort,
  TabScanResponse,
} from './chromeTypes.ts';

const chromeApi = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;

let activeContainer: HTMLElement | null = null;
let latestShield: EdgeShieldReport | null = null;
let latestActuary: CloudContractActuaryReport | null = null;
let topLayerHost: HTMLElement | null = null;
let scrollHandlerBound = false;

function cleanupSurgicalMarkers(): void {
  if (topLayerHost) {
    topLayerHost.remove();
    topLayerHost = null;
  }
  document.querySelectorAll<HTMLElement>('[data-cs-ring]').forEach((el) => {
    el.style.outline = '';
    el.style.outlineOffset = '';
    el.style.opacity = '';
    el.removeAttribute('data-cs-ring');
  });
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
      // Fallback to max z-index fixed overlay
    }
    topLayerHost = host;
  }

  topLayerHost.innerHTML = '';

  for (const verdict of latestShield.controls) {
    const target = document.querySelector<HTMLElement>(`[data-cs-id="${verdict.controlId}"]`);
    if (!target) continue;
    const rect = target.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6) continue;

    if (verdict.isRecommendedSafeExit) {
      target.setAttribute('data-cs-ring', 'safe');
      target.style.opacity = '1';
      target.style.outline = '2.5px solid #0D7A5F';
      target.style.outlineOffset = '3px';

      const pill = document.createElement('div');
      pill.textContent = 'Verified $0 Safe Exit';
      Object.assign(pill.style, {
        position: 'fixed',
        left: `${Math.max(8, Math.round(rect.left))}px`,
        top: `${Math.max(8, Math.round(rect.top - 30))}px`,
        background: '#0D7A5F',
        color: '#FFFFFF',
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: '13.5px',
        fontWeight: '700',
        padding: '4px 10px',
        borderRadius: '7px',
        boxShadow: '0 4px 12px rgba(13, 122, 95, 0.25)',
      });
      topLayerHost.appendChild(pill);
    } else if (verdict.category === 'BUNDLED_CONTRACT_LOCK') {
      target.setAttribute('data-cs-ring', 'trap');
      target.style.outline = '2px solid #C8322B';
      target.style.outlineOffset = '2px';

      const cliffTag = latestActuary
        ? `Locks ${latestActuary.currencySymbol}${latestActuary.ambushLiabilityAmount.toFixed(2)} after ${latestActuary.safeCutoffLabel}`
        : verdict.conciseCallout;

      const pill = document.createElement('div');
      pill.textContent = cliffTag;
      Object.assign(pill.style, {
        position: 'fixed',
        left: `${Math.max(8, Math.round(rect.right - 230))}px`,
        top: `${Math.max(8, Math.round(rect.top - 30))}px`,
        background: '#C8322B',
        color: '#FFFFFF',
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: '13.5px',
        fontWeight: '700',
        padding: '4px 10px',
        borderRadius: '7px',
        boxShadow: '0 4px 12px rgba(200, 50, 43, 0.28)',
      });
      topLayerHost.appendChild(pill);
    }
  }

  if (!scrollHandlerBound) {
    scrollHandlerBound = true;
    window.addEventListener('scroll', renderTopLayerMarkers, { passive: true });
    window.addEventListener('resize', renderTopLayerMarkers, { passive: true });
  }
}

async function tryFetchPublicTerms(termsUrl: string | null): Promise<string> {
  if (!termsUrl) return '';
  try {
    const res = await fetch(termsUrl, { credentials: 'omit' });
    if (!res.ok) return '';
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script, style, nav, footer').forEach((n) => n.remove());
    return (doc.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 28000);
  } catch {
    return '';
  }
}

async function performScan(target?: HTMLElement | null): Promise<TabScanResponse> {
  activeContainer = target ?? resolveActiveDecisionContainer(document);
  const container = activeContainer ?? document.body;
  const cluster = scanDecisionCluster(container);
  const fetchedTermsText =
    cluster.inlineTermsText || (await tryFetchPublicTerms(cluster.discoveredTermsUrl));
  return {
    ok: true,
    pageUrl: window.location.href,
    cluster,
    fetchedTermsText,
  };
}

function executeSafeExit(): { ok: boolean; uncheckedCount: number } {
  let uncheckedCount = 0;
  if (latestShield) {
    for (const v of latestShield.controls) {
      const el = document.querySelector<HTMLElement>(`[data-cs-id="${v.controlId}"]`);
      if (
        v.category === 'TRIPLE_NEGATIVE_ADDON' &&
        el instanceof HTMLInputElement &&
        el.type === 'checkbox' &&
        el.checked
      ) {
        el.checked = false;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        uncheckedCount++;
      }
    }
    const safeItem = latestShield.controls.find((c) => c.isRecommendedSafeExit);
    if (safeItem) {
      const safeEl = document.querySelector<HTMLElement>(`[data-cs-id="${safeItem.controlId}"]`);
      if (safeEl) {
        safeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        safeEl.focus();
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
      void performScan().then(sendResponse);
      return true;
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
    if (msg.type === 'CLEARSIGHT_START_PICKER') {
      const onClickOnce = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        document.removeEventListener('click', onClickOnce, true);
        const picked = (ev.target as HTMLElement | null)?.closest('section, form, div') as HTMLElement | null;
        void performScan(picked);
      };
      document.addEventListener('click', onClickOnce, true);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  },
);
