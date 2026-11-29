import React from 'react';
import { RefreshCw, X } from 'lucide-react';
import type { CloudContractActuaryReport } from '../core/types.ts';
import { formatModalRuntimeSubtitle } from '../core/telemetryLabels.ts';

interface ActuaryProofModalProps {
  report: CloudContractActuaryReport;
  fullTermsText: string;
  isLiveRunning: boolean;
  liveError: string | null;
  onRunLiveCloudPython: () => void;
  onClose: () => void;
}

export const ActuaryProofModal: React.FC<ActuaryProofModalProps> = ({
  report,
  fullTermsText,
  isLiveRunning,
  liveError,
  onRunLiveCloudPython,
  onClose,
}) => {
  const subtitle = formatModalRuntimeSubtitle({
    source: report.meta.inferenceSource,
    modelUsed: report.meta.modelUsed,
    latencyMs: report.meta.latencyMs,
  });

  return (
    <div className="cs-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" data-cs-ignore="true">
      <div className="cs-modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="cs-modal-header">
          <div>
            <h2 className="cs-modal-title">Cloud Python Actuary Proof</h2>
            <p style={{ fontSize: '14px', color: 'var(--ink-secondary)', marginTop: '2px' }}>
              {subtitle}
            </p>
          </div>
          <button type="button" className="cs-ghost-btn" onClick={onClose} aria-label="Close modal">
            <X size={16} />
            <span>Close</span>
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <span className="mono" style={{ fontSize: '13.5px', color: 'var(--ink-secondary)' }}>
            Composite Hash: {report.cacheKey.slice(0, 20)}…
          </span>
          <button
            type="button"
            className="cs-primary-btn active-jade"
            disabled={isLiveRunning}
            onClick={onRunLiveCloudPython}
            data-testid="run-live-cloud-python-btn"
          >
            <RefreshCw size={15} />
            <span>
              {isLiveRunning ? 'Running Cloud Python Sandbox…' : 'Re-Verify Live in Cloud Python'}
            </span>
          </button>
        </div>

        {liveError && (
          <div className="cs-callout-strip vermilion" role="alert">
            <span>{liveError}</span>
          </div>
        )}

        <div>
          <span className="cs-field-label">Executed Python decimal.Decimal Sandbox Code</span>
          <pre className="cs-code-block">{report.executedPythonScript}</pre>
        </div>

        <div>
          <span className="cs-field-label">Audited Contract Clauses ({report.clauseRefTag})</span>
          <div
            style={{
              background: 'var(--paper)',
              border: '1px solid var(--line)',
              borderRadius: '12px',
              padding: '14px 16px',
              fontSize: '14px',
              lineHeight: 1.55,
              color: 'var(--ink-secondary)',
              whiteSpace: 'pre-wrap',
              maxHeight: '200px',
              overflowY: 'auto',
            }}
          >
            {fullTermsText}
          </div>
        </div>
      </div>
    </div>
  );
};
