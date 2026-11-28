/**
 * Cloud Firestore Actuary Cache Repository (SPEC-CLEARSIGHT-V2 §2.3 & §4.2).
 *
 * Poisoning-Resistant Two-Tier Architecture:
 * 1. `public_terms_audits/{compositeHash}`: Admin-curated read-only public registry (`allow write: if false`).
 * 2. `users/{uid}/terms_audits/{compositeHash}`: Strict UID-isolated per-user verified audit ledger
 *    (`request.auth.uid == uid`), making cross-user First-Write Cache Poisoning mathematically impossible.
 */
import type { FirebaseApp } from 'firebase/app';
import { getFirestore, doc, getDoc, setDoc, type Firestore } from 'firebase/firestore';
import type { CloudContractActuaryReport } from './types.ts';

export type AuthUidProvider = () => Promise<string | null>;

function isValidCachedActuaryDoc(
  raw: unknown,
): raw is CloudContractActuaryReport & { schemaVersion: number } {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  return (
    r.schemaVersion === 2 &&
    typeof r.cacheKey === 'string' &&
    typeof r.ambushLiabilityAmount === 'number' &&
    Number.isFinite(r.ambushLiabilityAmount) &&
    r.ambushLiabilityAmount > 0 &&
    typeof r.annualMaxExposure === 'number' &&
    Number.isFinite(r.annualMaxExposure) &&
    typeof r.smokingGunQuote === 'string'
  );
}

export class FirestoreActuaryRepository {
  private db: Firestore | null = null;
  private inFlightAuth: Promise<string | null> | null = null;
  private readonly authUidProvider?: AuthUidProvider;

  public constructor(app: FirebaseApp | null, authUidProvider?: AuthUidProvider) {
    this.authUidProvider = authUidProvider;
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

    // Tier 1: Read-only Admin-verified public registry (immune to client poisoning)
    try {
      const pubSnap = await getDoc(doc(this.db, 'public_terms_audits', compositeHash));
      if (pubSnap.exists()) {
        const rawData: unknown = pubSnap.data();
        if (isValidCachedActuaryDoc(rawData)) {
          return {
            ...rawData,
            windowUnit: rawData.windowUnit ?? 'days',
            meta: {
              inferenceSource: 'firestore_cache',
              latencyMs: Math.max(1, Math.round(performance.now() - t0)),
              modelUsed: rawData.meta?.modelUsed || 'firestore-verified-registry',
            },
          };
        }
      }
    } catch {
      // Fall through to UID-isolated vault
    }

    // Tier 2: Strict UID-isolated per-user vault (`users/{uid}/terms_audits/{compositeHash}`)
    try {
      const uid = await this.ensureAnonymousAuth();
      if (!uid) return null;
      const userSnap = await getDoc(doc(this.db, 'users', uid, 'terms_audits', compositeHash));
      if (!userSnap.exists()) return null;
      const rawData: unknown = userSnap.data();
      if (!isValidCachedActuaryDoc(rawData)) return null;
      return {
        ...rawData,
        windowUnit: rawData.windowUnit ?? 'days',
        meta: {
          inferenceSource: 'firestore_cache',
          latencyMs: Math.max(1, Math.round(performance.now() - t0)),
          modelUsed: rawData.meta?.modelUsed || 'firestore-user-vault',
        },
      };
    } catch {
      return null;
    }
  }

  public async saveVerifiedActuaryReport(report: CloudContractActuaryReport): Promise<void> {
    if (
      !this.db ||
      report.noContractFound ||
      report.ambushLiabilityAmount <= 0 ||
      !/^[a-f0-9]{64}$/.test(report.cacheKey)
    ) {
      return;
    }
    try {
      const uid = await this.ensureAnonymousAuth();
      if (!uid) return;
      await setDoc(doc(this.db, 'users', uid, 'terms_audits', report.cacheKey), {
        ...report,
        ownerUid: uid,
        schemaVersion: 2,
        createdAtMs: Date.now(),
      });
    } catch {
      // Create-only per-user vault safely ignores duplicate writes
    }
  }
}
