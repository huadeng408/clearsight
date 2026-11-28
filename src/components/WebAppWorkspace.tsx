import React, { useState } from 'react';
import { ArrowRight, Download, Eye, FileText, Lock, RefreshCw } from 'lucide-react';
import { SPECIMENS, specimenToClusterSnapshot, type SpecimenDefinition } from '../core/specimens.ts';
import { sharedHybridClient } from '../core/hybridAiClient.ts';
import type {
  CloudContractActuaryReport,
  EdgeShieldReport,
  HybridModePreference,
  OfferPricingContext,
} from '../core/types.ts';
import { TruthGapCliffHero } from './TruthGapCliffHero.tsx';
import { ActuaryProofModal } from './ActuaryProofModal.tsx';
import { CustomContractModal } from './CustomContractModal.tsx';

export const WebAppWorkspace: React.FC = () => {
  const [activeSpecimenId, setActiveSpecimenId] = useState<SpecimenDefinition['id']>('annual-clawback');
  const [xrayActive, setXrayActive] = useState<boolean>(true);
  const [modePref, setModePref] = useState<HybridModePreference>('prefer_on_device');

  const currentSpec = SPECIMENS[activeSpecimenId];

  const [shieldReport, setShieldReport] = useState<EdgeShieldReport>(currentSpec.seedShield);
  const [actuaryReport, setActuaryReport] = useState<CloudContractActuaryReport>(currentSpec.seedActuary);
  const [activeTermsText, setActiveTermsText] = useState<string>(currentSpec.fullTermsText);
  const [activeOffer, setActiveOffer] = useState<OfferPricingContext>(currentSpec.offerContext);
  const [customBannerTitle, setCustomBannerTitle] = useState<string | null>(null);

  const [addonChecked, setAddonChecked] = useState<boolean>(currentSpec.checkboxDefaultChecked);
  const [safeExitChosen, setSafeExitChosen] = useState<boolean>(false);

  const [isRunningLive, setIsRunningLive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [showProofModal, setShowProofModal] = useState<boolean>(false);
  const [showCustomModal, setShowCustomModal] = useState<boolean>(false);

  const selectSpecimen = (id: SpecimenDefinition['id']) => {
    const spec = SPECIMENS[id];
    setActiveSpecimenId(id);
    setCustomBannerTitle(null);
    setShieldReport(spec.seedShield);
    setActuaryReport(spec.seedActuary);
    setActiveTermsText(spec.fullTermsText);
    setActiveOffer({ ...spec.offerContext });
    setAddonChecked(spec.checkboxDefaultChecked);
    setSafeExitChosen(false);
    setLiveError(null);
    setXrayActive(true);
  };

  const triggerLiveVerification = async (
    overrideOffer?: OfferPricingContext,
    forceFreshCloud = false,
  ) => {
    const targetOffer = overrideOffer ?? activeOffer;
    setIsRunningLive(true);
    setLiveError(null);
    setXrayActive(true);
    try {
      const cluster = specimenToClusterSnapshot(currentSpec);
      cluster.extractedOffer = targetOffer;

      const [liveShield, liveActuary] = await Promise.all([
        sharedHybridClient.runEdgeUiShield(cluster, modePref),
        modePref === 'only_on_device'
          ? Promise.resolve(actuaryReport)
          : sharedHybridClient.runCloudContractActuary({
              offer: targetOffer,
              rawTermsText: activeTermsText,
              forceFreshCloud,
            }),
      ]);
      setShieldReport(liveShield);
      setActuaryReport(liveActuary);
    } catch (err: unknown) {
      setLiveError(String((err as Error)?.message ?? 'Live cloud verification failed.'));
    } finally {
      setIsRunningLive(false);
    }
  };

  const handleSeatDelta = (delta: number) => {
    const nextSeats = Math.max(1, Math.min(25, activeOffer.seats + delta));
    if (nextSeats === activeOffer.seats) return;
    const updatedOffer: OfferPricingContext = { ...activeOffer, seats: nextSeats };
    setActiveOffer(updatedOffer);

    // Immediately scale baseline deterministically for zero-lag responsiveness, and if online allow live re-verify
    const seatRatio = nextSeats / Math.max(1, currentSpec.offerContext.seats);
    const basePart = currentSpec.seedActuary.ambushLiabilityAmount - currentSpec.offerContext.precheckedAddonPrice;
    const scaledAmbush = Number(
      (Math.max(0, basePart) * seatRatio + currentSpec.offerContext.precheckedAddonPrice).toFixed(2),
    );
    setActuaryReport({
      ...currentSpec.seedActuary,
      ambushLiabilityAmount: scaledAmbush,
      annualMaxExposure: Number((currentSpec.seedActuary.annualMaxExposure * seatRatio).toFixed(2)),
      ambushSummarySub: `${nextSeats} seat${nextSeats > 1 ? 's' : ''} · Locked on Day ${currentSpec.seedActuary.ambushDay}`,
    });
  };

  const handleCustomSubmit = async (payload: {
    offerHeadline: string;
    checkoutCopy: string;
    termsText: string;
    externalTermsUrl: string | null;
    pdfBase64NoPrefix: string | null;
    offer: OfferPricingContext;
  }) => {
    setIsRunningLive(true);
    setLiveError(null);
    try {
      const syntheticCluster = specimenToClusterSnapshot(currentSpec);
      syntheticCluster.containerHeading = payload.offerHeadline;
      syntheticCluster.containerLeadCopy = payload.checkoutCopy;
      syntheticCluster.extractedOffer = payload.offer;

      const [liveShield, liveActuary] = await Promise.all([
        sharedHybridClient.runEdgeUiShield(syntheticCluster, modePref),
        sharedHybridClient.runCloudContractActuary({
          offer: payload.offer,
          rawTermsText: payload.termsText,
          externalTermsUrl: payload.externalTermsUrl,
          pdfBase64NoPrefix: payload.pdfBase64NoPrefix,
          forceFreshCloud: false,
        }),
      ]);

      setCustomBannerTitle(payload.offerHeadline);
      setActiveOffer(payload.offer);
      setActiveTermsText(payload.termsText || `External URL: ${payload.externalTermsUrl ?? 'Attached PDF'}`);
      setShieldReport(liveShield);
      setActuaryReport(liveActuary);
      setXrayActive(true);
      setShowCustomModal(false);
    } catch (err: unknown) {
      setLiveError(String((err as Error)?.message ?? 'Custom contract X-Ray failed.'));
    } finally {
      setIsRunningLive(false);
    }
  };

  const addonRemovedSavings = !addonChecked ? activeOffer.precheckedAddonPrice : 0;

  // Stage header badges: STRICTLY Standby (no fake latency numbers!) when xrayActive === false
  const edgePillLabel = !xrayActive
    ? 'Standby'
    : shieldReport.meta.inferenceSource === 'on_device'
      ? `Gemini Nano · Private (${shieldReport.meta.latencyMs}ms)`
      : shieldReport.meta.inferenceSource === 'optical_salience'
        ? `Optical Salience · Air-Gap (${shieldReport.meta.latencyMs}ms)`
        : `Sanitized Shield (${shieldReport.meta.latencyMs}ms)`;

  const cloudPillLabel = !xrayActive
    ? 'Standby'
    : modePref === 'only_on_device'
      ? 'Air-Gap Paused (Local Only)'
      : actuaryReport.meta.inferenceSource === 'firestore_cache'
        ? `Firestore Cache (${actuaryReport.meta.latencyMs}ms)`
        : `Gemini Flash + Python Decimal`;

  const primaryVerdict = shieldReport.controls[0];
  const secondVerdict = shieldReport.controls[1];
  const checkboxVerdict = shieldReport.controls.find((c) => c.category === 'TRIPLE_NEGATIVE_ADDON') ?? secondVerdict;

  return (
    <div className="cs-web-shell">
      {/* Top Centered 1240px Navigation */}
      <nav className="cs-nav" aria-label="ClearSight workspace navigation">
        <div className="cs-brand">
          <span className="cs-brand-mark" aria-hidden="true">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </span>
          <span>ClearSight</span>
        </div>

        <div className="cs-specimen-tabs" role="tablist" aria-label="Dark pattern specimens">
          {(Object.keys(SPECIMENS) as Array<SpecimenDefinition['id']>).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeSpecimenId === id && !customBannerTitle}
              className={`cs-tab-btn ${activeSpecimenId === id && !customBannerTitle ? 'active' : ''}`}
              onClick={() => selectSpecimen(id)}
            >
              {SPECIMENS[id].tabLabel}
            </button>
          ))}
          <button
            type="button"
            className={`cs-tab-btn ${customBannerTitle ? 'active' : ''}`}
            onClick={() => setShowCustomModal(true)}
            data-testid="open-custom-modal-btn"
          >
            Custom Contract X-Ray
          </button>
        </div>

        <div className="cs-nav-actions">
          <button
            type="button"
            className={`cs-ghost-btn ${modePref === 'only_on_device' ? 'jade-outline' : ''}`}
            onClick={() =>
              setModePref((prev) => (prev === 'prefer_on_device' ? 'only_on_device' : 'prefer_on_device'))
            }
            title="Toggle between Prefer On-Device Hybrid mode and Strict Offline On-Device Air-Gap"
          >
            <Lock size={14} />
            <span>{modePref === 'prefer_on_device' ? 'Hybrid Mode' : 'Strict Air-Gap'}</span>
          </button>

          <a
            href="/clearsight-mv3-extension.zip"
            download="clearsight-mv3-extension.zip"
            className="cs-ghost-btn"
          >
            <Download size={14} />
            <span>MV3 Extension (.zip)</span>
          </a>

          <button
            type="button"
            className="cs-ghost-btn"
            onClick={() => setXrayActive((prev) => !prev)}
            data-testid="toggle-before-after-btn"
          >
            <span>{xrayActive ? 'View Raw Trap (Before)' : 'Show Hybrid X-Ray'}</span>
          </button>
        </div>
      </nav>

      {/* Thesis Headline + Smart Omni-Bar */}
      <header className="cs-hero-header">
        <h1 className="cs-hero-headline">
          {customBannerTitle ? (
            <>
              Custom Contract <em>Billing Cliff</em> X-Ray.
            </>
          ) : (
            <>
              {currentSpec.headlineThesisHtml.prefix}
              <em>{currentSpec.headlineThesisHtml.accent}</em>
              {currentSpec.headlineThesisHtml.suffix}
            </>
          )}
        </h1>

        <div className="cs-omni-bar">
          <span className="cs-omni-summary mono">
            {customBannerTitle ?? currentSpec.omniSummary}
          </span>

          <div className="cs-seat-stepper" aria-label="Seat multiplier">
            <button
              type="button"
              className="cs-seat-btn"
              onClick={() => handleSeatDelta(-1)}
              aria-label="Decrease seats"
            >
              -
            </button>
            <span className="mono">{activeOffer.seats} seat{activeOffer.seats > 1 ? 's' : ''}</span>
            <button
              type="button"
              className="cs-seat-btn"
              onClick={() => handleSeatDelta(1)}
              aria-label="Increase seats"
            >
              +
            </button>
          </div>

          <button
            type="button"
            className={`cs-primary-btn ${xrayActive ? 'active-jade' : ''}`}
            disabled={isRunningLive}
            onClick={() => void triggerLiveVerification(activeOffer, false)}
            data-testid="live-verify-omni-btn"
          >
            <RefreshCw size={14} />
            <span>{isRunningLive ? 'Scanning…' : 'Live X-Ray'}</span>
          </button>
        </div>
      </header>

      {/* Dual-Stage Hybrid Showdown Grid */}
      <main className="cs-showdown-grid">
        {/* STAGE 1: ON-DEVICE UI SHIELD */}
        <section className="cs-stage-card" aria-label="Stage 1 On-Device UI Shield">
          <div>
            <div className="cs-stage-header">
              <span className="cs-stage-kicker">
                <span className="cs-step-badge">1</span>
                <span>On-Device UI Shield</span>
              </span>
              <span className={`cs-engine-pill ${xrayActive ? 'edge-on' : ''}`}>{edgePillLabel}</span>
            </div>

            <div className="cs-merchant-top">
              <span className="cs-merchant-brand">
                <span
                  className="cs-merchant-dot"
                  style={{ background: currentSpec.brandGradient }}
                  aria-hidden="true"
                />
                <span>{customBannerTitle ? 'Custom Merchant Checkout' : currentSpec.brandName}</span>
              </span>
              <span className="cs-claim-chip">{currentSpec.claimBadge}</span>
            </div>

            <h2 className="cs-offer-title">{customBannerTitle ?? currentSpec.offerHeadline}</h2>
            <p className="cs-offer-lead">{currentSpec.offerLead}</p>

            {/* Real DOM Input Field Whose .value Is Never Read */}
            <div className="cs-airlock-row">
              <input
                type="text"
                className="cs-private-input-preview mono"
                defaultValue={currentSpec.samplePrivateLabel}
                aria-label="Sample private payment field kept strictly on device"
              />
              {xrayActive && (
                <span className="cs-zero-bytes-badge" data-testid="zero-bytes-badge">
                  <Lock size={13} />
                  <span>0 Bytes Sent</span>
                </span>
              )}
            </div>

            {/* Control Cluster Layout A: Loud Gradient CTA */}
            {currentSpec.layoutKind === 'single-gradient-cta' ? (
              <div>
                <button
                  type="button"
                  className={`cs-loud-cta ${xrayActive ? 'xray-muted' : ''}`}
                >
                  {currentSpec.primaryCtaText}
                </button>
                {xrayActive && primaryVerdict && (
                  <div className="cs-callout-strip vermilion">
                    <span>{primaryVerdict.conciseCallout}</span>
                    <span className="mono">Bundled Lock</span>
                  </div>
                )}
              </div>
            ) : (
              /* Control Cluster Layout B: Equal-Size Confirmshaming Buttons */
              <div>
                <div className="cs-equal-grid">
                  <button
                    type="button"
                    className={`cs-equal-btn ${xrayActive ? 'xray-trap' : 'raw-primary'}`}
                  >
                    {currentSpec.equalLeftText}
                  </button>
                  <button
                    type="button"
                    className={`cs-equal-btn ${xrayActive ? 'xray-safe' : 'raw-secondary'}`}
                    onClick={() => setSafeExitChosen(true)}
                  >
                    {currentSpec.equalRightText}
                  </button>
                </div>
                {xrayActive && (
                  <div className="cs-callout-strip jade">
                    <span>
                      {secondVerdict?.conciseCallout ??
                        'Equal button size (CSS blind) -> Nano unmasked $0 exit'}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Pre-checked Triple-Negative Checkbox */}
            <div className="cs-checkbox-card">
              <label className="cs-checkbox-label">
                <input
                  type="checkbox"
                  checked={addonChecked}
                  onChange={(e) => setAddonChecked(e.target.checked)}
                />
                <span>{currentSpec.checkboxRawText}</span>
              </label>
              {xrayActive && checkboxVerdict && (
                <div className="cs-callout-strip jade">
                  <span>
                    {addonChecked
                      ? checkboxVerdict.conciseCallout
                      : `Saved ${activeOffer.currencySymbol}${activeOffer.precheckedAddonPrice} pre-selected trap`}
                  </span>
                  {addonChecked && (
                    <button
                      type="button"
                      className="cs-inline-action"
                      onClick={() => setAddonChecked(false)}
                    >
                      Uncheck Trap
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="cs-offer-footer">
            <button
              type="button"
              className="cs-terms-link-btn"
              onClick={() => setShowProofModal(true)}
            >
              <FileText size={14} style={{ verticalAlign: '-2px', marginRight: '5px' }} />
              {currentSpec.termsLinkLabel}
            </button>

            {currentSpec.suppressedExitText && (
              <button
                type="button"
                className={`cs-suppressed-exit-btn ${xrayActive ? 'xray-restored' : ''}`}
                onClick={() => setSafeExitChosen(true)}
              >
                {safeExitChosen ? 'Safe $0 Exit Selected' : currentSpec.suppressedExitText}
              </button>
            )}
          </div>
        </section>

        {/* STAGE 2: CLOUD CONTRACT ACTUARY */}
        <section className="cs-stage-card" aria-label="Stage 2 Cloud Contract Actuary">
          <div className="cs-stage-header">
            <span className="cs-stage-kicker">
              <span className="cs-step-badge">2</span>
              <span>Cloud Contract Actuary</span>
            </span>
            <span className={`cs-engine-pill ${xrayActive ? 'cloud-on' : ''}`}>{cloudPillLabel}</span>
          </div>

          {!xrayActive ? (
            <div className="cs-standby-panel" data-testid="standby-panel">
              <div className="cs-standby-icon">
                <Eye size={25} />
              </div>
              <h3 className="cs-standby-title">Fine-print contract unread</h3>
              <p className="cs-standby-copy">
                Notice how the loud offer captures your eye while the $0 exit is ghosted—and the
                multi-page contract hides a prior-notice penalty cliff.
              </p>
              <button
                type="button"
                className="cs-primary-btn active-jade"
                style={{ height: '46px', padding: '0 22px', fontSize: '15px' }}
                onClick={() => setXrayActive(true)}
              >
                <span>Run Hybrid X-Ray</span>
                <ArrowRight size={17} />
              </button>
            </div>
          ) : (
            <TruthGapCliffHero
              report={actuaryReport}
              addonRemovedSavings={addonRemovedSavings}
              onOpenProofModal={() => setShowProofModal(true)}
            />
          )}
        </section>
      </main>

      {showProofModal && (
        <ActuaryProofModal
          report={actuaryReport}
          fullTermsText={activeTermsText}
          isLiveRunning={isRunningLive}
          liveError={liveError}
          onRunLiveCloudPython={() => void triggerLiveVerification(activeOffer, true)}
          onClose={() => setShowProofModal(false)}
        />
      )}

      {showCustomModal && (
        <CustomContractModal
          isRunning={isRunningLive}
          errorMsg={liveError}
          onSubmitCustomXray={(payload) => void handleCustomSubmit(payload)}
          onClose={() => setShowCustomModal(false)}
        />
      )}
    </div>
  );
};
