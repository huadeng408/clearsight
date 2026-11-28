import React from 'react';
import { ArrowRight, Check, Crosshair, RefreshCw } from 'lucide-react';
import type { CloudContractActuaryReport, EdgeShieldReport } from '../core/types.ts';

interface ExtensionSidePanelProps {
  shield: EdgeShieldReport;
  actuary: CloudContractActuaryReport;
  statusText: string;
  isBusy: boolean;
  safeExitTriggered: boolean;
  onTakeSafeExit: () => void;
  onPickSection: () => void;
  onReverifyCloud: () => void;
}

export const ExtensionSidePanel: React.FC<ExtensionSidePanelProps> = ({
  shield,
  actuary,
  statusText,
  isBusy,
  safeExitTriggered,
  onTakeSafeExit,
  onPickSection,
  onReverifyCloud,
}) => {
  const safeControl = shield.controls.find((c) => c.isRecommendedSafeExit);
  const trapCheck = shield.controls.find((c) => c.category === 'TRIPLE_NEGATIVE_ADDON');

  const ambushFormatted = `${actuary.currencySymbol}${actuary.ambushLiabilityAmount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  return (
    <aside className="cs-sp-shell" aria-label="ClearSight Chrome Side Panel">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        {/* Compact Header */}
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

          <span className="cs-engine-pill edge-on">{statusText}</span>
        </div>

        {/* Block 1: Truth-Gap Collision + Compact 90-Degree Cliff (All SVG text >= 13.5px) */}
        <div className="cs-sp-hero-card">
          <div className="cs-sp-collision">
            <div>
              <div style={{ fontSize: '13.5px', color: 'var(--ink-muted)', fontWeight: 600 }}>Claimed</div>
              <div
                className="mono"
                style={{
                  fontSize: '30px',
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
              <div style={{ fontSize: '13.5px', color: 'var(--vermilion)', fontWeight: 700 }}>
                Day {actuary.ambushDay} Cliff
              </div>
              <div
                className="mono"
                style={{
                  fontSize: '36px',
                  fontWeight: 800,
                  color: 'var(--vermilion)',
                  letterSpacing: '-0.03em',
                }}
              >
                {ambushFormatted}
              </div>
            </div>
          </div>

          <svg viewBox="0 0 340 128" width="100%" height="128" role="img" aria-label="Compact liability cliff">
            <line x1="16" y1="98" x2="326" y2="98" stroke="#D5D7DD" strokeWidth="1.5" />
            <rect x="16" y="20" width="102" height="78" fill="#EAF6F2" rx="5" />
            <rect x="118" y="34" width="208" height="64" fill="#FDF1F0" rx="5" />
            <line x1="16" y1="96" x2="118" y2="96" stroke="#0D7A5F" strokeWidth="3.5" />
            <path
              d="M 118 96 L 118 36 L 268 36 L 268 22 L 326 22"
              fill="none"
              stroke="#C8322B"
              strokeWidth="3.5"
              strokeLinejoin="round"
            />
            <circle cx="118" cy="96" r="5" fill="#0D7A5F" stroke="#FFFFFF" strokeWidth="1.5" />
            <circle cx="118" cy="36" r="5.5" fill="#C8322B" stroke="#FFFFFF" strokeWidth="1.5" />
            <text
              x="67"
              y="84"
              textAnchor="middle"
              fontSize="13.5"
              fontWeight="700"
              fill="#0D7A5F"
              fontFamily="Inter, sans-serif"
            >
              {actuary.advertisedPriceLabel}
            </text>
            <text
              x="222"
              y="70"
              textAnchor="middle"
              fontSize="13.5"
              fontWeight="700"
              fill="#C8322B"
              fontFamily="Inter, sans-serif"
            >
              {actuary.lockTriggerRuleTag}
            </text>
            <text
              x="118"
              y="119"
              textAnchor="middle"
              fontSize="13.5"
              fontWeight="700"
              fill="#0D7A5F"
              fontFamily="Inter, sans-serif"
            >
              Safe: {actuary.safeCutoffLabel}
            </text>
          </svg>
        </div>

        {/* Block 2: Crisp One-Line Findings */}
        <div className="cs-sp-checks">
          <div className="cs-sp-check-item">
            <Check size={16} color="#0D7A5F" strokeWidth={2.6} />
            <span>{safeControl?.conciseCallout ?? 'Restored hidden $0 exit'}</span>
          </div>
          {trapCheck && (
            <div className="cs-sp-check-item">
              <Check size={16} color="#0D7A5F" strokeWidth={2.6} />
              <span>{trapCheck.conciseCallout}</span>
            </div>
          )}
          <div
            className="cs-sp-check-item"
            style={{
              fontWeight: 500,
              color: 'var(--ink-secondary)',
              fontSize: '13.5px',
              paddingTop: '6px',
              borderTop: '1px solid #F1F2F5',
            }}
          >
            <span>{actuary.clauseRefTag} verified via Cloud Python</span>
          </div>
        </div>
      </div>

      {/* Block 3: Escape Action + Compact Utility Controls */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <button type="button" className="cs-sp-escape-cta" onClick={onTakeSafeExit}>
          <span>{safeExitTriggered ? 'Safe $0 Exit Highlighted' : 'Take $0 Safe Exit'}</span>
          <ArrowRight size={17} strokeWidth={2.5} />
        </button>

        <div className="cs-sp-toolbar-row">
          <button type="button" className="cs-ghost-btn" style={{ flex: 1, justifyContent: 'center' }} onClick={onPickSection}>
            <Crosshair size={14} />
            <span>Pick Section</span>
          </button>
          <button
            type="button"
            className="cs-ghost-btn"
            style={{ flex: 1, justifyContent: 'center' }}
            disabled={isBusy}
            onClick={onReverifyCloud}
          >
            <RefreshCw size={14} />
            <span>{isBusy ? 'Running…' : 'Cloud Python'}</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
