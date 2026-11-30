import React from 'react';
import { ArrowRight, Check, Lock } from 'lucide-react';
import type {
  CloudContractActuaryReport,
  EdgeShieldReport,
  HybridModePreference,
  SidePanelActuaryState,
} from '../core/types.ts';

interface ExtensionSidePanelProps {
  shield: EdgeShieldReport | null;
  actuary: CloudContractActuaryReport | null;
  actuaryState?: SidePanelActuaryState;
  modePref: HybridModePreference;
  statusText: string;
  emptyReason?: string;
  safeExitTriggered: boolean;
  onToggleMode: () => void;
  onTakeSafeExit: () => void;
}

function capWords(text: string, maxWords = 9): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  return words.slice(0, maxWords).join(' ');
}

function resolveNonCliffHeroCopy(
  actuaryState: SidePanelActuaryState | undefined,
  modePref: HybridModePreference,
): { title: string; body: string } {
  const effective =
    modePref === 'only_on_device' ? 'airgap_local_only' : (actuaryState ?? 'no_terms_detected');
  switch (effective) {
    case 'airgap_local_only':
      return {
        title: 'Strict Air-Gap Active',
        body: 'UI shielded locally (0 bytes sent).',
      };
    case 'airlock_blocked':
      return {
        title: 'Fail-Closed Airlock Active',
        body: 'Blocked unverified or encrypted contract locally.',
      };
    case 'auditing_terms':
      return {
        title: 'Auditing Fine Print…',
        body: 'Running Cloud Python contract verification.',
      };
    case 'actuary_unavailable':
      return {
        title: 'UI Controls Shielded',
        body: 'Cloud actuary unavailable — check in Web Studio.',
      };
    case 'verified_no_cliff':
      return {
        title: 'Contract Terms Audited',
        body: '0 input bytes read. No billing cliff found.',
      };
    case 'no_terms_detected':
    case 'idle':
    case 'verified_cliff':
    default:
      return {
        title: 'UI Controls Shielded',
        body: 'Drop contract PDF or URL in Web Studio.',
      };
  }
}

/**
 * Purpose-built 408px 3-Block Chrome MV3 Side Panel (SPEC-CLEARSIGHT-V2 §1.1 & §4.2):
 * - Strictly <= 42 words total across the panel
 * - Zero fake fallback numbers on non-offer or restricted tabs
 * - System geometric tabular numerals (zero monospace decimal-point kerning gaps)
 * - viewBox="0 0 300 128" with fontSize="14.5" and >=164px right-box width so labels never clip!
 */
