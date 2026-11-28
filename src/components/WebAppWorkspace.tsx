import React, { useState } from 'react';
import { ArrowRight, Eye, FileText, Lock, RefreshCw, Upload } from 'lucide-react';
import { SPECIMENS, specimenToClusterSnapshot, type SpecimenDefinition } from '../core/specimens.ts';
import { webHybridClient } from '../core/firebaseWebRuntime.ts';
import { extractOfferPricingFromCopy } from '../core/domClusterResolver.ts';
import type {
  CloudContractActuaryReport,
  EdgeShieldReport,
  HybridModePreference,
  OfferPricingContext,
} from '../core/types.ts';
import { TruthGapCliffHero } from './TruthGapCliffHero.tsx';
import { ActuaryProofModal } from './ActuaryProofModal.tsx';

export const WebAppWorkspace: React.FC = () => {
  const [activeSpecimenId, setActiveSpecimenId] = useState<SpecimenDefinition['id']>('annual-clawback');
  const [xrayActive, setXrayActive] = useState<boolean>(true);
  const [modePref, setModePref] = useState<HybridModePreference>('prefer_on_device');

  const currentSpec = SPECIMENS[activeSpecimenId];

  const [shieldReport, setShieldReport] = useState<EdgeShieldReport>(currentSpec.seedShield);
  const [actuaryReport, setActuaryReport] = useState<CloudContractActuaryReport>(currentSpec.seedActuary);
  const [activeTermsText, setActiveTermsText] = useState<string>(currentSpec.fullTermsText);
  const [activeOffer, setActiveOffer] = useState<OfferPricingContext>(currentSpec.offerContext);

  const [omniInput, setOmniInput] = useState<string>('');
  const [attachedPdfName, setAttachedPdfName] = useState<string | null>(null);
  const [attachedPdfBase64, setAttachedPdfBase64] = useState<string | null>(null);
  const [customBannerTitle, setCustomBannerTitle] = useState<string | null>(null);

  const [addonChecked, setAddonChecked] = useState<boolean>(currentSpec.checkboxDefaultChecked);
  const [safeExitChosen, setSafeExitChosen] = useState<boolean>(false);

  const [isRunningLive, setIsRunningLive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [showProofModal, setShowProofModal] = useState<boolean>(false);

  const selectSpecimen = (id: SpecimenDefinition['id']) => {
    const spec = SPECIMENS[id];
    setActiveSpecimenId(id);
    setCustomBannerTitle(null);
    setOmniInput('');
    setAttachedPdfName(null);
    setAttachedPdfBase64(null);
    setShieldReport(spec.seedShield);
    setActuaryReport(spec.seedActuary);
    setActiveTermsText(spec.fullTermsText);
    setActiveOffer({ ...spec.offerContext });
    setAddonChecked(spec.checkboxDefaultChecked);
    setSafeExitChosen(false);
    setLiveError(null);
    setXrayActive(true);
  };

  const triggerLiveVerification = async (forceFreshCloud = false) => {
    setIsRunningLive(true);
    setLiveError(null);
    setXrayActive(true);
    try {
      const cluster = specimenToClusterSnapshot(currentSpec);
      cluster.extractedOffer = activeOffer;

      const [liveShield, liveActuary] = await Promise.all([
        webHybridClient.runEdgeUiShield(cluster, modePref),
        modePref === 'only_on_device'
          ? Promise.resolve(actuaryReport)
          : webHybridClient.runCloudContractActuary({
              offer: activeOffer,
              rawTermsText: activeTermsText,
              pdfBase64NoPrefix: attachedPdfBase64,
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

  const handlePdfSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttachedPdfName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result ?? '');
      const commaIdx = res.indexOf(',');
      setAttachedPdfBase64(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.readAsDataURL(file);
  };

  const handleOmniSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = omniInput.trim();
    if (!trimmed && !attachedPdfBase64) {
      await triggerLiveVerification(false);
      return;
    }

    setIsRunningLive(true);
    setLiveError(null);
    setXrayActive(true);
    try {
      const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
      const parsedOffer = isUrl
        ? { ...currentSpec.offerContext }
        : extractOfferPricingFromCopy(trimmed);
      const offerToUse: OfferPricingContext =
        parsedOffer.recurringPrice > 0 ? parsedOffer : { ...currentSpec.offerContext };

      const syntheticCluster = specimenToClusterSnapshot(currentSpec);
      if (!isUrl && trimmed) {
        syntheticCluster.containerHeading = trimmed.slice(0, 64);
        syntheticCluster.containerLeadCopy = trimmed.slice(0, 140);
      }
      syntheticCluster.extractedOffer = offerToUse;

      const liveShield = await webHybridClient.runEdgeUiShield(syntheticCluster, modePref);
      setShieldReport(liveShield);

      if (modePref !== 'only_on_device') {
        const liveActuary = await webHybridClient.runCloudContractActuary({
          offer: offerToUse,
          rawTermsText: isUrl ? '' : trimmed,
          externalTermsUrl: isUrl ? trimmed : null,
          pdfBase64NoPrefix: attachedPdfBase64,
          forceFreshCloud: false,
        });
        setActuaryReport(liveActuary);
        setActiveTermsText(
          isUrl ? `Audited URL via Gemini urlContext: ${trimmed}` : trimmed || `Attached PDF: ${attachedPdfName}`,
        );
      }

      setCustomBannerTitle(
        attachedPdfName ? `PDF Audit: ${attachedPdfName}` : isUrl ? trimmed : trimmed.slice(0, 52),
      );
      setActiveOffer(offerToUse);
    } catch (err: unknown) {
      setLiveError(String((err as Error)?.message ?? 'Contract X-Ray failed.'));
    } finally {
      setIsRunningLive(false);
    }
  };

  const addonRemovedSavings = !addonChecked ? activeOffer.precheckedAddonPrice : 0;

  // Honest telemetry: Standby shows zero numbers; pre-verified seed shows engine name; live run appends real measured ms!
  const edgeLatencySuffix = shieldReport.meta.latencyMs > 0 ? ` · ${shieldReport.meta.latencyMs}ms` : '';
  const edgePillLabel = !xrayActive
    ? 'Standby'
    : shieldReport.meta.inferenceSource === 'on_device'
      ? `Gemini Nano · Private on Device${edgeLatencySuffix}`
      : shieldReport.meta.inferenceSource === 'optical_salience'
        ? `Optical Salience · Air-Gap${edgeLatencySuffix}`
        : `Firebase AI · Sanitized Labels${edgeLatencySuffix}`;

  const cloudLatencySuffix = actuaryReport.meta.latencyMs > 0 ? ` · ${actuaryReport.meta.latencyMs}ms` : '';
  const cloudPillLabel = !xrayActive
    ? 'Standby'
    : modePref === 'only_on_device'
      ? 'Air-Gap Paused (Local Only)'
      : actuaryReport.meta.inferenceSource === 'firestore_cache'
        ? `Firestore Crowd Cache${cloudLatencySuffix}`
        : `Gemini Flash + Python Decimal${cloudLatencySuffix}`;

  const primaryVerdict = shieldReport.controls[0];
  const secondVerdict = shieldReport.controls[1];
  const checkboxVerdict =
    shieldReport.controls.find((c) => c.category === 'TRIPLE_NEGATIVE_ADDON') ?? secondVerdict;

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
        </div>

        <div className="cs-nav-actions">
          <button
            type="button"
            className={`cs-ghost-btn ${modePref === 'only_on_device' ? 'jade-outline' : ''}`}
            onClick={() =>
              setModePref((prev) => (prev === 'prefer_on_device' ? 'only_on_device' : 'prefer_on_device'))
            }
          >
            <Lock size={14} />
            <span>{modePref === 'prefer_on_device' ? 'Hybrid Mode' : 'Strict Air-Gap'}</span>
          </button>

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

      {/* Thesis Headline + Single-Box Smart Omni-Bar (URL / Contract Text / PDF Direct Drop) */}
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

        <form className="cs-omni-bar" onSubmit={(e) => void handleOmniSubmit(e)}>
          <input
            type="text"
            className="cs-omni-input"
            value={omniInput}
            onChange={(e) => setOmniInput(e.target.value)}
            placeholder={currentSpec.omniDefaultInput}
            aria-label="Paste subscription URL or contract fine print"
            data-testid="omni-smart-input"
          />

          <label className="cs-omni-pdf-btn" title="Attach subscription contract PDF">
            <Upload size={14} />
            <span>{attachedPdfName ? 'PDF Ready' : 'PDF'}</span>
            <input type="file" accept="application/pdf" hidden onChange={handlePdfSelect} />
          </label>

          <button
            type="submit"
            className={`cs-primary-btn ${xrayActive ? 'active-jade' : ''}`}
            disabled={isRunningLive}
            data-testid="live-verify-omni-btn"
          >
            <RefreshCw size={14} />
            <span>{isRunningLive ? 'Scanning…' : 'Live X-Ray'}</span>
          </button>
        </form>
      </header>

      {liveError && (
        <div style={{ maxWidth: '1240px', width: '100%', margin: '0 auto 12px auto', padding: '0 28px' }}>
          <div className="cs-callout-strip vermilion" role="alert">
            <span>{liveError}</span>
          </div>
        </div>
      )}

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
                <span>{customBannerTitle ? 'Audited Checkout Offer' : currentSpec.brandName}</span>
              </span>
              <span className="cs-claim-chip">{currentSpec.claimBadge}</span>
            </div>

            <h2 className="cs-offer-title">{customBannerTitle ?? currentSpec.offerHeadline}</h2>
            <p className="cs-offer-lead">{currentSpec.offerLead}</p>

            {/* Real DOM Input Field Whose Contents Are Never Read */}
            <div className="cs-airlock-row">
              <input
                type="text"
                className="cs-private-input-preview mono"
                defaultValue={currentSpec.samplePrivateLabel}
                aria-label="Sample private payment field kept strictly on device"
              />
              {xrayActive && (
                <span className="cs-zero-bytes-badge" data-testid="zero-bytes-badge">
                  <Lock size={14} />
                  <span>0 Bytes Sent</span>
                </span>
              )}
            </div>

            {currentSpec.layoutKind === 'single-gradient-cta' ? (
              <div>
                <button type="button" className={`cs-loud-cta ${xrayActive ? 'xray-muted' : ''}`}>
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
                disabled={isRunningLive}
                onClick={() => void triggerLiveVerification(false)}
              >
                <span>{isRunningLive ? 'Running Hybrid X-Ray…' : 'Run Hybrid X-Ray'}</span>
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
          onRunLiveCloudPython={() => void triggerLiveVerification(true)}
          onClose={() => setShowProofModal(false)}
        />
      )}
    </div>
  );
};
