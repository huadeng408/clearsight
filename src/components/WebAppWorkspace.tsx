import React, { useRef, useState } from 'react';
import { ArrowRight, Check, Eye, FileText, Lock, RefreshCw, ShieldCheck, Upload, X } from 'lucide-react';
import { SPECIMENS, specimenToClusterSnapshot, type SpecimenDefinition } from '../core/specimens.ts';
import { webHybridClient } from '../core/firebaseWebRuntime.ts';
import { extractOfferPricingFromCopy, scanDecisionCluster } from '../core/domClusterResolver.ts';
import {
  createUnassumedOfferContext,
  inferAddonRecurrenceFromCopy,
} from '../core/billingCliffEngine.ts';
import {
  fetchAndScrubRemotePdfAirlock,
  inspectAndScrubPdfPayload,
  isPdfExternalUrl,
  probeExtensionlessUrlForPdfAirlock,
  sanitizeExternalUrlForAirlock,
  scrubPersonalIdentifiers,
} from '../core/piiAirlockGuard.ts';
import { formatStage1EnginePill, formatStage2EnginePill } from '../core/telemetryLabels.ts';
import type {
  CloudContractActuaryReport,
  ControlClusterSnapshot,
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
  const stage1OfferRootRef = useRef<HTMLDivElement | null>(null);

  const [shieldReport, setShieldReport] = useState<EdgeShieldReport>(currentSpec.seedShield);
  const [actuaryReport, setActuaryReport] = useState<CloudContractActuaryReport>(currentSpec.seedActuary);
  const [activeTermsText, setActiveTermsText] = useState<string>(currentSpec.fullTermsText);
  const [activeOffer, setActiveOffer] = useState<OfferPricingContext>(currentSpec.offerContext);

  const [isCustomAudit, setIsCustomAudit] = useState<boolean>(false);
  const [customBannerTitle, setCustomBannerTitle] = useState<string | null>(null);
  const [customSourceKind, setCustomSourceKind] = useState<'url' | 'pdf' | 'text'>('text');
  const [customRedactionCount, setCustomRedactionCount] = useState<number>(0);
  const [customAuditedUrl, setCustomAuditedUrl] = useState<string | null>(null);

  const [omniInput, setOmniInput] = useState<string>('');
  const [attachedPdfName, setAttachedPdfName] = useState<string | null>(null);
  const [attachedPdfBase64, setAttachedPdfBase64] = useState<string | null>(null);

  const [addonChecked, setAddonChecked] = useState<boolean>(currentSpec.checkboxDefaultChecked);
  const [safeExitChosen, setSafeExitChosen] = useState<boolean>(false);

  const [isRunningLive, setIsRunningLive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [showProofModal, setShowProofModal] = useState<boolean>(false);

  const selectSpecimen = (id: SpecimenDefinition['id']) => {
    const spec = SPECIMENS[id];
    setActiveSpecimenId(id);
    setIsCustomAudit(false);
    setCustomBannerTitle(null);
    setCustomAuditedUrl(null);
    setCustomRedactionCount(0);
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

  /**
   * Scans the REAL rendered Stage 1 checkout DOM container via `scanDecisionCluster`
   * (synchronously sampling raw un-highlighted merchant CSS before restoring X-Ray rings).
   */
  const captureLiveStage1DomCluster = (offerOverride: OfferPricingContext): ControlClusterSnapshot => {
    const root = stage1OfferRootRef.current;
    if (root) {
      const xrayClasses = ['xray-restored', 'xray-muted', 'xray-trap', 'xray-safe'];
      const toggled: Array<{ el: HTMLElement; cls: string }> = [];
      for (const cls of xrayClasses) {
        root.querySelectorAll<HTMLElement>(`.${cls}`).forEach((el) => {
          el.classList.remove(cls);
          toggled.push({ el, cls });
        });
      }
      try {
        const liveDomCluster = scanDecisionCluster(root);
        if (liveDomCluster.controls.length > 0) {
          return {
            ...liveDomCluster,
            extractedOffer: offerOverride,
          };
        }
      } finally {
        for (const item of toggled) {
          item.el.classList.add(item.cls);
        }
      }
    }
    const fallback = specimenToClusterSnapshot(currentSpec);
    fallback.extractedOffer = offerOverride;
    return fallback;
  };

  const triggerLiveVerification = async (forceFreshCloud = false) => {
    setIsRunningLive(true);
    setLiveError(null);
    setXrayActive(true);
    void webHybridClient.warmupDeviceModel(modePref);
    try {
      if (isCustomAudit) {
        if (modePref !== 'only_on_device') {
          const liveActuary = await webHybridClient.runCloudContractActuary({
            offer: activeOffer,
            rawTermsText: customAuditedUrl ? '' : activeTermsText,
            externalTermsUrl: customAuditedUrl,
            pdfBase64NoPrefix: null, // Already decompressed & scrubbed into activeTermsText
            unassumedOffer: activeOffer.recurringPrice <= 0,
            forceFreshCloud,
          });
          setActuaryReport(liveActuary);
        }
        return;
      }

      const cluster = captureLiveStage1DomCluster(activeOffer);
      const [liveShield, liveActuary] = await Promise.all([
        webHybridClient.runEdgeUiShield(cluster, modePref),
        modePref === 'only_on_device'
          ? Promise.resolve(actuaryReport)
          : webHybridClient.runCloudContractActuary({
              offer: activeOffer,
              rawTermsText: activeTermsText,
              unassumedOffer: false,
              forceFreshCloud,
            }),
      ]);
      setShieldReport(liveShield);
      setActuaryReport(liveActuary);
    } catch (err: unknown) {
      setLiveError(String((err as Error)?.message ?? 'Live verification failed.'));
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
    e.target.value = '';
  };

  const clearAttachedPdf = () => {
    setAttachedPdfName(null);
    setAttachedPdfBase64(null);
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
    void webHybridClient.warmupDeviceModel(modePref);
    try {
      const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
      const isRemotePdfUrl = isUrl && isPdfExternalUrl(trimmed);
      // If user submits an external URL, discard any previously attached PDF so inputs never cross-contaminate!
      const pdfB64ForRun = isUrl ? null : attachedPdfBase64;
      const pdfNameForRun = isUrl ? null : attachedPdfName;
      if (isUrl && attachedPdfBase64) {
        clearAttachedPdf();
      }

      // Inspect & scrub local text / PDF streams BEFORE touching any AI client (100% Fail-Closed!)
      const textScrub = scrubPersonalIdentifiers(isUrl ? '' : trimmed);
      let scrubbedCombinedTerms = textScrub.sanitizedText;
      let totalRedactions = textScrub.redactionCount;

      if (pdfB64ForRun) {
        const pdfAudit = inspectAndScrubPdfPayload(pdfB64ForRun);
        totalRedactions += pdfAudit.redactionCount;
        scrubbedCombinedTerms = `${scrubbedCombinedTerms}\n${pdfAudit.scrubbedExtractedText}`.trim();
      }

      let safeUrl: string | null = null;
      let resolvedRemotePdf = false;
      if (isRemotePdfUrl) {
        const remotePdf = await fetchAndScrubRemotePdfAirlock(trimmed);
        totalRedactions += remotePdf.redactionCount + remotePdf.urlRedactionCount;
        scrubbedCombinedTerms = remotePdf.scrubbedExtractedText;
        resolvedRemotePdf = true;
        safeUrl = null;
      } else if (isUrl) {
        const urlScrub = sanitizeExternalUrlForAirlock(trimmed);
        totalRedactions += urlScrub.redactionCount;
        const probedPdf = await probeExtensionlessUrlForPdfAirlock(trimmed);
        if (probedPdf) {
          totalRedactions += probedPdf.redactionCount;
          scrubbedCombinedTerms = probedPdf.scrubbedExtractedText;
          resolvedRemotePdf = true;
          safeUrl = null;
        } else {
          safeUrl = urlScrub.sanitizedText;
        }
      }

      // Extract explicit prices ONLY from user-supplied text/PDF; NEVER inherit demo specimen prices!
      const hasLocalTermsBody = !safeUrl && Boolean(scrubbedCombinedTerms);
      const parsedFromCustom = hasLocalTermsBody
        ? extractOfferPricingFromCopy(scrubbedCombinedTerms)
        : null;
      const hasExplicitOffer = Boolean(parsedFromCustom && parsedFromCustom.recurringPrice > 0);
      const customOffer: OfferPricingContext = hasExplicitOffer
        ? parsedFromCustom!
        : createUnassumedOfferContext();

      if (modePref !== 'only_on_device') {
        const liveActuary = await webHybridClient.runCloudContractActuary({
          offer: customOffer,
          rawTermsText: safeUrl ? '' : scrubbedCombinedTerms,
          externalTermsUrl: safeUrl,
          pdfBase64NoPrefix: null, // Decompressed & scrubbed locally above; 0 binary bytes sent!
          unassumedOffer: !hasExplicitOffer,
          forceFreshCloud: false,
        });
        setActuaryReport(liveActuary);
      }

      const nextSourceKind: 'url' | 'pdf' | 'text' =
        pdfB64ForRun || resolvedRemotePdf ? 'pdf' : safeUrl ? 'url' : 'text';
      setIsCustomAudit(true);
      setCustomSourceKind(nextSourceKind);
      setCustomRedactionCount(totalRedactions);
      setCustomAuditedUrl(safeUrl);
      setActiveTermsText(
        safeUrl ? `Audited external URL via Gemini urlContext: ${safeUrl}` : scrubbedCombinedTerms,
      );
      setCustomBannerTitle(
        pdfNameForRun
          ? `PDF Audit: ${pdfNameForRun}`
          : resolvedRemotePdf
            ? 'Remote PDF Audit (Scrubbed Locally)'
            : safeUrl
              ? safeUrl
              : scrubbedCombinedTerms.slice(0, 52),
      );
      setActiveOffer(customOffer);
      setShieldReport({
        controls: [],
        extractedOffer: {
          currencySymbol: customOffer.currencySymbol,
          advertisedClaimPrice: customOffer.introPrice,
          advertisedWindowLabel: hasExplicitOffer ? `${customOffer.trialDuration}-Day Trial` : 'Custom Source',
          recurringPrice: customOffer.recurringPrice,
          billingPeriod: customOffer.billingPeriod,
          precheckedAddonPrice: customOffer.precheckedAddonPrice,
          seats: customOffer.seats,
        },
        equalSizeCssBlindDetected: false,
        meta: {
          inferenceSource: 'optical_salience',
          latencyMs: 1,
          zeroNetworkBytes: true,
          zeroPrivateInputsRead: true,
        },
      });
    } catch (err: unknown) {
      setLiveError(String((err as Error)?.message ?? 'Contract X-Ray blocked by Fail-Closed Airlock.'));
    } finally {
      setIsRunningLive(false);
    }
  };

  const addonRemovedSavings = !addonChecked && !isCustomAudit ? activeOffer.precheckedAddonPrice : 0;

  const edgePillLabel = isCustomAudit
    ? xrayActive
      ? customSourceKind === 'url'
        ? 'URL Query Airlock · Scrubbed'
        : 'Local PII Airlock · Verified'
      : 'Standby'
    : formatStage1EnginePill({
        xrayActive,
        source: shieldReport.meta.inferenceSource,
        latencyMs: shieldReport.meta.latencyMs,
      });

  const cloudPillLabel = formatStage2EnginePill({
    xrayActive,
    modePref,
    source: actuaryReport.meta.inferenceSource,
    latencyMs: actuaryReport.meta.latencyMs,
  });

  const airlockBadgeLabel = shieldReport.meta.zeroNetworkBytes
    ? '0 Bytes Sent'
    : '0 Input Bytes Read';

  const primaryVerdict = shieldReport.controls[0];
  const secondVerdict = shieldReport.controls[1];
  const checkboxVerdict =
    shieldReport.controls.find(
      (c, idx) => c.category === 'TRIPLE_NEGATIVE_ADDON' || (c.category === 'BUNDLED_CONTRACT_LOCK' && idx > 0),
    ) ?? secondVerdict;
  const activeAddonRecurrence = inferAddonRecurrenceFromCopy(
    currentSpec.checkboxRawText,
    activeOffer.billingPeriod,
  );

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
              aria-selected={activeSpecimenId === id && !isCustomAudit}
              className={`cs-tab-btn ${activeSpecimenId === id && !isCustomAudit ? 'active' : ''}`}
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
            onClick={() => {
              const nextMode: HybridModePreference =
                modePref === 'prefer_on_device' ? 'only_on_device' : 'prefer_on_device';
              setModePref(nextMode);
              void webHybridClient.warmupDeviceModel(nextMode);
            }}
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

      {/* Thesis Headline + Single-Box Smart Omni-Bar (URL / Contract Text / Fail-Closed PDF Airlock) */}
      <header className="cs-hero-header">
        <h1 className="cs-hero-headline">
          {isCustomAudit ? (
            <>
              Custom Source <em>Billing Cliff</em> X-Ray.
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

          {attachedPdfName ? (
            <button
              type="button"
              className="cs-omni-pdf-btn"
              onClick={clearAttachedPdf}
              title={`Remove attached PDF (${attachedPdfName})`}
            >
              <span>PDF Ready</span>
              <X size={14} />
            </button>
          ) : (
            <label className="cs-omni-pdf-btn" title="Attach subscription contract PDF (locally decompressed & scrubbed)">
              <Upload size={14} />
              <span>PDF</span>
              <input
                type="file"
                accept="application/pdf"
                hidden
                onChange={handlePdfSelect}
                data-testid="omni-pdf-input"
              />
            </label>
          )}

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
        {/* STAGE 1: ON-DEVICE UI SHIELD / CUSTOM INPUT AIRLOCK */}
        <section className="cs-stage-card" aria-label="Stage 1 On-Device UI Shield">
          {isCustomAudit ? (
            <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', height: '100%', gap: '16px' }}>
              <div>
                <div className="cs-stage-header">
                  <span className="cs-stage-kicker">
                    <span className="cs-step-badge">1</span>
                    <span>On-Device PII Airlock</span>
                  </span>
                  <span className={`cs-engine-pill ${xrayActive ? 'edge-on' : ''}`} data-testid="stage1-engine-pill">
                    {edgePillLabel}
                  </span>
                </div>

                <div className="cs-merchant-top">
                  <span className="cs-merchant-brand">
                    <ShieldCheck size={18} color="#0D7A5F" />
                    <span>
                      {customSourceKind === 'pdf'
                        ? 'Local FlateDecode PDF Airlock'
                        : customSourceKind === 'url'
                          ? 'External URL Audit'
                          : 'Custom Contract Clause Audit'}
                    </span>
                  </span>
                  <span className="cs-zero-bytes-badge" data-testid="zero-bytes-badge">
                    <Lock size={14} />
                    <span>0 Binary Bytes Sent</span>
                  </span>
                </div>

                <h2 className="cs-offer-title" style={{ wordBreak: 'break-word' }}>
                  {customBannerTitle}
                </h2>
                <p className="cs-offer-lead">
                  Demo checkout controls are unmounted during custom audits so zero specimen prices
                  contaminate external URL, PDF, or contract evaluations.
                </p>

                <div className="cs-callout-strip jade" style={{ marginTop: '14px' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <Check size={15} />
                    {customRedactionCount > 0
                      ? `Scrubbed ${customRedactionCount} personal identifier(s) locally before cloud egress`
                      : 'Verified zero personal identifiers in outbound payload'}
                  </span>
                </div>
              </div>

              <div className="cs-offer-footer">
                <button
                  type="button"
                  className="cs-ghost-btn"
                  onClick={() => selectSpecimen(activeSpecimenId)}
                >
                  <span>Back to Interactive Checkout Specimens</span>
                </button>
              </div>
            </div>
          ) : (
            <div ref={stage1OfferRootRef}>
              <div className="cs-stage-header">
                <span className="cs-stage-kicker">
                  <span className="cs-step-badge">1</span>
                  <span>On-Device UI Shield</span>
                </span>
                <span className={`cs-engine-pill ${xrayActive ? 'edge-on' : ''}`} data-testid="stage1-engine-pill">
                  {edgePillLabel}
                </span>
              </div>

              <div className="cs-merchant-top">
                <span className="cs-merchant-brand">
                  <span
                    className="cs-merchant-dot"
                    style={{ background: currentSpec.brandGradient }}
                    aria-hidden="true"
                  />
                  <span>{currentSpec.brandName}</span>
                </span>
                <span className="cs-claim-chip">{currentSpec.claimBadge}</span>
              </div>

              <h2 className="cs-offer-title">{currentSpec.offerHeadline}</h2>
              <p className="cs-offer-lead">{currentSpec.offerLead}</p>

              {/* Real DOM Input Field Keyed by Specimen Whose `.value` Is Never Read */}
              <div className="cs-airlock-row">
                <input
                  key={activeSpecimenId}
                  type="text"
                  className="cs-private-input-preview mono"
                  defaultValue={currentSpec.samplePrivateLabel}
                  aria-label="Sample private payment field kept strictly on device"
                  data-testid="private-sample-input"
                />
                {xrayActive && (
                  <span className="cs-zero-bytes-badge" data-testid="zero-bytes-badge">
                    <Lock size={14} />
                    <span>{airlockBadgeLabel}</span>
                  </span>
                )}
              </div>

              {currentSpec.layoutKind === 'single-gradient-cta' ? (
                <div>
                  <button type="button" className={`cs-loud-cta ${xrayActive ? 'xray-muted' : ''}`}>
                    {currentSpec.primaryCtaText}
                  </button>
                  {xrayActive && primaryVerdict && (
                    <div className="cs-callout-strip vermilion" data-cs-ignore="true">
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
                    <div className="cs-callout-strip jade" data-cs-ignore="true">
                      <span>
                        {secondVerdict?.conciseCallout ??
                          'Equal button size (CSS blind) -> Unmasked $0 exit'}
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
                  <div className="cs-callout-strip jade" data-cs-ignore="true">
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

              <div className="cs-offer-footer" style={{ marginTop: '14px' }}>
                <button
                  type="button"
                  className="cs-terms-link-btn"
                  data-cs-ignore="true"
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
            </div>
          )}
        </section>

        {/* STAGE 2: CLOUD CONTRACT ACTUARY */}
        <section className="cs-stage-card" aria-label="Stage 2 Cloud Contract Actuary">
          <div className="cs-stage-header">
            <span className="cs-stage-kicker">
              <span className="cs-step-badge">2</span>
              <span>Cloud Contract Actuary</span>
            </span>
            <span className={`cs-engine-pill ${xrayActive ? 'cloud-on' : ''}`} data-testid="stage2-engine-pill">
              {cloudPillLabel}
            </span>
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
              billingPeriod={activeOffer.billingPeriod}
              addonRecurrence={activeAddonRecurrence}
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
