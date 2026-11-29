import type {
  CloudContractActuaryReport,
  ControlClusterSnapshot,
  EdgeShieldReport,
} from '../core/types.ts';

export type ExtensionMessage =
  | { type: 'CLEARSIGHT_SCAN_TAB' }
  | {
      type: 'CLEARSIGHT_APPLY_SURGICAL_MARKERS';
      shield: EdgeShieldReport;
      actuary: CloudContractActuaryReport | null;
    }
  | { type: 'CLEARSIGHT_TAKE_SAFE_EXIT' }
  | { type: 'CLEARSIGHT_FETCH_TERMS_URL'; url: string };

export interface TabScanResponse {
  ok: boolean;
  pageUrl: string;
  cluster: ControlClusterSnapshot;
}

export interface TermsFetchResponse {
  ok: boolean;
  plainText: string;
  isPdf?: boolean;
  blockedByAirlock?: boolean;
  redactedSpans?: string[];
}

export interface MinimalChromePort {
  name: string;
  onDisconnect: { addListener: (cb: () => void) => void };
  postMessage: (msg: unknown) => void;
  disconnect?: () => void;
}

export interface MinimalChromeGlobal {
  runtime?: {
    lastError?: { message?: string };
    onInstalled?: { addListener: (cb: () => void) => void };
    onStartup?: { addListener: (cb: () => void) => void };
    onConnect?: { addListener: (cb: (port: MinimalChromePort) => void) => void };
    onMessage?: {
      addListener: (
        cb: (
          msg: ExtensionMessage,
          sender: unknown,
          sendResponse: (resp: unknown) => void,
        ) => boolean | void,
      ) => void;
    };
    sendMessage?: <T = unknown>(msg: ExtensionMessage) => Promise<T>;
  };
  sidePanel?: {
    setPanelBehavior: (opts: { openPanelOnActionClick: boolean }) => Promise<void>;
  };
  tabs?: {
    query: (opts: { active: boolean; currentWindow: boolean }) => Promise<Array<{ id?: number; url?: string }>>;
    sendMessage: <T = unknown>(tabId: number, msg: ExtensionMessage) => Promise<T>;
    connect: (tabId: number, opts: { name: string }) => MinimalChromePort;
    onActivated?: {
      addListener: (cb: () => void) => void;
      removeListener: (cb: () => void) => void;
    };
    onUpdated?: {
      addListener: (cb: (tabId: number, changeInfo: { status?: string }) => void) => void;
      removeListener: (cb: (tabId: number, changeInfo: { status?: string }) => void) => void;
    };
  };
  scripting?: {
    executeScript: (opts: { target: { tabId: number }; files: string[] }) => Promise<unknown>;
  };
}
