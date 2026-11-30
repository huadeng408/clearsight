/**
 * Shared honest telemetry formatting helpers (SPEC-CLEARSIGHT-V2 §1.1 & §5.1).
 * Centralizes `VerifiedInferenceSource` display copy across Web Workspace, Proof Modal, and MV3 Side Panel.
 */
import type { DarkPatternCategory, HybridModePreference, VerifiedInferenceSource } from './types.ts';

const ZERO_PRICE_LOCK_COPY_RE =
  /\b(?:locks|commits\s+to)\s+(?:(?:usd|us|eur|gbp|cad|aud|jpy)\s*)?[$€£¥]?\s*0(?:\.0+)?(?:\s*(?:\/\s*\w+|\bper\s+\w+|\bcontract|\bplan))?/i;

export function sanitizeLockZeroCallout(
  rawText: string,
  category: DarkPatternCategory,
  fallbackText: string,
): string {
  if (category === 'BUNDLED_CONTRACT_LOCK' && ZERO_PRICE_LOCK_COPY_RE.test(rawText)) {
    return fallbackText;
  }
  return rawText;
}

export function formatStage1EnginePill(params: {
  xrayActive: boolean;
  source: VerifiedInferenceSource;
  latencyMs: number;
}): string {
  const { xrayActive, source, latencyMs } = params;
  if (!xrayActive) return 'Standby';
  const suffix = latencyMs > 0 ? ` · ${latencyMs}ms` : '';
  switch (source) {
    case 'specimen_baseline':
      return 'Pre-Verified Specimen';
    case 'on_device':
      return `Gemini Nano · On-Device${suffix}`;
    case 'optical_salience':
      return `Optical Salience · Local${suffix}`;
    case 'in_cloud':
    case 'firestore_cache':
      return `Firebase AI · Cloud Fallback${suffix}`;
  }
}

export function formatStage2EnginePill(params: {
  xrayActive: boolean;
  modePref: HybridModePreference;
  source: VerifiedInferenceSource;
  latencyMs: number;
}): string {
  const { xrayActive, modePref, source, latencyMs } = params;
  if (!xrayActive) return 'Standby';
  if (modePref === 'only_on_device') return 'Air-Gap Paused (Local Only)';
  const suffix = latencyMs > 0 ? ` · ${latencyMs}ms` : '';
  switch (source) {
    case 'specimen_baseline':
      return 'Decimal Baseline Verified';
    case 'firestore_cache':
      return `Firestore Verified Cache${suffix}`;
    case 'in_cloud':
    case 'on_device':
    case 'optical_salience':
      return `Gemini Flash + Python${suffix}`;
  }
}

export function formatSidePanelStatus(source: VerifiedInferenceSource): string {
  switch (source) {
    case 'on_device':
      return 'Nano On-Device';
    case 'in_cloud':
      return 'Hybrid Cloud';
    case 'firestore_cache':
      return 'Verified Cache';
    case 'optical_salience':
    case 'specimen_baseline':
      return 'Local Shield';
  }
}

export function formatModalRuntimeSubtitle(params: {
  source: VerifiedInferenceSource;
  modelUsed: string;
  latencyMs: number;
}): string {
  const { source, modelUsed, latencyMs } = params;
  switch (source) {
    case 'specimen_baseline':
      return 'Pre-Verified Specimen Baseline · Click Re-Verify Live to execute fresh Cloud Python';
    case 'firestore_cache':
      return `Cloud Firestore Verified Cache · ${latencyMs} ms`;
    case 'in_cloud':
    case 'on_device':
    case 'optical_salience':
      return `Firebase AI Logic · Cloud Python Sandbox · ${modelUsed} · ${latencyMs} ms`;
  }
}
