import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/design-system.css';
import { SPECIMENS } from '../core/specimens.ts';
import { sharedHybridClient } from '../core/hybridAiClient.ts';
import type { CloudContractActuaryReport, EdgeShieldReport } from '../core/types.ts';
import { ExtensionSidePanel } from '../components/ExtensionSidePanel.tsx';
import type { MinimalChromeGlobal, TabScanResponse } from './chromeTypes.ts';

const chromeApi = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;

const SidePanelBootstrap: React.FC = () => {
  const defaultSpec = SPECIMENS['annual-clawback'];
  const [shield, setShield] = useState<EdgeShieldReport>(defaultSpec.seedShield);
  const [actuary, setActuary] = useState<CloudContractActuaryReport>(defaultSpec.seedActuary);
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [lastTermsText, setLastTermsText] = useState<string>(defaultSpec.fullTermsText);
  const [statusText, setStatusText] = useState<string>('Hybrid Lens On');
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [safeExitTriggered, setSafeExitTriggered] = useState<boolean>(false);

  const scanActiveBrowserTab = async (forceCloud = false) => {
    if (!chromeApi?.tabs?.query || !chromeApi?.tabs?.sendMessage) {
      return;
    }
    setIsBusy(true);
    setStatusText('Scanning Tab…');
    try {
      const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];
      if (!tab?.id || !tab.url || /^(chrome|edge|about):/i.test(tab.url)) {
        setStatusText('Specimen Preview');
        return;
      }
      setActiveTabId(tab.id);

      let scanResp: TabScanResponse | null = null;
      try {
        scanResp = await chromeApi.tabs.sendMessage<TabScanResponse>(tab.id, {
          type: 'CLEARSIGHT_SCAN_TAB',
        });
      } catch {
        // Dynamic contentScript backfill for pre-existing open tabs (MV3 Zero-Blackhole Handshake)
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

      if (!scanResp?.ok) {
        setStatusText('Hybrid Lens On');
        return;
      }

      chromeApi.tabs.connect(tab.id, { name: 'clearsight-lifecycle' });

      const nextShield = await sharedHybridClient.runEdgeUiShield(scanResp.cluster, 'prefer_on_device');
      setShield(nextShield);

      let nextActuary: CloudContractActuaryReport | null = null;
      if (scanResp.fetchedTermsText || scanResp.cluster.discoveredTermsUrl) {
        setLastTermsText(scanResp.fetchedTermsText);
        try {
          nextActuary = await sharedHybridClient.runCloudContractActuary({
            offer: scanResp.cluster.extractedOffer,
            rawTermsText: scanResp.fetchedTermsText,
            externalTermsUrl: scanResp.cluster.discoveredTermsUrl,
            forceFreshCloud: forceCloud,
          });
          setActuary(nextActuary);
        } catch {
          // Keep last verified actuary curve if page has no contract clauses
        }
      }

      await chromeApi.tabs.sendMessage(tab.id, {
        type: 'CLEARSIGHT_APPLY_SURGICAL_MARKERS',
        shield: nextShield,
        actuary: nextActuary ?? actuary,
      });
      setStatusText('Hybrid Lens On');
    } catch {
      setStatusText('Hybrid Lens On');
    } finally {
      setIsBusy(false);
    }
  };

  useEffect(() => {
    void scanActiveBrowserTab(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTakeSafeExit = () => {
    setSafeExitTriggered(true);
    if (activeTabId && chromeApi?.tabs?.sendMessage) {
      void chromeApi.tabs.sendMessage(activeTabId, { type: 'CLEARSIGHT_TAKE_SAFE_EXIT' });
    }
  };

  const handlePickSection = () => {
    if (activeTabId && chromeApi?.tabs?.sendMessage) {
      void chromeApi.tabs.sendMessage(activeTabId, { type: 'CLEARSIGHT_START_PICKER' });
      setStatusText('Click Page Section');
    }
  };

  const handleReverifyCloud = async () => {
    setIsBusy(true);
    setStatusText('Running Python…');
    try {
      const fresh = await sharedHybridClient.runCloudContractActuary({
        offer: defaultSpec.offerContext,
        rawTermsText: lastTermsText,
        forceFreshCloud: true,
      });
      setActuary(fresh);
      setStatusText('Python Verified');
    } catch {
      setStatusText('Hybrid Lens On');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <ExtensionSidePanel
      shield={shield}
      actuary={actuary}
      statusText={statusText}
      isBusy={isBusy}
      safeExitTriggered={safeExitTriggered}
      onTakeSafeExit={handleTakeSafeExit}
      onPickSection={handlePickSection}
      onReverifyCloud={() => void handleReverifyCloud()}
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