export const ExtensionSidePanel: React.FC<ExtensionSidePanelProps> = ({
  shield,
  actuary,
  actuaryState,
  modePref,
  statusText,
  emptyReason,
  safeExitTriggered,
  onToggleMode,
  onTakeSafeExit,
}) => {
  const safeControl = shield?.controls.find((c) => c.isRecommendedSafeExit) ?? null;
  const trapCheck =
    shield?.controls.find(
      (c) =>
        c.category === 'TRIPLE_NEGATIVE_ADDON' ||
        (c.category === 'BUNDLED_CONTRACT_LOCK' &&
          /\b(checked|pre-checked|pre-selected|decoded|checkbox)\b/i.test(c.conciseCallout)),
    ) ?? null;
  const secondaryFinding =
    trapCheck ??
    shield?.controls.find(
      (c) =>
        c.category === 'BUNDLED_CONTRACT_LOCK' &&
        !c.isRecommendedSafeExit &&
        c.controlId !== safeControl?.controlId,
    ) ??
    null;

  const validActuary =
    modePref !== 'only_on_device' &&
    actuary &&
    !actuary.noContractFound &&
    actuary.ambushLiabilityAmount > 0
      ? actuary
      : null;
  const ambushFormatted = validActuary
    ? `${validActuary.currencySymbol}${validActuary.ambushLiabilityAmount.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`
    : null;

  const isPostWindowCliff = validActuary
    ? validActuary.safeCutoffDay >= validActuary.windowEndDay
    : false;
  // Keep spCliffX <= 124 so right zone (288 - spCliffX >= 164px) fits 14.5px clause tags cleanly
  const spCliffX = isPostWindowCliff ? 124 : 108;

  return (
    <aside className="cs-sp-shell" aria-label="ClearSight Chrome Side Panel">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div className="cs-sp-topbar">
          <div className="cs-brand" style={{ fontSize: '17px' }}>
            <span className="cs-brand-mark" style={{ width: '28px', height: '28px' }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </span>
            <span>ClearSight</span>
          </div>

          <button
            type="button"
            className="cs-engine-pill edge-on"
            style={{ border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
            onClick={onToggleMode}
            title="Toggle Hybrid vs Strict On-Device Air-Gap"
          >
            <Lock size={13} />
            <span>{modePref === 'only_on_device' ? 'Offline Air-Gap' : statusText}</span>
          </button>
        </div>

        {/* Block 1: Truth-Gap Collision + Compact 90-Degree Cliff (or Honest Non-Offer State) */}
        {validActuary && ambushFormatted ? (
          <div className="cs-sp-hero-card">
            <div className="cs-sp-collision">
              <div>
                <div style={{ fontSize: '14px', color: 'var(--ink-muted)', fontWeight: 600 }}>Claimed</div>
                <div
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontVariantNumeric: 'tabular-nums',
                    fontSize: '28px',
                    fontWeight: 800,
                    color: '#8A8F98',
                    textDecoration: 'line-through',
                    letterSpacing: '-0.02em',
                  }}
                >
                  {validActuary.advertisedPriceLabel}
                </div>
              </div>

              <ArrowRight size={20} color="#C8322B" strokeWidth={2.6} aria-hidden="true" />

              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '14px', color: 'var(--vermilion)', fontWeight: 700 }}>
                  {capWords(validActuary.lockTriggerRuleTag, 4)}
                </div>
                <div
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontVariantNumeric: 'tabular-nums',
                    fontSize: '34px',
                    fontWeight: 800,
                    color: 'var(--vermilion)',
                    letterSpacing: '-0.025em',
                  }}
                >
                  {ambushFormatted}
                </div>
              </div>
            </div>

            <svg viewBox="0 0 300 128" width="100%" height="128" role="img" aria-label="Compact liability cliff">
              <line x1="12" y1="98" x2="288" y2="98" stroke="#D5D7DD" strokeWidth="1.5" />
              <rect x="12" y="20" width={spCliffX - 12} height="78" fill="#EAF6F2" rx="5" />
              <rect x={spCliffX} y="34" width={288 - spCliffX} height="64" fill="#FDF1F0" rx="5" />
              <line x1="12" y1="96" x2={spCliffX} y2="96" stroke="#0D7A5F" strokeWidth="3.5" />
              <path
                d={`M ${spCliffX} 96 L ${spCliffX} 36 L 244 36 L 244 22 L 288 22`}
                fill="none"
                stroke="#C8322B"
                strokeWidth="3.5"
                strokeLinejoin="round"
              />
              <circle cx={spCliffX} cy="96" r="5" fill="#0D7A5F" stroke="#FFFFFF" strokeWidth="1.5" />
              <circle cx={spCliffX} cy="36" r="5.5" fill="#C8322B" stroke="#FFFFFF" strokeWidth="1.5" />
              <text
                x={Math.round((12 + spCliffX) / 2)}
                y="84"
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fill="#0D7A5F"
                fontFamily="Inter, system-ui, sans-serif"
              >
                {validActuary.advertisedPriceLabel}
              </text>
              <text
                x={Math.round((spCliffX + 288) / 2)}
                y="70"
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fill="#C8322B"
                fontFamily="Inter, system-ui, sans-serif"
              >
                {capWords(validActuary.clauseRefTag, 3).slice(0, 14)}
              </text>
              <text
                x={spCliffX}
                y="120"
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fill="#0D7A5F"
                fontFamily="Inter, system-ui, sans-serif"
              >
                {capWords(validActuary.safeCutoffLabel, 3)}
              </text>
            </svg>
          </div>
        ) : shield ? (
          (() => {
            const heroCopy = resolveNonCliffHeroCopy(actuaryState, modePref);
            return (
              <div className="cs-sp-hero-card">
                <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--ink)' }}>
                  {heroCopy.title}
                </div>
                <p style={{ fontSize: '14px', color: 'var(--ink-secondary)', marginTop: '4px' }}>
                  {heroCopy.body}
                </p>
              </div>
            );
          })()
        ) : (
          <div className="cs-sp-hero-card">
            <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--ink)' }}>
              No Subscription Trap Active
            </div>
            <p style={{ fontSize: '14px', color: 'var(--ink-secondary)', marginTop: '4px' }}>
              {emptyReason ?? 'Open a checkout offer tab to scan.'}
            </p>
          </div>
        )}

        {/* Block 2: Two Crisp One-Line Findings */}
        {shield && (
          <div className="cs-sp-checks">
            {safeControl && (
              <div className="cs-sp-check-item">
                <Check size={16} color="#0D7A5F" strokeWidth={2.6} />
                <span>{capWords(safeControl.conciseCallout, 7)}</span>
              </div>
            )}
            {secondaryFinding && (
              <div className="cs-sp-check-item">
                <Check size={16} color="#0D7A5F" strokeWidth={2.6} />
                <span>{capWords(secondaryFinding.conciseCallout, 7)}</span>
              </div>
            )}
            {!safeControl && !secondaryFinding && (
              <div className="cs-sp-check-item">
                <Check size={16} color="#0D7A5F" strokeWidth={2.6} />
                <span>0 dark-pattern controls detected</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Block 3: Single 52px Escape Button */}
      {shield && (safeControl || trapCheck) ? (
        <button type="button" className="cs-sp-escape-cta" onClick={onTakeSafeExit}>
          <span>
            {safeExitTriggered
              ? safeControl
                ? 'Safe $0 Exit Highlighted'
                : 'Trap Add-On Unchecked'
              : 'Take $0 Safe Exit'}
          </span>
          <ArrowRight size={17} strokeWidth={2.5} />
        </button>
      ) : null}
    </aside>
  );
};
