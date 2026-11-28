/**
 * Chrome MV3 Side Panel Firebase Runtime (`chrome-extension://`).
 * Strictly imports `firebase/auth/web-extension` (ZERO `firebase/app-check`, ZERO `apis.google.com`
 * remote script references) so `dist-ext/` complies 100% with Chrome Web Store MV3 policies!
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously } from 'firebase/auth/web-extension';
import { ClearSightHybridClient } from '../core/hybridAiClient.ts';

function initExtensionFirebaseApp(): FirebaseApp | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const appId = import.meta.env.VITE_FIREBASE_APP_ID as string | undefined;
  if (!apiKey || !projectId || !appId) return null;

  return getApps().length > 0
    ? getApps()[0]
    : initializeApp({
        apiKey,
        authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
        projectId,
        storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
        messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
        appId,
      });
}

const extApp = initExtensionFirebaseApp();

export const extHybridClient = new ClearSightHybridClient({
  app: extApp,
  authUidProvider: async () => {
    if (!extApp) return null;
    const auth = getAuth(extApp);
    if (auth.currentUser) return auth.currentUser.uid;
    const cred = await signInAnonymously(auth);
    return cred.user.uid;
  },
});
