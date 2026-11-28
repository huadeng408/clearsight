import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/design-system.css';
import { extHybridClient } from './firebaseExtRuntime.ts';
import { isPdfExternalUrl } from '../core/piiAirlockGuard.ts';
import { formatSidePanelStatus } from '../core/telemetryLabels.ts';
import type {
  CloudContractActuaryReport,
  EdgeShieldReport,
  HybridModePreference,
} from '../core/types.ts';
import { ExtensionSidePanel } from '../components/ExtensionSidePanel.tsx';
import type {
  MinimalChromeGlobal,
  MinimalChromePort,
  TabScanResponse,
  TermsFetchResponse,
} from './chromeTypes.ts';

const chromeApi = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;

const SidePanelBootstrap: React.FC = () => {
  const [shield, setShield] = useState<EdgeShieldReport | null>(null);
  const [actuary, setActuary] = useState<CloudContractActuaryReport | null>(null);
  const [modePref, setModePref] = useState<HybridModePreference>('prefer_on_device');
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [statusText, setStatusText] = useState<string>('Scanning…');
  const [emptyReason, setEmptyReason] = useState<string>(
    'Open any subscription or checkout page to run ClearSight.',
  );
  const [safeExitTriggered, setSafeExitTriggered] = useState<boolean>(false);

  const lifecyclePortRef = useRef<MinimalChromePort | null>(null);
  const modePrefRef = useRef<HybridModePreference>(modePref);
  modePrefRef.current = modePref;

  const resetToEmptyTabState = (status: string, reason: string) => {
    lifecyclePortRef.current?.disconnect?.();
    lifecyclePortRef.current = null;
    setActiveTabId(null);
    setShield(null);
    setActuary(null);
    setSafeExitTriggered(false);
    setStatusText(status);
    setEmptyReason(reason);
  };

  const scanActiveBrowserTab = async (modeToUse: HybridModePreference) => {
    if (!chromeApi?.tabs?.query || !chromeApi?.tabs?.sendMessage) {
      resetToEmptyTabState('Standby', 'Open on a subscription checkout tab to audit.');
      return;
    }

    setStatusText('Scanning…');
    setSafeExitTriggered(false);

    try {
      const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];
      if (
        !tab?.id ||
        !tab.url ||
        /^(chrome|edge|about|devtools|view-source|chrome-extension):/i.test(tab.url) ||
        /^https:\/\/chromewebstore\.google\.com/i.test(tab.url)
      ) {
        resetToEmptyTabState(
          'Protected Tab',
          'Browser internal pages cannot be inspected by extensions.',
        );
        return;
      }
      setActiveTabId(tab.id);

      let scanResp: TabScanResponse | null = null;
      try {
        scanResp = await chromeApi.tabs.sendMessage<TabScanResponse>(tab.id, {
          type: 'CLEARSIGHT_SCAN_TAB',
        });
      } catch {
        if (chromeApi.scripting?.executeScript) {
          await chromeApi.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['contentScript.js'],
          });
          scanResp = await chromeApi.tabs.sendMessage<TabScanResponse>(tab.id, {
            type: 'CLEARSIGHT_SCAN_TAB',
          });
        }
      }

      if (!scanResp?.ok || scanResp.cluster.controls.length === 0) {
        resetToEmptyTabState('No Checkout', 'No subscription controls detected on this page.');
        return;
      }

      lifecyclePortRef.current?.disconnect?.();
      lifecyclePortRef.current = chromeApi.tabs.connect(tab.id, { name: 'clearsight-lifecycle' });

      const nextShield = await extHybridClient.runEdgeUiShield(scanResp.cluster, modeToUse);
      setShield(nextShield);

      let nextActuary: CloudContractActuaryReport | null = null;
      if (modeToUse === 'prefer_on_device' && scanResp.cluster.hasOfferSignals) {
        let termsPlain = scanResp.cluster.inlineTermsText ?? '';
        const discoveredUrl = scanResp.cluster.discoveredTermsUrl;
        const isPdfHref = Boolean(discoveredUrl && isPdfExternalUrl(discoveredUrl));
        let externalUrlForCloud: string | null = termsPlain || isPdfHref ? null : discoveredUrl;
        let blockedByAirlock = false;

        if (!termsPlain && discoveredUrl && chromeApi.runtime?.sendMessage) {
          const fetched = await chromeApi.runtime.sendMessage<TermsFetchResponse>({
            type: 'CLEARSIGHT_FETCH_TERMS_URL',
            url: discoveredUrl,
          });
          if (fetched?.blockedByAirlock || (isPdfHref && !fetched?.ok)) {
            blockedByAirlock = true;
            externalUrlForCloud = null;
          } else if (fetched?.ok) {
            termsPlain = fetched.plainText;
            // Once cross-origin HTML or PDF terms are extracted locally, scrub & send plain text ONLY
            // so cloud urlContext never reconnects directly to the unredacted source URL!
            externalUrlForCloud = null;
          } else {
            externalUrlForCloud = null;
          }
        }
        if (!blockedByAirlock && (termsPlain || externalUrlForCloud)) {
          try {
            const candidate = await extHybridClient.runCloudContractActuary({
              offer: scanResp.cluster.extractedOffer,
              rawTermsText: termsPlain,
              externalTermsUrl: externalUrlForCloud,
              unassumedOffer: scanResp.cluster.extractedOffer.recurringPrice <= 0,
            });
            nextActuary = candidate.noContractFound ? null : candidate;
          } catch {
            nextActuary = null;
          }
        }
      }

      setActuary(nextActuary);
      await chromeApi.tabs.sendMessage(tab.id, {
        type: 'CLEARSIGHT_APPLY_SURGICAL_MARKERS',
        shield: nextShield,
        actuary: nextActuary,
      });
      setStatusText(formatSidePanelStatus(nextShield.meta.inferenceSource));
    } catch {
      resetToEmptyTabState('Restricted Tab', 'Unable to access controls on this tab.');
    }
  };

  useEffect(() => {
    void scanActiveBrowserTab(modePrefRef.current);

    const handleTabActivated = () => {
      void scanActiveBrowserTab(modePrefRef.current);
    };
    const handleTabUpdated = (_tabId: number, changeInfo: { status?: string }) => {
      if (changeInfo.status === 'complete') {
        void scanActiveBrowserTab(modePrefRef.current);
      }
    };

    chromeApi?.tabs?.onActivated?.addListener(handleTabActivated);
    chromeApi?.tabs?.onUpdated?.addListener(handleTabUpdated);

    return () => {
      chromeApi?.tabs?.onActivated?.removeListener(handleTabActivated);
      chromeApi?.tabs?.onUpdated?.removeListener(handleTabUpdated);
      lifecyclePortRef.current?.disconnect?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleToggleMode = () => {
    const nextMode: HybridModePreference =
      modePref === 'prefer_on_device' ? 'only_on_device' : 'prefer_on_device';
    setModePref(nextMode);
    void extHybridClient.warmupDeviceModel(nextMode);
    void scanActiveBrowserTab(nextMode);
  };

  const handleTakeSafeExit = () => {
    setSafeExitTriggered(true);
    if (activeTabId && chromeApi?.tabs?.sendMessage) {
      void chromeApi.tabs.sendMessage(activeTabId, { type: 'CLEARSIGHT_TAKE_SAFE_EXIT' });
    }
  };

  return (
    <ExtensionSidePanel
      shield={shield}
      actuary={actuary}
      modePref={modePref}
      statusText={statusText}
      emptyReason={emptyReason}
      safeExitTriggered={safeExitTriggered}
      onToggleMode={handleToggleMode}
      onTakeSafeExit={handleTakeSafeExit}
    />
  );
};

const rootEl = document.getElementById('sidepanel-root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <SidePanelBootstrap />
    </React.StrictMode>,
  );
}
