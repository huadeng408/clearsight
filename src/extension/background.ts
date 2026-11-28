import type { ExtensionMessage, MinimalChromeGlobal, TermsFetchResponse } from './chromeTypes.ts';

const chromeApi = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;

function enableActionSidePanel(): void {
  if (chromeApi?.sidePanel?.setPanelBehavior) {
    void chromeApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function fetchCrossOriginTerms(url: string): Promise<TermsFetchResponse> {
  try {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return { ok: false, plainText: '', htmlBase64NoPrefix: null };
    const rawHtml = (await res.text()).slice(0, 90000);
    const plainText = rawHtml
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 28000);
    return {
      ok: true,
      plainText,
      htmlBase64NoPrefix: utf8ToBase64(rawHtml.slice(0, 48000)),
    };
  } catch {
    return { ok: false, plainText: '', htmlBase64NoPrefix: null };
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
