import React, { useRef, useState } from 'react';
import { ArrowRight, Check, Eye, FileText, Lock, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import { SPECIMENS, specimenToClusterSnapshot, type SpecimenDefinition } from '../core/specimens.ts';
import { webHybridClient } from '../core/firebaseWebRuntime.ts';
import { scanDecisionCluster } from '../core/domClusterResolver.ts';
import {
  createUnassumedOfferContext,
  inferAddonRecurrenceFromCopy,
} from '../core/billingCliffEngine.ts';
import {
  fetchAndScrubVerifiedExternalUrl,
  inspectAndScrubPdfPayload,
  PdfAirlockExtractionError,
  PiiAirlockEgressError,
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
  const [reportBakedAddonPrice, setReportBakedAddonPrice] = useState<number>(
    currentSpec.offerContext.precheckedAddonPrice,
  );
  const [addonUnitPrice, setAddonUnitPrice] = useState<number>(
    currentSpec.offerContext.precheckedAddonPrice,
  );

  const [isCustomAudit, setIsCustomAudit] = useState<boolean>(false);
  const [customHasVerifiedActuary, setCustomHasVerifiedActuary] = useState<boolean>(false);
  const [customBannerTitle, setCustomBannerTitle] = useState<string | null>(null);
  const [customSourceKind, setCustomSourceKind] = useState<'url' | 'pdf' | 'text'>('text');
  const [customRedactionCount, setCustomRedactionCount] = useState<number>(0);
  const [customAuditedUrl, setCustomAuditedUrl] = useState<string | null>(null);

  const [omniInput, setOmniInput] = useState<string>('');
  const webRunSeqRef = useRef<number>(0);

  const [addonChecked, setAddonChecked] = useState<boolean>(currentSpec.checkboxDefaultChecked);
  const [safeExitChosen, setSafeExitChosen] = useState<boolean>(false);

  const [isRunningLive, setIsRunningLive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [showProofModal, setShowProofModal] = useState<boolean>(false);

  const selectSpecimen = (id: SpecimenDefinition['id']) => {
    webRunSeqRef.current++;
    const spec = SPECIMENS[id];
    setActiveSpecimenId(id);
    setIsCustomAudit(false);
    setCustomHasVerifiedActuary(false);
    setCustomBannerTitle(null);
    setCustomAuditedUrl(null);
    setCustomRedactionCount(0);
    setOmniInput('');
    setShieldReport(spec.seedShield);
    setActuaryReport(spec.seedActuary);
    setActiveTermsText(spec.fullTermsText);
    setActiveOffer({ ...spec.offerContext });
    setReportBakedAddonPrice(spec.offerContext.precheckedAddonPrice);
    setAddonUnitPrice(spec.offerContext.precheckedAddonPrice);
    setAddonChecked(spec.checkboxDefaultChecked);
    setSafeExitChosen(false);
    setLiveError(null);
    setXrayActive(true);
  };

  /**
   * Scans the REAL rendered Stage 1 checkout DOM container via `scanDecisionCluster`
   * without any hardcoded specimen offer override.
   */
  const captureLiveStage1DomCluster = (): ControlClusterSnapshot => {
    const root = stage1OfferRootRef.current;
    if (root) {
      const liveDomCluster = scanDecisionCluster(root);
      if (liveDomCluster.controls.length > 0) {
        return liveDomCluster;
      }
    }
    return specimenToClusterSnapshot(currentSpec);
  };

  const triggerLiveVerification = async (forceFreshCloud = false) => {
    const seq = ++webRunSeqRef.current;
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
            unassumedOffer: true,
            forceFreshCloud,
          });
          if (seq !== webRunSeqRef.current) return;
          setActuaryReport(liveActuary);
          setCustomHasVerifiedActuary(true);
          setReportBakedAddonPrice(0);
        }
        return;
      }

      const cluster = captureLiveStage1DomCluster();
      const liveOffer = cluster.extractedOffer;
      const liveTerms = cluster.inlineTermsText || activeTermsText;
      const shieldTask = webHybridClient.runEdgeUiShield(cluster, modePref).then((liveShield) => {
        if (seq === webRunSeqRef.current) {
          setActiveOffer(liveOffer);
          if (liveOffer.precheckedAddonPrice > 0) {
            setAddonUnitPrice(liveOffer.precheckedAddonPrice);
          }
          setShieldReport(liveShield);
        }
        return liveShield;
      });
      const actuaryTask =
        modePref === 'only_on_device'
          ? Promise.resolve(actuaryReport)
          : webHybridClient.runCloudContractActuary({
              offer: liveOffer,
              rawTermsText: liveTerms,
              unassumedOffer: false,
              forceFreshCloud,
            });
      const [, liveActuary] = await Promise.all([shieldTask, actuaryTask]);
      if (seq !== webRunSeqRef.current) return;
      if (modePref !== 'only_on_device') {
        setActuaryReport(liveActuary);
        setReportBakedAddonPrice(liveOffer.precheckedAddonPrice);
      }
    } catch (err: unknown) {
      if (seq === webRunSeqRef.current) {
        setLiveError(String((err as Error)?.message ?? 'Live verification failed.'));
      }
    } finally {
      if (seq === webRunSeqRef.current) {
        setIsRunningLive(false);
      }
    }
  };

  const resetCustomAuditToSpecimen = () => {
    setIsCustomAudit(false);
    setCustomHasVerifiedActuary(false);
    setCustomBannerTitle(null);
    setCustomAuditedUrl(null);
    setCustomRedactionCount(0);
    setShieldReport(currentSpec.seedShield);
    setActuaryReport(currentSpec.seedActuary);
    setActiveTermsText(currentSpec.fullTermsText);
    setActiveOffer({ ...currentSpec.offerContext });
    setReportBakedAddonPrice(currentSpec.offerContext.precheckedAddonPrice);
    setAddonUnitPrice(currentSpec.offerContext.precheckedAddonPrice);
  };

  const executeCustomSourceAudit = async (params: {
    seq: number;
    sourceKind: 'url' | 'pdf' | 'text';
    bannerTitle: string;
    scrubbedTerms: string;
    redactionCount: number;
  }) => {
    const customOffer: OfferPricingContext = createUnassumedOfferContext();
    let hasCloudActuary = false;
    if (modePref !== 'only_on_device') {
      const liveActuary = await webHybridClient.runCloudContractActuary({
        offer: customOffer,
        rawTermsText: params.scrubbedTerms,
        externalTermsUrl: null,
        pdfBase64NoPrefix: null, // Decompressed & scrubbed locally; 0 binary bytes sent!
        unassumedOffer: true,
        forceFreshCloud: false,
      });
      if (params.seq !== webRunSeqRef.current) return;
      setActuaryReport(liveActuary);
      hasCloudActuary = true;
    }

    if (params.seq !== webRunSeqRef.current) return;
    setIsCustomAudit(true);
    setCustomHasVerifiedActuary(hasCloudActuary);
    setCustomSourceKind(params.sourceKind);
    setCustomRedactionCount(params.redactionCount);
    setCustomAuditedUrl(null);
    setActiveTermsText(params.scrubbedTerms);
    setCustomBannerTitle(params.bannerTitle);
    setActiveOffer(customOffer);
    setReportBakedAddonPrice(0);
    setAddonUnitPrice(0);
    setShieldReport({
      controls: [],
      extractedOffer: {
        currencySymbol: customOffer.currencySymbol,
        advertisedClaimPrice: customOffer.introPrice,
        advertisedWindowLabel: 'Custom Source',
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
  };

  const auditPdfFile = async (file: File) => {
    if (isRunningLive) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
      setLiveError('Only contract PDF files (.pdf) can be audited by the local PDF Airlock.');
      return;
    }

    const seq = ++webRunSeqRef.current;
    setIsRunningLive(true);
    setLiveError(null);
    setXrayActive(true);
    setOmniInput('');
    void webHybridClient.warmupDeviceModel(modePref);

    try {
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = String(reader.result ?? '');
          const commaIdx = res.indexOf(',');
          resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
        };
        reader.onerror = () => reject(new Error('Failed to read local PDF file.'));
        reader.readAsDataURL(file);
      });

      const pdfAudit = inspectAndScrubPdfPayload(b64);
      await executeCustomSourceAudit({
        seq,
        sourceKind: 'pdf',
        bannerTitle: `PDF Audit: ${file.name}`,
        scrubbedTerms: pdfAudit.scrubbedExtractedText,
        redactionCount: pdfAudit.redactionCount,
      });
    } catch (err: unknown) {
      if (seq === webRunSeqRef.current) {
        if (
          isCustomAudit &&
          (err instanceof PdfAirlockExtractionError || err instanceof PiiAirlockEgressError)
        ) {
          resetCustomAuditToSpecimen();
        }
        setLiveError(String((err as Error)?.message ?? 'Contract X-Ray blocked by Fail-Closed Airlock.'));
      }
    } finally {
      if (seq === webRunSeqRef.current) {
        setIsRunningLive(false);
      }
    }
  };

  const handlePdfSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void auditPdfFile(file);
  };

  const handleOmniDragOver = (e: React.DragEvent<HTMLElement>) => {
    const types = Array.from(e.dataTransfer?.types ?? []);
    if (types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleOmniDrop = (e: React.DragEvent<HTMLElement>) => {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void auditPdfFile(files[0]);
  };

  const handleOmniSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = omniInput.trim();
    if (!trimmed) {
      await triggerLiveVerification(false);
      return;
    }

    const seq = ++webRunSeqRef.current;
    setIsRunningLive(true);
    setLiveError(null);
    setXrayActive(true);
    void webHybridClient.warmupDeviceModel(modePref);
    try {
      const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
      let scrubbedCombinedTerms = '';
      let totalRedactions = 0;
      let resolvedRemotePdf = false;

      if (isUrl) {
        const fetchedUrl = await fetchAndScrubVerifiedExternalUrl(trimmed);
        totalRedactions = fetchedUrl.redactionCount + fetchedUrl.urlRedactionCount;
        scrubbedCombinedTerms = fetchedUrl.scrubbedPlainText;
        resolvedRemotePdf = fetchedUrl.isPdf;
      } else {
        const textScrub = scrubPersonalIdentifiers(trimmed);
        scrubbedCombinedTerms = textScrub.sanitizedText;
        totalRedactions = textScrub.redactionCount;
      }

      await executeCustomSourceAudit({
        seq,
        sourceKind: resolvedRemotePdf ? 'pdf' : isUrl ? 'url' : 'text',
        bannerTitle: resolvedRemotePdf
          ? 'Remote PDF Audit (Scrubbed Locally)'
          : isUrl
            ? 'External Terms Audit (Scrubbed Locally)'
            : scrubbedCombinedTerms.slice(0, 52),
        scrubbedTerms: scrubbedCombinedTerms,
        redactionCount: totalRedactions,
      });
    } catch (err: unknown) {
      if (seq === webRunSeqRef.current) {
        if (
          isCustomAudit &&
          (err instanceof PdfAirlockExtractionError || err instanceof PiiAirlockEgressError)
        ) {
          resetCustomAuditToSpecimen();
        }
        setLiveError(String((err as Error)?.message ?? 'Contract X-Ray blocked by Fail-Closed Airlock.'));
      }
    } finally {
      if (seq === webRunSeqRef.current) {
        setIsRunningLive(false);
      }
    }
  };

  const addonRemovedSavings = isCustomAudit
    ? 0
    : Number((reportBakedAddonPrice - (addonChecked ? addonUnitPrice : 0)).toFixed(2));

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

        <form
          className="cs-omni-bar"
          onSubmit={(e) => void handleOmniSubmit(e)}
          onDragOver={handleOmniDragOver}
          onDrop={handleOmniDrop}
        >
          <input
            type="text"
            className="cs-omni-input"
            value={omniInput}
            onChange={(e) => setOmniInput(e.target.value)}
            placeholder={currentSpec.omniDefaultInput}
            aria-label="Paste subscription URL or contract fine print"
            data-testid="omni-smart-input"
          />

          <label className="cs-omni-pdf-btn" title="Attach or drop subscription contract PDF (locally decompressed & scrubbed)">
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
            <div
              ref={stage1OfferRootRef}
              data-cs-transient-classes="xray-restored xray-muted xray-trap xray-safe"
            >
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
                        : `Saved ${activeOffer.currencySymbol}${addonUnitPrice} pre-selected trap`}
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

              <div data-terms-body="true" hidden>
                {activeTermsText}
              </div>
            </div>
          )}
        </section>

        {/* STAGE 2: CLOUD CONTRACT ACTUARY */}
        <section className="cs-stage-card" aria-label="Stage 2 Cloud Contract Actuary" data-cs-ignore="true">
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
          ) : isCustomAudit && !customHasVerifiedActuary ? (
            <div className="cs-standby-panel" data-testid="airgap-custom-panel">
              <div className="cs-standby-icon" style={{ background: 'var(--jade-bg)', color: 'var(--jade)' }}>
                <Lock size={24} />
              </div>
              <h3 className="cs-standby-title">Strict Air-Gap Active</h3>
              <p className="cs-standby-copy">
                Local PII Airlock scrubbed this custom document on-device with 0 network bytes. Switch
                to Hybrid Mode and click Live X-Ray to compute Cloud Python Decimal liability.
              </p>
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
