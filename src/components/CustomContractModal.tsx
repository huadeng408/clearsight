import React, { useState } from 'react';
import { Upload, X } from 'lucide-react';
import { extractOfferPricingFromCopy } from '../core/domClusterResolver.ts';
import type { OfferPricingContext } from '../core/types.ts';

interface CustomContractModalProps {
  isRunning: boolean;
  errorMsg: string | null;
  onSubmitCustomXray: (payload: {
    offerHeadline: string;
    checkoutCopy: string;
    termsText: string;
    externalTermsUrl: string | null;
    pdfBase64NoPrefix: string | null;
    offer: OfferPricingContext;
  }) => void;
  onClose: () => void;
}

export const CustomContractModal: React.FC<CustomContractModalProps> = ({
  isRunning,
  errorMsg,
  onSubmitCustomXray,
  onClose,
}) => {
  const [checkoutCopy, setCheckoutCopy] = useState(
    'Start 7-Day Trial for $1.00 today, then US$49.00/mo billed on an annual commitment (+$12.00/mo AI Credits checked).',
  );
  const [termsText, setTermsText] = useState(
    'Section 5.2 Prior Notice: Written cancellation is required at least 4 calendar days before the 7-day trial expires (by Day 3). Canceling on Day 4 or later triggers the first monthly charge ($49.00 + $12.00 add-on) plus a 50% early termination fee on the remaining 11 months.',
  );
  const [externalUrl, setExternalUrl] = useState('');
  const [seats, setSeats] = useState(1);
  const [pdfName, setPdfName] = useState<string | null>(null);
  const [pdfBase64, setPdfBase64] = useState<string | null>(null);

  const handlePdfUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPdfName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result ?? '');
      const commaIdx = res.indexOf(',');
      setPdfBase64(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.readAsDataURL(file);
  };

  const handleRun = (e: React.FormEvent) => {
    e.preventDefault();
    const extracted = extractOfferPricingFromCopy(checkoutCopy);
    onSubmitCustomXray({
      offerHeadline: checkoutCopy.slice(0, 64),
      checkoutCopy,
      termsText,
      externalTermsUrl: externalUrl.trim() || null,
      pdfBase64NoPrefix: pdfBase64,
      offer: {
        ...extracted,
        seats: Math.max(1, seats),
      },
    });
  };

  return (
    <div className="cs-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <form className="cs-modal-panel" onClick={(e) => e.stopPropagation()} onSubmit={handleRun}>
        <div className="cs-modal-header">
          <div>
            <h2 className="cs-modal-title">Custom Offer &amp; Contract X-Ray</h2>
            <p style={{ fontSize: '14px', color: 'var(--ink-secondary)', marginTop: '2px' }}>
              Personal emails and card numbers are scrubbed locally before Cloud Python audit.
            </p>
          </div>
          <button type="button" className="cs-ghost-btn" onClick={onClose}>
            <X size={16} />
            <span>Close</span>
          </button>
        </div>

        <div>
          <label className="cs-field-label" htmlFor="custom-checkout-copy">
            1. Advertised Checkout Offer Copy
          </label>
          <input
            id="custom-checkout-copy"
            className="cs-text-input"
            value={checkoutCopy}
            onChange={(e) => setCheckoutCopy(e.target.value)}
            required
          />
        </div>

        <div>
          <label className="cs-field-label" htmlFor="custom-terms-text">
            2. Subscription Fine Print / Cancellation Clauses (or upload PDF below)
          </label>
          <textarea
            id="custom-terms-text"
            className="cs-textarea"
            value={termsText}
            onChange={(e) => setTermsText(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px', gap: '12px' }}>
          <div>
            <label className="cs-field-label" htmlFor="custom-terms-url">
              Optional Public Terms URL (Gemini urlContext)
            </label>
            <input
              id="custom-terms-url"
              className="cs-text-input"
              placeholder="https://example.com/subscription-terms"
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
            />
          </div>
          <div>
            <label className="cs-field-label" htmlFor="custom-seats">
              Seats
            </label>
            <input
              id="custom-seats"
              type="number"
              min={1}
              max={100}
              className="cs-text-input mono"
              value={seats}
              onChange={(e) => setSeats(Math.max(1, Number(e.target.value) || 1))}
            />
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
          <label className="cs-ghost-btn" style={{ cursor: 'pointer' }}>
            <Upload size={15} />
            <span>{pdfName ? `PDF Attached: ${pdfName}` : 'Attach Contract PDF'}</span>
            <input type="file" accept="application/pdf" hidden onChange={handlePdfUpload} />
          </label>

          <button type="submit" className="cs-primary-btn active-jade" disabled={isRunning}>
            <span>{isRunning ? 'Running Hybrid X-Ray…' : 'Run Live Hybrid X-Ray'}</span>
          </button>
        </div>

        {errorMsg && (
          <div className="cs-callout-strip vermilion" role="alert">
            <span>{errorMsg}</span>
          </div>
        )}
      </form>
    </div>
  );
};
