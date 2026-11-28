import { inspectAndScrubPdfPayload } from '../core/piiAirlockGuard.ts';
import type { ExtensionMessage, MinimalChromeGlobal, TermsFetchResponse } from './chromeTypes.ts';

const chromeApi = (globalThis as unknown as { chrome?: MinimalChromeGlobal }).chrome;

function enableActionSidePanel(): void {
  if (chromeApi?.sidePanel?.setPanelBehavior) {
    void chromeApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  const headLen = Math.min(bytes.length, 1024);
  let headLatin = '';
  for (let i = 0; i < headLen; i++) {
    headLatin += String.fromCharCode(bytes[i]);
  }
  return headLatin.includes('%PDF-');
}

export async function fetchCrossOriginTerms(url: string): Promise<TermsFetchResponse> {
  try {
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, plainText: '' };
    }
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return { ok: false, plainText: '' };

    const contentType = res.headers?.get('content-type') ?? '';
    const rawBytes = new Uint8Array(await res.arrayBuffer());
    const isPdf =
      /application\/pdf/i.test(contentType) ||
      /\.pdf(?:$|[?#])/i.test(url) ||
      hasPdfMagicHeader(rawBytes);

    if (isPdf) {
      if (rawBytes.byteLength > 8 * 1024 * 1024) {
        return { ok: false, plainText: '', isPdf: true, blockedByAirlock: true };
      }
      try {
        const pdfAudit = inspectAndScrubPdfPayload(uint8ToBase64(rawBytes));
        return {
          ok: pdfAudit.scrubbedExtractedText.length > 0,
          plainText: pdfAudit.scrubbedExtractedText,
          isPdf: true,
        };
      } catch {
        return { ok: false, plainText: '', isPdf: true, blockedByAirlock: true };
      }
    }

    if (rawBytes.byteLength > 10 * 1024 * 1024) {
      return { ok: false, plainText: '' };
    }
    const rawHtml = new TextDecoder('utf-8').decode(rawBytes);
    const plainText = rawHtml
      .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
      .replace(/<script\b[^<>]*>[\s\S]*?(?:<\/script\s*>|$)/gi, ' ')
      .replace(/<style\b[^<>]*>[\s\S]*?(?:<\/style\s*>|$)/gi, ' ')
      .replace(/<svg\b[^<>]*>[\s\S]*?(?:<\/svg\s*>|$)/gi, ' ')
      .replace(/<noscript\b[^<>]*>[\s\S]*?(?:<\/noscript\s*>|$)/gi, ' ')
      .replace(/<[^<>]+>/g, ' ')
      .replace(/&#x([0-9a-f]{1,6});/gi, (m, hex: string) => {
        const cp = parseInt(hex, 16);
        return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      })
      .replace(/&#(\d{1,7});/g, (m, dec: string) => {
        const cp = parseInt(dec, 10);
        return cp >= 0x20 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      })
      .replace(/&nbsp;/gi, ' ')
      .replace(/&sect;/gi, '§')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/gi, '&')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160000);
    return {
      ok: plainText.length > 0,
      plainText,
    };
  } catch {
    return { ok: false, plainText: '' };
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
