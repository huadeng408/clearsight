import React from 'react';
import { ArrowRight, Check, ShieldCheck } from 'lucide-react';
import {
  computeAdjustedCliffMetrics,
  type AddonRecurrence,
} from '../core/billingCliffEngine.ts';
import type { BillingPeriod, CloudContractActuaryReport } from '../core/types.ts';

interface TruthGapCliffHeroProps {
  report: CloudContractActuaryReport;
  addonRemovedSavings?: number;
  billingPeriod?: BillingPeriod;
  addonRecurrence?: AddonRecurrence;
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
  billingPeriod,
  addonRecurrence,
  onOpenProofModal,
}) => {
  if (report.noContractFound || report.ambushLiabilityAmount <= 0) {
    return (
      <div className="cs-standby-panel" data-testid="no-contract-panel">
        <div className="cs-standby-icon" style={{ background: 'var(--jade-bg)', color: 'var(--jade)' }}>
          <ShieldCheck size={25} />
        </div>
        <h3 className="cs-standby-title">No Subscription Billing Cliff Found</h3>
        <p className="cs-standby-copy">
          Cloud Python audited the target source and found zero recurring subscription locks or
          early-termination penalties.
        </p>
        <button
          type="button"
          className="cs-verified-pill-btn mono"
          onClick={onOpenProofModal}
          data-testid="open-python-proof-btn"
        >
          <Check size={15} strokeWidth={2.6} color="#0D7A5F" aria-hidden="true" />
          <span>View Python Audit Proof</span>
        </button>
      </div>
    );
  }

  const { adjustedAmbush, adjustedAnnual, adjustedSummarySub } = computeAdjustedCliffMetrics(
    report,
    addonRemovedSavings,
    { billingPeriod, addonRecurrence },
  );

  const isHourWindow = report.windowUnit === 'hours';
  const windowUnits = Math.max(2, report.windowEndDay || 14);
  const isFullWindowSafe = report.safeCutoffDay >= windowUnits;

  const bracketEndX = isFullWindowSafe ? 256 : 348;
  const cutoffX = isFullWindowSafe
    ? bracketEndX
    : Math.round(
        40 +
          Math.max(0.35, Math.min(0.45, Math.max(1, report.safeCutoffDay) / windowUnits)) *
            (bracketEndX - 40),
      );

  const safeWidth = cutoffX - 40;
  const trapZoneEndX = isFullWindowSafe ? 504 : bracketEndX;
  const trapWidth = trapZoneEndX - cutoffX;
  const safeCenterX = Math.round(40 + safeWidth / 2);
  const trapCenterX = Math.round(cutoffX + trapWidth / 2);

  const bracketHeaderText = isFullWindowSafe
    ? isHourWindow
      ? `Advertised ${windowUnits}h Free Window`
      : `Advertised ${windowUnits}-Day Free Window`
    : report.windowBannerLabel;

  const ambushHeadline = isHourWindow
    ? `Hr ${report.ambushDay}+: ${formatMoney(report.currencySymbol, adjustedAmbush)}`
    : `Day ${report.ambushDay}: ${formatMoney(report.currencySymbol, adjustedAmbush)}`;
  const ambushSubline = isHourWindow
    ? `Past ${report.safeCutoffDay}h free window`
    : isFullWindowSafe
      ? `Locked after Day ${report.safeCutoffDay}`
      : `Missed ${Math.max(1, windowUnits - report.safeCutoffDay)}-day notice`;

  const step1Y = 66;
  const step2Y = adjustedAnnual > adjustedAmbush * 1.05 ? 52 : 66;
  const step3Y = adjustedAnnual > adjustedAmbush * 1.15 ? 38 : step2Y;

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
          <div className="cs-reality-sub">{adjustedSummarySub}</div>
        </div>
      </div>

      {/* 2. Focus + Break-Axis 90-Degree Trial Ambush Cliff SVG (viewBox 520, all <text> >= 14.5px) */}
      <div className="cs-cliff-chart-card">
        <svg
          viewBox="0 0 520 192"
          width="100%"
          height="192"
          role="img"
          aria-label={`Billing liability cliff jumping from ${report.advertisedPriceLabel} to ${formatMoney(report.currencySymbol, adjustedAmbush)}`}
        >
          <path
            d={`M 40 28 L 40 20 L ${bracketEndX} 20 L ${bracketEndX} 28`}
            fill="none"
            stroke="#7C828D"
            strokeWidth="1.6"
          />
          <text
            x={Math.round((40 + bracketEndX) / 2)}
            y="15"
            textAnchor="middle"
            fontSize="14.5"
            fontWeight="700"
            fill="#525760"
            fontFamily="Inter, sans-serif"
          >
            {bracketHeaderText}
          </text>

          <line x1="40" y1="154" x2="504" y2="154" stroke="#D5D7DD" strokeWidth="1.5" />

          {/* Safe Window */}
          <rect x="40" y="36" width={safeWidth} height="118" fill="#EAF6F2" rx="6" />
          <text
            x={safeCenterX}
            y="126"
            textAnchor="middle"
            fontSize="14.5"
            fontWeight="700"
            fill="#0D7A5F"
            fontFamily="Inter, sans-serif"
          >
            Safe Exit
          </text>
          <text
            x={safeCenterX}
            y="145"
            textAnchor="middle"
            fontSize="14.5"
            fontWeight="700"
            fill="#0D7A5F"
            fontFamily="JetBrains Mono, monospace"
          >
            {report.advertisedPriceLabel}
          </text>

          {/* Trap Ambush Zone */}
          <rect x={cutoffX} y={step1Y} width={trapWidth} height={154 - step1Y} fill="#FDF1F0" />
          <text
            x={trapCenterX}
            y="102"
            textAnchor="middle"
            fontSize="14.5"
            fontWeight="700"
            fill="#C8322B"
            fontFamily="Inter, sans-serif"
          >
            {ambushHeadline}
          </text>
          <text
            x={trapCenterX}
            y="123"
            textAnchor="middle"
            fontSize="14.5"
            fontWeight="500"
            fill="#7C2D12"
            fontFamily="Inter, sans-serif"
          >
            {ambushSubline}
          </text>

          {!isFullWindowSafe && (
            <>
              <path
                d={`M 370 ${step1Y} L 414 ${step1Y} L 414 ${step2Y} L 458 ${step2Y} L 458 ${step3Y} L 504 ${step3Y} L 504 154 L 370 154 Z`}
                fill="#FDF1F0"
                opacity="0.55"
              />
              <text
                x="359"
                y="158"
                textAnchor="middle"
                fontSize="14.5"
                fontWeight="700"
                fill="#7C828D"
                fontFamily="JetBrains Mono, monospace"
              >
                //
              </text>
              <path
                d={`M 370 ${step1Y} L 414 ${step1Y} L 414 ${step2Y} L 458 ${step2Y} L 458 ${step3Y} L 504 ${step3Y}`}
                fill="none"
                stroke="#C8322B"
                strokeWidth="3.2"
                strokeLinejoin="round"
              />
            </>
          )}

          {/* Safe Flat Line */}
          <line x1="40" y1="152" x2={cutoffX} y2="152" stroke="#0D7A5F" strokeWidth="4" />

          {/* 90-Degree Vertical Ambush Cliff Wall */}
          <path
            d={
              isFullWindowSafe
                ? `M ${cutoffX} 152 L ${cutoffX} ${step1Y} L 430 ${step1Y} L 430 ${step2Y} L 504 ${step2Y}`
                : `M ${cutoffX} 152 L ${cutoffX} ${step1Y} L ${bracketEndX} ${step1Y}`
            }
            fill="none"
            stroke="#C8322B"
            strokeWidth="4"
            strokeLinejoin="round"
          />

          <text
            x="502"
            y={Math.max(28, (isFullWindowSafe ? step2Y : step3Y) - 8)}
            textAnchor="end"
            fontSize="14.5"
            fontWeight="700"
            fill="#C8322B"
            fontFamily="JetBrains Mono, monospace"
          >
            {formatMoney(report.currencySymbol, Math.round(adjustedAnnual))}
            {isHourWindow ? ' max' : '/yr'}
          </text>

          <circle cx={cutoffX} cy="152" r="6" fill="#0D7A5F" stroke="#FFFFFF" strokeWidth="2" />
          <circle cx={cutoffX} cy={step1Y} r="6.5" fill="#C8322B" stroke="#FFFFFF" strokeWidth="2" />

          {/* X-Axis Labels (All >= 14.5px) */}
          <text
            x="40"
            y="179"
            fontSize="14.5"
            fontWeight="600"
            fill="#525760"
            fontFamily="Inter, sans-serif"
          >
            {isHourWindow ? '0h' : 'Day 0'}
          </text>
          <text
            x={cutoffX}
            y="179"
            textAnchor="middle"
            fontSize="14.5"
            fontWeight="700"
            fill="#0D7A5F"
            fontFamily="Inter, sans-serif"
          >
            {report.safeCutoffLabel}
          </text>
          {!isFullWindowSafe && (
            <text
              x={bracketEndX}
              y="179"
              textAnchor="end"
              fontSize="14.5"
              fontWeight="600"
              fill="#525760"
              fontFamily="Inter, sans-serif"
            >
              {isHourWindow ? `${windowUnits}h` : `Day ${windowUnits}`}
            </text>
          )}
          <text
            x="504"
            y="179"
            textAnchor="end"
            fontSize="14.5"
            fontWeight="600"
            fill="#7C828D"
            fontFamily="Inter, sans-serif"
          >
            {isHourWindow ? `After ${windowUnits}h` : 'Mo 12'}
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
