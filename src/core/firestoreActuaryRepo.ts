/**
 * Cloud Firestore Crowd-Shield Actuary Cache & Anonymous Auth Repository
 * (SPEC-CLEARSIGHT-V2 §2.3 & §4.2).
 *
 * Uses `firebase/auth/web-extension` safely when running inside `chrome-extension://`
 * (preventing MV3 remote-script / window errors) and standard `firebase/auth` on Web.
 */
import type { FirebaseApp } from 'firebase/app';
import { getFirestore, doc, getDoc, setDoc, type Firestore } from 'firebase/firestore';
import type { CloudContractActuaryReport, HybridModePreference } from './types.ts';

const PREFS_STORAGE_KEY = 'clearsight_prefs_v2';

export interface LocalUserPrefs {
  hybridMode: HybridModePreference;
}

export function loadLocalPrefs(): LocalUserPrefs {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalUserPrefs>;
      if (parsed.hybridMode === 'only_on_device' || parsed.hybridMode === 'prefer_on_device') {
        return { hybridMode: parsed.hybridMode };
      }
    }
  } catch {
    // Ignore storage restriction errors in sandboxed contexts
  }
  return { hybridMode: 'prefer_on_device' };
}

export function saveLocalPrefs(prefs: LocalUserPrefs): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Non-blocking local preference write
  }
}

export class FirestoreActuaryRepository {
  private db: Firestore | null = null;
  private authPromise: Promise<string | null> | null = null;

  public constructor(private readonly app: FirebaseApp | null) {
    if (app) {
      try {
        this.db = getFirestore(app);
      } catch {
        this.db = null;
      }
    }
  }

  public async ensureAnonymousAuth(): Promise<string | null> {
    if (!this.app) return null;
    if (this.authPromise) return this.authPromise;

    this.authPromise = (async () => {
      try {
        const isExtension =
          typeof location !== 'undefined' && location.protocol === 'chrome-extension:';
        if (isExtension) {
          const extAuthMod = await import('firebase/auth/web-extension');
          const auth = extAuthMod.getAuth(this.app!);
          if (auth.currentUser) return auth.currentUser.uid;
          const cred = await extAuthMod.signInAnonymously(auth);
          return cred.user.uid;
        } else {
          const webAuthMod = await import('firebase/auth');
          const auth = webAuthMod.getAuth(this.app!);
          if (auth.currentUser) return auth.currentUser.uid;
          const cred = await webAuthMod.signInAnonymously(auth);
          return cred.user.uid;
        }
      } catch {
        return null;
      }
    })();

    return this.authPromise;
  }

  public async getCachedActuaryReport(
    compositeHash: string,
  ): Promise<CloudContractActuaryReport | null> {
    if (!this.db || !/^[a-f0-9]{64}$/.test(compositeHash)) return null;
    const t0 = performance.now();
    try {
      const snap = await getDoc(doc(this.db, 'terms_audits', compositeHash));
      if (!snap.exists()) return null;
      const data = snap.data() as CloudContractActuaryReport & { schemaVersion?: number };
      if (data.schemaVersion !== 2 || typeof data.ambushLiabilityAmount !== 'number') {
        return null;
      }
      return {
        ...data,
        meta: {
          inferenceSource: 'firestore_cache',
          latencyMs: Math.max(1, Math.round(performance.now() - t0)),
          modelUsed: data.meta?.modelUsed || 'firestore-crowd-cache',
        },
      };
    } catch {
      return null;
    }
  }

  public async saveVerifiedActuaryReport(report: CloudContractActuaryReport): Promise<void> {
    if (!this.db || !/^[a-f0-9]{64}$/.test(report.cacheKey)) return;
    try {
      const uid = await this.ensureAnonymousAuth();
      if (!uid) return;
      await setDoc(doc(this.db, 'terms_audits', report.cacheKey), {
        ...report,
        schemaVersion: 2,
        createdAtMs: Date.now(),
      });
    } catch {
      // Create-only rule safely rejects duplicate writes if another client already cached this hash
    }
  }
}
