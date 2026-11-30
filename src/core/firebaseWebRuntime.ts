/**
 * Standalone Web Firebase Runtime (`https://clearsight-hybrid-ai.web.app`).
 * Configures App Check (`ReCaptchaEnterpriseProvider` or runtime-only local debug mode — zero
 * build-time secret embedding!), Remote Config model routing, and Web Anonymous Auth BEFORE `getAI`.
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { CustomProvider, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { getRemoteConfig, fetchAndActivate, getValue } from 'firebase/remote-config';
import {
  ClearSightHybridClient,
  DEFAULT_FALLBACK_MODEL,
  DEFAULT_PRIMARY_MODEL,
} from './hybridAiClient.ts';

let primaryModel = DEFAULT_PRIMARY_MODEL;
let fallbackModel = DEFAULT_FALLBACK_MODEL;

function readRuntimeWebDebugToken(): string | boolean | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage?.getItem('clearsight_appcheck_debug_token')?.trim();
    if (!stored) return null;
    return stored === 'true' ? true : stored;
  } catch {
    return null;
  }
}

function initWebFirebaseApp(): FirebaseApp | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const appId = import.meta.env.VITE_FIREBASE_APP_ID as string | undefined;
  if (!apiKey || !projectId || !appId) return null;

  const runtimeDebugToken = readRuntimeWebDebugToken();
  if (runtimeDebugToken !== null && typeof self !== 'undefined') {
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN =
      runtimeDebugToken;
  }

  const app =
    getApps().length > 0
      ? getApps()[0]
      : initializeApp({
          apiKey,
          authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
          projectId,
          storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
          messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
          appId,
        });

  const siteKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY as string | undefined;
  if (
    typeof window !== 'undefined' &&
    (window.location.protocol === 'https:' || window.location.protocol === 'http:')
  ) {
    if (siteKey) {
      try {
        initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(siteKey),
          isTokenAutoRefreshEnabled: true,
        });
      } catch {
        // Already initialized
      }
    } else if (runtimeDebugToken !== null) {
      // Allows local dev debug-token exchange even when a reCAPTCHA siteKey is omitted
      try {
        initializeAppCheck(app, {
          provider: new CustomProvider({
            getToken: () => Promise.reject(new Error('Debug mode intercepts before CustomProvider')),
          }),
          isTokenAutoRefreshEnabled: true,
        });
      } catch {
        // Already initialized
      }
    }
  }

  if (typeof window !== 'undefined') {
    void (async () => {
      try {
        const rc = getRemoteConfig(app);
        rc.settings.minimumFetchIntervalMillis = 300_000;
        rc.defaultConfig = {
          clearsight_primary_model: DEFAULT_PRIMARY_MODEL,
          clearsight_fallback_model: DEFAULT_FALLBACK_MODEL,
        };
        await fetchAndActivate(rc);
        const p = getValue(rc, 'clearsight_primary_model').asString();
        const f = getValue(rc, 'clearsight_fallback_model').asString();
        if (p) primaryModel = p;
        if (f) fallbackModel = f;
      } catch {
        // Keep verified defaults when offline
      }
    })();
  }

  return app;
}

const webApp = initWebFirebaseApp();

export const webHybridClient = new ClearSightHybridClient({
  app: webApp,
  authUidProvider: async () => {
    if (!webApp) return null;
    const auth = getAuth(webApp);
    if (auth.currentUser) return auth.currentUser.uid;
    const cred = await signInAnonymously(auth);
    return cred.user.uid;
  },
  modelResolver: () => ({ primary: primaryModel, fallback: fallbackModel }),
});
