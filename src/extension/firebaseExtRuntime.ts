/**
 * Chrome MV3 Side Panel Firebase Runtime (`chrome-extension://`).
 *
 * - Zero build-time secret embedding and zero remote reCAPTCHA/gapi scripts (100% MV3 compliant).
 * - Supports runtime App Check activation via `CustomProvider` (`VITE_APPCHECK_CUSTOM_ENDPOINT`
 *   or `chrome.storage.local` `clearsight_appcheck_debug_token`, including `'true'` auto-UUID generation)
 *   with `isTokenAutoRefreshEnabled: true`, while skipping activation cleanly on `chrome-extension://`
 *   when no endpoint/debug token is configured (`SPEC-CLEARSIGHT-V2 §3.2`).
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  CustomProvider,
  getToken,
  initializeAppCheck,
  type AppCheck,
  type AppCheckToken,
} from 'firebase/app-check';
import { getAuth, signInAnonymously } from 'firebase/auth/web-extension';
import { generateRuntimeUuid } from '../core/billingCliffEngine.ts';
import { ClearSightHybridClient } from '../core/hybridAiClient.ts';

interface ChromeStorageLocalLike {
  storage?: {
    local?: {
      get: (keys: string[]) => Promise<Record<string, unknown>>;
      set?: (items: Record<string, unknown>) => Promise<void>;
    };
  };
}

function readViteEnv(getter: () => string | undefined): string | undefined {
  try {
    const val = getter();
    return typeof val === 'string' ? val : undefined;
  } catch {
    return undefined;
  }
}

function readSyncExtensionAppCheckHint(): string | null {
  const endpoint = readViteEnv(() => import.meta.env.VITE_APPCHECK_CUSTOM_ENDPOINT as string | undefined);
  if (endpoint && endpoint.trim()) return endpoint.trim();
  try {
    const localHint = globalThis.localStorage?.getItem('clearsight_appcheck_debug_token')?.trim();
    if (localHint) return localHint;
  } catch {
    // Ignore storage restriction
  }
  return null;
}

async function resolveRuntimeDebugToken(): Promise<string | null> {
  try {
    const ls = globalThis.localStorage?.getItem('clearsight_appcheck_debug_token')?.trim();
    if (ls) {
      if (ls === 'true') {
        const generated = await generateRuntimeUuid();
        globalThis.localStorage?.setItem('clearsight_appcheck_debug_token', generated);
        return generated;
      }
      return ls;
    }
  } catch {
    // Ignore
  }

  const chromeGlobal = (globalThis as unknown as { chrome?: ChromeStorageLocalLike }).chrome;
  if (chromeGlobal?.storage?.local?.get) {
    try {
      const stored = await chromeGlobal.storage.local.get(['clearsight_appcheck_debug_token']);
      const val = stored?.clearsight_appcheck_debug_token;
      if (val === true || val === 'true') {
        const generated = await generateRuntimeUuid();
        await chromeGlobal.storage.local.set?.({ clearsight_appcheck_debug_token: generated });
        return generated;
      }
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

export async function exchangeExtensionAppCheckToken(app: FirebaseApp): Promise<AppCheckToken> {
  const customEndpoint = readViteEnv(
    () => import.meta.env.VITE_APPCHECK_CUSTOM_ENDPOINT as string | undefined,
  );
  if (customEndpoint && customEndpoint.trim()) {
    const resp = await fetch(customEndpoint.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: app.options.appId, origin: globalThis.location?.origin ?? '' }),
    });
    if (!resp.ok) {
      throw new Error(`Custom App Check endpoint returned HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as { token: string; expireTimeMillis: number };
    return { token: data.token, expireTimeMillis: data.expireTimeMillis };
  }

  const debugToken = await resolveRuntimeDebugToken();
  if (!debugToken) {
    throw new Error('No extension App Check debug token configured in runtime storage.');
  }

  const { projectId, appId, apiKey } = app.options;
  const url = `https://content-firebaseappcheck.googleapis.com/v1/projects/${projectId}/apps/${appId}:exchangeDebugToken?key=${apiKey}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ debug_token: debugToken }),
  });
  if (!resp.ok) {
    throw new Error(`App Check debug token exchange failed (${resp.status})`);
  }
  const body = (await resp.json()) as { token: string; ttl: string };
  const ttlSeconds = parseFloat(String(body.ttl || '3600s').replace(/s$/, '')) || 3600;
  return {
    token: body.token,
    expireTimeMillis: Date.now() + ttlSeconds * 1000,
  };
}

let activeAppCheck: AppCheck | null = null;
let inFlightAppCheck: Promise<void> | null = null;

export async function ensureExtensionAppCheck(app: FirebaseApp | null): Promise<void> {
  if (!app) return;
  if (inFlightAppCheck) return inFlightAppCheck;

  const task = (async () => {
    const syncHint = readSyncExtensionAppCheckHint();
    const asyncToken = syncHint ? null : await resolveRuntimeDebugToken();
    if (!syncHint && !asyncToken) return;

    try {
      if (!activeAppCheck) {
        activeAppCheck = initializeAppCheck(app, {
          provider: new CustomProvider({
            getToken: () => exchangeExtensionAppCheckToken(app),
          }),
          isTokenAutoRefreshEnabled: true,
        });
      }
      await getToken(activeAppCheck);
    } catch {
      // Already initialized or offline during eager token handshake
    }
  })();

  inFlightAppCheck = task;
  try {
    await task;
  } finally {
    inFlightAppCheck = null;
  }
}

function initExtensionFirebaseApp(): FirebaseApp | null {
  const apiKey = readViteEnv(() => import.meta.env.VITE_FIREBASE_API_KEY as string | undefined);
  const projectId = readViteEnv(() => import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined);
  const appId = readViteEnv(() => import.meta.env.VITE_FIREBASE_APP_ID as string | undefined);
  if (getApps().length === 0 && (!apiKey || !projectId || !appId)) return null;

  return getApps().length > 0
    ? getApps()[0]
    : initializeApp({
        apiKey,
        authDomain: readViteEnv(
          () => import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
        ),
        projectId,
        storageBucket: readViteEnv(
          () => import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
        ),
        messagingSenderId: readViteEnv(
          () => import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
        ),
        appId,
      });
}

const extApp = initExtensionFirebaseApp();
export const extAppCheckReady: Promise<void> = ensureExtensionAppCheck(extApp);

export const extHybridClient = new ClearSightHybridClient({
  app: extApp,
  ensureAppCheck: () => ensureExtensionAppCheck(extApp),
  authUidProvider: async () => {
    if (!extApp) return null;
    const auth = getAuth(extApp);
    if (auth.currentUser) return auth.currentUser.uid;
    const cred = await signInAnonymously(auth);
    return cred.user.uid;
  },
});
