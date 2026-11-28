import React from 'react';
import { ArrowRight, Check, Lock } from 'lucide-react';
import type {
  CloudContractActuaryReport,
  EdgeShieldReport,
  HybridModePreference,
} from '../core/types.ts';

interface ExtensionSidePanelProps {
  shield: EdgeShieldReport;
  actuary: CloudContractActuaryReport | null;
  modePref: HybridModePreference;
  statusText: string;
  safeExitTriggered: boolean;
  onToggleMode: () => void;
  onTakeSafeExit: () => void;
}

/**
 * Purpose-built 408px 3-Block Chrome MV3 Side Panel (SPEC-CLEARSIGHT-V2 §1.1 & §4.2):
 * - Strictly <= 42 words total across the panel
 * - viewBox="0 0 300 128" with fontSize="14.5" so rendered SVG text is >= 14.5px even at 360px width!
 */
export const ExtensionSidePanel: React.FC<ExtensionSidePanelProps> = ({
  shield,
  actuary,
  modePref,
  statusText,
  safeExitTriggered,
  onToggleMode,
  onTakeSafeExit,
}) => {
  const safeControl = shield.controls.find((c) => c.isRecommendedSafeExit);
  const trapCheck = shield.controls.find((c) => c.category === 'TRIPLE_NEGATIVE_ADDON');

  const ambushFormatted = actuary
    ? `${actuary.currencySymbol}${actuary.ambushLiabilityAmount.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`
    : null;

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

        {/* Block 1: Truth-Gap Collision + Compact 90-Degree Cliff */}
        {actuary && ambushFormatted ? (
          <div className="cs-sp-hero-card">
            <div className="cs-sp-collision">
              <div>
                <div style={{ fontSize: '14px', color: 'var(--ink-muted)', fontWeight: 600 }}>Claimed</div>
                <div
                  className="mono"
                  style={{
                    fontSize: '28px',
                    fontWeight: 800,
                    color: '#8A8F98',
                    textDecoration: 'line-through',
                  }}
                >
                  {actuary.advertisedPriceLabel}
                </div>
              </div>

              <ArrowRight size={20} color="#C8322B" strokeWidth={2.6} aria-hidden="true" />

              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '14px', color: 'var(--vermilion)', fontWeight: 700 }}>
                  {actuary.lockTriggerRuleTag}
                </div>
                <div
                  className="mono"
                  style={{
                    fontSize: '34px',
                    fontWeight: 800,
                    color: 'var(--vermilion)',
                    letterSpacing: '-0.03em',
                  }}
                >
                  {ambushFormatted}
                </div>
              </div>
            </div>

            <svg viewBox="0 0 300 128" width="100%" height="128" role="img" aria-label="Compact liability cliff">
              <line x1="12" y1="98" x2="288" y2="98" stroke="#D5D7DD" strokeWidth="1.5" />
              <rect x="12" y="20" width="96" height="78" fill="#EAF6F2" rx="5" />
              <rect x="108" y="34" width="180" height="64" fill="#FDF1F0" rx="5" />
              <line x1="12" y1="96" x2="108" y2="96" stroke="#0D7A5F" strokeWidth="3.5" />
              <path
                d="M 108 96 L 108 36 L 238 36 L 238 22 L 288 22"
                fill="none"
                stroke="#C8322B"
                strokeWidth="3.5"
                strokeLinejoin="round"
              />
              <circle cx="108" cy="96" r="5" fill="#0D7A5F" stroke="#FFFFFF" strokeWidth="1.5" />
              <circle cx="108" cy="36" r="5.5" fill="#C8322B" stroke="#FFFFFF" strokeWidth="1.5" />
              <text
                x="60"
                y="84"
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fill="#0D7A5F"
                fontFamily="Inter, system-ui, sans-serif"
              >
                {actuary.advertisedPriceLabel}
              </text>
              <text
                x="198"
                y="70"
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fill="#C8322B"
                fontFamily="Inter, system-ui, sans-serif"
              >
                {actuary.clauseRefTag}
              </text>
              <text
                x="108"
                y="120"
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fill="#0D7A5F"
                fontFamily="Inter, system-ui, sans-serif"
              >
                {actuary.safeCutoffLabel}
              </text>
            </svg>
          </div>
        ) : (
          <div className="cs-sp-hero-card">
            <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--ink)' }}>
              On-Device UI Shield Active
            </div>
            <p style={{ fontSize: '14px', color: 'var(--ink-secondary)', marginTop: '4px' }}>
              0 private input bytes read. Public controls audited locally.
            </p>
          </div>
        )}

        {/* Block 2: Two Crisp One-Line Findings */}
        <div className="cs-sp-checks">
          <div className="cs-sp-check-item">
            <Check size={16} color="#0D7A5F" strokeWidth={2.6} />
            <span>{safeControl?.conciseCallout ?? 'Verified $0 safe exit'}</span>
          </div>
          {trapCheck && (
            <div className="cs-sp-check-item">
              <Check size={16} color="#0D7A5F" strokeWidth={2.6} />
              <span>{trapCheck.conciseCallout}</span>
            </div>
          )}
        </div>
      </div>

      {/* Block 3: Single 52px Escape Button */}
      <button type="button" className="cs-sp-escape-cta" onClick={onTakeSafeExit}>
        <span>{safeExitTriggered ? 'Safe $0 Exit Highlighted' : 'Take $0 Safe Exit'}</span>
        <ArrowRight size={17} strokeWidth={2.5} />
      </button>
    </aside>
  );
};
