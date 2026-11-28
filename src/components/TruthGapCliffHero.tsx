import React from 'react';
import { ArrowRight, Check } from 'lucide-react';
import type { CloudContractActuaryReport } from '../core/types.ts';

interface TruthGapCliffHeroProps {
  report: CloudContractActuaryReport;
  addonRemovedSavings?: number;
  onOpenProofModal: () => void;
}

function formatMoney(symbol: string, amount: number): string {
  const safe = Math.max(0, amount);
  const formatted = Number.isInteger(safe)
    ? safe.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
    : safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${symbol}${formatted}`;
}

export const TruthGapCliffHero: React.FC<TruthGapCliffHeroProps> = ({
  report,
  addonRemovedSavings = 0,
  onOpenProofModal,
}) => {
  const adjustedAmbush = Math.max(0, Number((report.ambushLiabilityAmount - addonRemovedSavings).toFixed(2)));
  const adjustedAnnual = Math.max(
    adjustedAmbush,
    Number((report.annualMaxExposure - addonRemovedSavings * 12).toFixed(2)),
  );

  // Compute proportional cutoff X inside the magnified [48..390] Trial Window (width = 342px)
  const windowDays = Math.max(2, report.windowEndDay || 14);
  const clampedCutoff = Math.max(1, Math.min(windowDays - 1, report.safeCutoffDay));
  const ratio = clampedCutoff / windowDays;
  const cutoffX = Math.round(48 + Math.max(0.28, Math.min(0.64, ratio)) * 342);
  const safeWidth = cutoffX - 48;
  const trapWidth = 390 - cutoffX;
  const safeCenterX = Math.round(48 + safeWidth / 2);
  const trapCenterX = Math.round(cutoffX + trapWidth / 2);

  const isHourWindow = /24h|hour/i.test(report.safeCutoffLabel) || /24-Hour/i.test(report.windowBannerLabel);
  const ambushHeadline = isHourWindow
    ? `${report.lockTriggerRuleTag}: Owe ${formatMoney(report.currencySymbol, adjustedAmbush)}`
    : `Day ${report.ambushDay} Ambush: Owe ${formatMoney(report.currencySymbol, adjustedAmbush)}`;
  const ambushSubline = isHourWindow
    ? 'Penalty + non-refundable add-on lock'
    : `Inside window, missed ${Math.max(1, windowDays - report.safeCutoffDay)}-day notice`;

  const step1Y = 64;
  const step2Y = adjustedAnnual > adjustedAmbush * 1.05 ? 50 : 64;
  const step3Y = adjustedAnnual > adjustedAmbush * 1.15 ? 36 : step2Y;

  return (
    <div className="cs-actuary-stack" data-testid="truth-gap-hero">
      {/* 1. Direct Truth-Gap Collision: Advertised Claim vs Actual Contract Liability */}
      <div className="cs-collision-banner">
        <div>
          <div className="cs-col-kicker">Advertised Claim</div>
          <div className="cs-claim-amount mono">{report.advertisedPriceLabel}</div>
          <div className="cs-claim-sub">{report.advertisedPromiseSub}</div>
        </div>

        <div className="cs-collision-bridge">
          <span className="mono">{report.lockTriggerRuleTag}</span>
          <ArrowRight size={22} strokeWidth={2.5} aria-hidden="true" />
        </div>

        <div>
          <div className="cs-col-kicker vermilion">Actual Contract Liability</div>
          <div className="cs-reality-amount mono" data-testid="ambush-amount">
            {formatMoney(report.currencySymbol, adjustedAmbush)}
          </div>
          <div className="cs-reality-sub">{report.ambushSummarySub}</div>
        </div>
      </div>

      {/* 2. Focus + Break-Axis 90-Degree Trial Ambush Cliff SVG (Every <text> >= 13.5px) */}
      <div className="cs-cliff-chart-card">
        <svg
          viewBox="0 0 600 188"
          width="100%"
          height="188"
          role="img"
          aria-label={`Billing liability cliff jumping from ${report.advertisedPriceLabel} to ${formatMoney(report.currencySymbol, adjustedAmbush)}`}
        >
          {/* Top Advertised Window Bracket */}
          <path
            d="M 48 26 L 48 18 L 390 18 L 390 26"
            fill="none"
            stroke="#7C828D"
            strokeWidth="1.6"
          />
          <text
            x="219"
            y="14"
            textAnchor="middle"
            fontSize="13.5"
            fontWeight="700"
            fill="#525760"
            fontFamily="Inter, sans-serif"
          >
            {report.windowBannerLabel}
          </text>

          {/* Horizontal Baseline */}
          <line x1="48" y1="152" x2="576" y2="152" stroke="#D5D7DD" strokeWidth="1.5" />

          {/* Safe Cancellation Window */}
          <rect x="48" y="34" width={safeWidth} height="118" fill="#EAF6F2" rx="6" />
          <text
            x={safeCenterX}
            y="126"
            textAnchor="middle"
            fontSize="13.5"
            fontWeight="700"
            fill="#0D7A5F"
            fontFamily="Inter, sans-serif"
          >
            Safe Window
          </text>
          <text
            x={safeCenterX}
            y="144"
            textAnchor="middle"
            fontSize="13.5"
            fontWeight="700"
            fill="#0D7A5F"
            fontFamily="JetBrains Mono, monospace"
          >
            {report.advertisedPriceLabel}
          </text>

          {/* Trap Ambush Zone Inside Advertised Trial */}
          <rect x={cutoffX} y={step1Y} width={trapWidth} height={152 - step1Y} fill="#FDF1F0" />
          <text
            x={trapCenterX}
            y="96"
            textAnchor="middle"
            fontSize="14"
            fontWeight="700"
            fill="#C8322B"
            fontFamily="Inter, sans-serif"
          >
            {ambushHeadline}
          </text>
          <text
            x={trapCenterX}
            y="116"
            textAnchor="middle"
            fontSize="13.5"
            fontWeight="500"
            fill="#7C2D12"
            fontFamily="Inter, sans-serif"
          >
            {ambushSubline}
          </text>

          {/* Post-Break Monthly Step Staircase Fill */}
          <path
            d={`M 412 ${step1Y} L 465 ${step1Y} L 465 ${step2Y} L 520 ${step2Y} L 520 ${step3Y} L 576 ${step3Y} L 576 152 L 412 152 Z`}
            fill="#FDF1F0"
            opacity="0.55"
          />

          {/* Safe Flat Trajectory */}
          <line x1="48" y1="150" x2={cutoffX} y2="150" stroke="#0D7A5F" strokeWidth="4" />

          {/* 90-Degree Vertical Ambush Cliff Wall */}
          <path
            d={`M ${cutoffX} 150 L ${cutoffX} ${step1Y} L 390 ${step1Y}`}
            fill="none"
            stroke="#C8322B"
            strokeWidth="4"
            strokeLinejoin="round"
          />

          {/* Break-Axis // Symbol + Post-Window Staircase */}
          <text
            x="401"
            y="156"
            textAnchor="middle"
            fontSize="14"
            fontWeight="700"
            fill="#7C828D"
            fontFamily="JetBrains Mono, monospace"
          >
            //
          </text>
          <path
            d={`M 412 ${step1Y} L 465 ${step1Y} L 465 ${step2Y} L 520 ${step2Y} L 520 ${step3Y} L 576 ${step3Y}`}
            fill="none"
            stroke="#C8322B"
            strokeWidth="3.2"
            strokeLinejoin="round"
          />
          <text
            x="574"
            y={Math.max(26, step3Y - 8)}
            textAnchor="end"
            fontSize="13.5"
            fontWeight="700"
            fill="#C8322B"
            fontFamily="JetBrains Mono, monospace"
          >
            {formatMoney(report.currencySymbol, Math.round(adjustedAnnual))}/yr
          </text>

          {/* Cutoff & Cliff Anchor Dots */}
          <circle cx={cutoffX} cy="150" r="6" fill="#0D7A5F" stroke="#FFFFFF" strokeWidth="2" />
          <circle cx={cutoffX} cy={step1Y} r="6.5" fill="#C8322B" stroke="#FFFFFF" strokeWidth="2" />

          {/* X-Axis Labels (All >= 13.5px) */}
          <text
            x="48"
            y="175"
            fontSize="13.5"
            fontWeight="600"
            fill="#525760"
            fontFamily="Inter, sans-serif"
          >
            {isHourWindow ? '0h' : 'Day 0'}
          </text>
          <text
            x={cutoffX}
            y="175"
            textAnchor="middle"
            fontSize="14"
            fontWeight="700"
            fill="#0D7A5F"
            fontFamily="Inter, sans-serif"
          >
            {report.safeCutoffLabel}
          </text>
          <text
            x="390"
            y="175"
            textAnchor="end"
            fontSize="13.5"
            fontWeight="600"
            fill="#525760"
            fontFamily="Inter, sans-serif"
          >
            {isHourWindow ? 'Hour 25+' : `Day ${windowDays}`}
          </text>
          <text
            x="576"
            y="175"
            textAnchor="end"
            fontSize="13.5"
            fontWeight="600"
            fill="#7C828D"
            fontFamily="Inter, sans-serif"
          >
            Month 12
          </text>
        </svg>
      </div>

      {/* 3. One-Line Verbatim Smoking Gun + Interactive Python Proof Pill */}
      <div className="cs-smoking-gun-bar">
        <p className="cs-smoking-quote">“{report.smokingGunQuote}”</p>
        <button
          type="button"
          className="cs-verified-pill-btn mono"
          onClick={onOpenProofModal}
          data-testid="open-python-proof-btn"
        >
          <Check size={15} strokeWidth={2.6} color="#0D7A5F" aria-hidden="true" />
          <span>Python Verified</span>
        </button>
      </div>
    </div>
  );
};
