import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/design-system.css';
import { SPECIMENS } from '../core/specimens.ts';
import { extHybridClient } from './firebaseExtRuntime.ts';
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
  const defaultSpec = SPECIMENS['annual-clawback'];
  const [shield, setShield] = useState<EdgeShieldReport>(defaultSpec.seedShield);
  const [actuary, setActuary] = useState<CloudContractActuaryReport | null>(defaultSpec.seedActuary);
  const [modePref, setModePref] = useState<HybridModePreference>('prefer_on_device');
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [statusText, setStatusText] = useState<string>('Hybrid Lens On');
  const [safeExitTriggered, setSafeExitTriggered] = useState<boolean>(false);

  // Retain lifecycle Port in a ref so GC never disconnects while Side Panel stays open
  const lifecyclePortRef = useRef<MinimalChromePort | null>(null);

  const scanActiveBrowserTab = async (modeToUse: HybridModePreference) => {
    if (!chromeApi?.tabs?.query || !chromeApi?.tabs?.sendMessage) {
      return;
    }
    setStatusText('Scanning…');
    try {
      const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];
      if (!tab?.id || !tab.url || /^(chrome|edge|about):/i.test(tab.url)) {
        setStatusText('Preview Mode');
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

      if (!scanResp?.ok) {
        setStatusText('Hybrid Lens On');
        return;
      }

      lifecyclePortRef.current?.disconnect?.();
      lifecyclePortRef.current = chromeApi.tabs.connect(tab.id, { name: 'clearsight-lifecycle' });

      const nextShield = await extHybridClient.runEdgeUiShield(scanResp.cluster, modeToUse);
      setShield(nextShield);

      // Never pin specimen $405.92 numbers onto an unrelated webpage without offer/contract signals
      let nextActuary: CloudContractActuaryReport | null = null;
      if (modeToUse === 'prefer_on_device' && scanResp.cluster.hasOfferSignals) {
        let termsPlain = scanResp.cluster.inlineTermsText ?? '';
        let htmlBase64: string | null = null;
        if (!termsPlain && scanResp.cluster.discoveredTermsUrl && chromeApi.runtime?.sendMessage) {
          const fetched = await chromeApi.runtime.sendMessage<TermsFetchResponse>({
            type: 'CLEARSIGHT_FETCH_TERMS_URL',
            url: scanResp.cluster.discoveredTermsUrl,
          });
          if (fetched?.ok) {
            termsPlain = fetched.plainText;
            htmlBase64 = fetched.htmlBase64NoPrefix;
          }
        }
        if (termsPlain || scanResp.cluster.discoveredTermsUrl) {
          try {
            nextActuary = await extHybridClient.runCloudContractActuary({
              offer: scanResp.cluster.extractedOffer,
              rawTermsText: termsPlain,
              externalTermsUrl: scanResp.cluster.discoveredTermsUrl,
              htmlBase64NoPrefix: htmlBase64,
            });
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
      setStatusText('Hybrid Lens On');
    } catch {
      setStatusText('Local Shield');
    }
  };

  useEffect(() => {
    void scanActiveBrowserTab(modePref);
    return () => {
      lifecyclePortRef.current?.disconnect?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleToggleMode = () => {
    const nextMode: HybridModePreference =
      modePref === 'prefer_on_device' ? 'only_on_device' : 'prefer_on_device';
    setModePref(nextMode);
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
