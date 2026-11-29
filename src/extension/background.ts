import {
  fetchAndScrubVerifiedExternalUrl,
  isPdfExternalUrl,
} from '../core/piiAirlockGuard.ts';
import type { ExtensionMessage, MinimalChromeGlobal, TermsFetchResponse } from './chromeTypes.ts';

const chromeApi = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;

function enableActionSidePanel(): void {
  if (chromeApi?.sidePanel?.setPanelBehavior) {
    void chromeApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
}

export async function fetchCrossOriginTerms(url: string): Promise<TermsFetchResponse> {
  try {
    const verified = await fetchAndScrubVerifiedExternalUrl(url);
    return {
      ok: verified.scrubbedPlainText.length > 0,
      plainText: verified.scrubbedPlainText,
      isPdf: verified.isPdf,
      redactedSpans: [...verified.urlRedactedSpans, ...verified.redactedSpans],
    };
  } catch {
    return {
      ok: false,
      plainText: '',
      isPdf: isPdfExternalUrl(url),
      blockedByAirlock: true,
    };
  }
}

chromeApi?.runtime?.onInstalled?.addListener(enableActionSidePanel);
chromeApi?.runtime?.onStartup?.addListener(enableActionSidePanel);
enableActionSidePanel();

chromeApi?.runtime?.onMessage?.addListener(
  (msg: ExtensionMessage, _sender: unknown, sendResponse: (resp: unknown) => void) => {
    if (msg.type === 'CLEARSIGHT_FETCH_TERMS_URL') {
      void fetchCrossOriginTerms(msg.url).then(sendResponse);
      return true;
    }
    return false;
  },
);
