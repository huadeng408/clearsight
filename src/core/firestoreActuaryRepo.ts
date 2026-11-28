/**
 * Cloud Firestore Crowd-Shield Actuary Cache Repository (SPEC-CLEARSIGHT-V2 §2.3 & §4.2).
 *
 * Accepts an injected `authUidProvider` so Web bundles standard `firebase/auth` while the
 * Chrome MV3 Side Panel bundles `firebase/auth/web-extension` with zero remote-script URLs.
 */
import type { FirebaseApp } from 'firebase/app';
import { getFirestore, doc, getDoc, setDoc, type Firestore } from 'firebase/firestore';
import type { CloudContractActuaryReport } from './types.ts';

export type AuthUidProvider = () => Promise<string | null>;

function isValidCachedActuaryDoc(raw: unknown): raw is CloudContractActuaryReport & { schemaVersion: number } {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  return (
    r.schemaVersion === 2 &&
    typeof r.cacheKey === 'string' &&
    typeof r.ambushLiabilityAmount === 'number' &&
    Number.isFinite(r.ambushLiabilityAmount) &&
    typeof r.annualMaxExposure === 'number' &&
    Number.isFinite(r.annualMaxExposure) &&
    typeof r.smokingGunQuote === 'string'
  );
}

export class FirestoreActuaryRepository {
  private db: Firestore | null = null;
  private inFlightAuth: Promise<string | null> | null = null;

  public constructor(
    app: FirebaseApp | null,
    private readonly authUidProvider?: AuthUidProvider,
  ) {
    if (app) {
      try {
        this.db = getFirestore(app);
      } catch {
        this.db = null;
      }
    }
  }

  public async ensureAnonymousAuth(): Promise<string | null> {
    if (!this.authUidProvider) return null;
    if (this.inFlightAuth) return this.inFlightAuth;

    const task = (async (): Promise<string | null> => {
      try {
        const uid = await this.authUidProvider!();
        if (!uid) {
          this.inFlightAuth = null;
        }
        return uid;
      } catch {
        this.inFlightAuth = null;
        return null;
      }
    })();

    this.inFlightAuth = task;
    return task;
  }

  public async getCachedActuaryReport(
    compositeHash: string,
  ): Promise<CloudContractActuaryReport | null> {
    if (!this.db || !/^[a-f0-9]{64}$/.test(compositeHash)) return null;
    const t0 = performance.now();
    try {
      const snap = await getDoc(doc(this.db, 'terms_audits', compositeHash));
      if (!snap.exists()) return null;
      const rawData: unknown = snap.data();
      if (!isValidCachedActuaryDoc(rawData)) return null;
      return {
        ...rawData,
        windowUnit: rawData.windowUnit ?? 'days',
        meta: {
          inferenceSource: 'firestore_cache',
          latencyMs: Math.max(1, Math.round(performance.now() - t0)),
          modelUsed: rawData.meta?.modelUsed || 'firestore-crowd-cache',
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
      // Create-only rule safely ignores duplicate writes if already cached
    }
  }
}
