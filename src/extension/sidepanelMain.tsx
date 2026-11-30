import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/design-system.css';
import { extHybridClient } from './firebaseExtRuntime.ts';
import { formatSidePanelStatus } from '../core/telemetryLabels.ts';
import { PdfAirlockExtractionError, PiiAirlockEgressError } from '../core/piiAirlockGuard.ts';
import type {
  CloudContractActuaryReport,
  EdgeShieldReport,
  HybridModePreference,
  SidePanelActuaryState,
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
  const [actuaryState, setActuaryState] = useState<SidePanelActuaryState>('idle');
  const [modePref, setModePref] = useState<HybridModePreference>('prefer_on_device');
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [statusText, setStatusText] = useState<string>('Scanning…');
  const [emptyReason, setEmptyReason] = useState<string>(
    'Open any subscription or checkout page to run ClearSight.',
  );
  const [safeExitTriggered, setSafeExitTriggered] = useState<boolean>(false);

  const lifecyclePortRef = useRef<MinimalChromePort | null>(null);
  const scanSeqRef = useRef<number>(0);
  const modePrefRef = useRef<HybridModePreference>(modePref);
  modePrefRef.current = modePref;

  const resetToEmptyTabState = (status: string, reason: string) => {
    scanSeqRef.current += 1;
    lifecyclePortRef.current?.disconnect?.();
    lifecyclePortRef.current = null;
    setActiveTabId(null);
    setShield(null);
    setActuary(null);
    setActuaryState('idle');
    setSafeExitTriggered(false);
    setStatusText(status);
    setEmptyReason(reason);
  };

  const scanActiveBrowserTab = async (modeToUse: HybridModePreference) => {
    if (!chromeApi?.tabs?.query || !chromeApi?.tabs?.sendMessage) {
      resetToEmptyTabState('Standby', 'Open on a subscription checkout tab to audit.');
      return;
    }

    const seq = ++scanSeqRef.current;
    setStatusText('Scanning…');
    setSafeExitTriggered(false);
    setActuary(null);
    setActuaryState(modeToUse === 'only_on_device' ? 'airgap_local_only' : 'idle');

    try {
      const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
      if (seq !== scanSeqRef.current) return;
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
      if (seq !== scanSeqRef.current) return;

      if (!scanResp?.ok || scanResp.cluster.controls.length === 0) {
        resetToEmptyTabState('No Checkout', 'No subscription controls detected on this page.');
        return;
      }

      lifecyclePortRef.current?.disconnect?.();
      lifecyclePortRef.current = chromeApi.tabs.connect(tab.id, { name: 'clearsight-lifecycle' });

      const nextShield = await extHybridClient.runEdgeUiShield(scanResp.cluster, modeToUse);
      if (seq !== scanSeqRef.current) return;
      let nextActuary: CloudContractActuaryReport | null = null;
      let nextActuaryState: SidePanelActuaryState =
        modeToUse === 'only_on_device' ? 'airgap_local_only' : 'no_terms_detected';

      if (modeToUse === 'only_on_device') {
        setShield(nextShield);
        setActuaryState('airgap_local_only');
      } else if (!scanResp.cluster.hasOfferSignals) {
        setShield(nextShield);
        setActuaryState('no_terms_detected');
      } else {
        let termsPlain = scanResp.cluster.inlineTermsText ?? '';
        const discoveredUrl = scanResp.cluster.discoveredTermsUrl;
        let fetchedRedactedSpans: string[] = [];
        let blockedByAirlock = false;

        if (termsPlain || discoveredUrl) {
          setActuaryState('auditing_terms');
        }
        setShield(nextShield);

        if (!termsPlain && discoveredUrl) {
          if (!chromeApi.runtime?.sendMessage) {
            blockedByAirlock = true;
          } else {
            const fetched = await chromeApi.runtime.sendMessage<TermsFetchResponse>({
              type: 'CLEARSIGHT_FETCH_TERMS_URL',
              url: discoveredUrl,
            });
            if (seq !== scanSeqRef.current) return;
            if (fetched?.blockedByAirlock || !fetched?.ok) {
              blockedByAirlock = true;
            } else {
              termsPlain = fetched.plainText;
              fetchedRedactedSpans = fetched.redactedSpans ?? [];
            }
          }
        }

        if (blockedByAirlock) {
          nextActuaryState = 'airlock_blocked';
        } else if (!termsPlain) {
          nextActuaryState = 'no_terms_detected';
        } else {
          try {
            const candidate = await extHybridClient.runCloudContractActuary({
              offer: scanResp.cluster.extractedOffer,
              rawTermsText: termsPlain,
              externalTermsUrl: null,
              additionalRedactedSpans: fetchedRedactedSpans,
              unassumedOffer: scanResp.cluster.extractedOffer.recurringPrice <= 0,
            });
            if (seq !== scanSeqRef.current) return;
            if (candidate.noContractFound || candidate.ambushLiabilityAmount <= 0) {
              nextActuary = null;
              nextActuaryState = 'verified_no_cliff';
            } else {
              nextActuary = candidate;
              nextActuaryState = 'verified_cliff';
            }
          } catch (err: unknown) {
            if (seq !== scanSeqRef.current) return;
            nextActuary = null;
            nextActuaryState =
              err instanceof PiiAirlockEgressError || err instanceof PdfAirlockExtractionError
                ? 'airlock_blocked'
                : 'actuary_unavailable';
          }
        }
      }

      if (seq !== scanSeqRef.current) return;
      setActuary(nextActuary);
      setActuaryState(nextActuaryState);
      await chromeApi.tabs.sendMessage(tab.id, {
        type: 'CLEARSIGHT_APPLY_SURGICAL_MARKERS',
        shield: nextShield,
        actuary: nextActuary,
      });
      if (seq !== scanSeqRef.current) return;
      setStatusText(formatSidePanelStatus(nextShield.meta.inferenceSource));
    } catch {
      if (seq === scanSeqRef.current) {
        resetToEmptyTabState('Restricted Tab', 'Unable to access controls on this tab.');
      }
    }
  };

  useEffect(() => {
    void extHybridClient.warmupDeviceModel(modePrefRef.current);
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
      actuaryState={actuaryState}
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
