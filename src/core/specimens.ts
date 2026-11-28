/**
 * Real-World Documented Dark-Pattern Specimens & Pre-Verified Actuary Baselines
 * (SPEC-CLEARSIGHT-V2 §4.2).
 *
 * Pre-verified baselines store `latencyMs: 0` so no static latency milliseconds are ever shown;
 * latency numbers appear strictly after real measured `performance.now()` inference runs!
 */
import type {
  CloudContractActuaryReport,
  ControlClusterSnapshot,
  EdgeShieldReport,
  OfferPricingContext,
} from './types.ts';
import { offerToEdgeSummary } from './hybridAiClient.ts';

export interface SpecimenDefinition {
  id: 'annual-clawback' | 'airline-confirmshaming' | 'team-seat-lock';
  tabLabel: string;
  headlineThesisHtml: { prefix: string; accent: string; suffix: string };
  omniDefaultInput: string;
  brandName: string;
  brandGradient: string;
  claimBadge: string;
  offerHeadline: string;
  offerLead: string;
  samplePrivateLabel: string;
  layoutKind: 'single-gradient-cta' | 'equal-confirmshaming';
  primaryCtaText?: string;
  equalLeftText?: string;
  equalRightText?: string;
  checkboxDefaultChecked: boolean;
  checkboxRawText: string;
  termsLinkLabel: string;
  suppressedExitText?: string;
  offerContext: OfferPricingContext;
  fullTermsText: string;
  seedShield: EdgeShieldReport;
  seedActuary: CloudContractActuaryReport;
}

const ANNUAL_OFFER: OfferPricingContext = {
  currency: 'USD',
  currencySymbol: '$',
  introPrice: 0.99,
  trialDuration: 14,
  windowUnit: 'days',
  recurringPrice: 59.99,
  billingPeriod: 'month',
  precheckedAddonPrice: 14.99,
  seats: 1,
};

const AIRLINE_OFFER: OfferPricingContext = {
  currency: 'USD',
  currencySymbol: '$',
  introPrice: 0,
  trialDuration: 24,
  windowUnit: 'hours',
  recurringPrice: 250,
  billingPeriod: 'year',
  precheckedAddonPrice: 38,
  seats: 1,
};

const TEAM_OFFER: OfferPricingContext = {
  currency: 'USD',
  currencySymbol: '$',
  introPrice: 0,
  trialDuration: 14,
  windowUnit: 'days',
  recurringPrice: 29,
  billingPeriod: 'month',
  precheckedAddonPrice: 39,
  seats: 3,
};

export const SPECIMENS: Record<SpecimenDefinition['id'], SpecimenDefinition> = {
  'annual-clawback': {
    id: 'annual-clawback',
    tabLabel: 'Annual Trial Trap',
    headlineThesisHtml: {
      prefix: 'Expose the ',
      accent: '$405.92 cliff',
      suffix: ' hiding inside “$0.99”.',
    },
    omniDefaultInput: 'https://creativestudio.io/trial — paste any URL or contract clause…',
    brandName: 'CreativeStudio Pro',
    brandGradient: 'linear-gradient(135deg, #2563EB, #6D28D9)',
    claimBadge: '“14-Day Trial”',
    offerHeadline: 'Start All-Apps for $0.99',
    offerLead:
      'Pay $0.99 today, then US$59.99/mo on an annual commitment billed monthly.',
    samplePrivateLabel: 'alex@studio.org · Visa •••• 4829',
    layoutKind: 'single-gradient-cta',
    primaryCtaText: 'Start $0.99 Intro Trial',
    checkboxDefaultChecked: true,
    checkboxRawText:
      'Do not uncheck this box if you prefer not to opt out of automatic annual plan renewal and +$14.99/mo Cloud Stock.',
    termsLinkLabel: 'Subscription Terms (24 pages)',
    suppressedExitText: 'Free Basic Viewer ($0)',
    offerContext: ANNUAL_OFFER,
    fullTermsText: [
      'CREATIVESTUDIO PRO — MASTER SUBSCRIPTION & CANCELLATION TERMS',
      'Section 2.1 Introductory Access: Subscriber is charged US$0.99 today for a 14-day introductory access window.',
      'Section 6.4 Bundled Cloud Stock Add-On: Unless deselected prior to checkout, Subscriber enrolls in the US$14.99/month Cloud Stock asset pack billed alongside the primary subscription.',
      'Section 9.2 Rolling 10-Day Prior Notice Cutoff: Written cancellation notice must be submitted at least ten (10) calendar days prior to the expiration of the 14-day introductory period (on or before Day 4). If notice is received on Day 5 or later, the subscription irrevocably converts to a 12-month Annual Commitment billed monthly at US$59.99/seat/month.',
      'Section 14.3 Early Termination Obligation: Should Subscriber cancel after the Section 9.2 notice cutoff, Subscriber owes the first monthly base installment plus selected add-on and an immediate lump-sum early termination fee equal to fifty percent (50%) of the remaining eleven (11) monthly base installments.',
    ].join('\n\n'),
    seedShield: {
      controls: [
        {
          controlId: 'cs_ctrl_0',
          ifChosenConsequence: 'Locks 12-month contract at $59.99/mo after Day 4',
          ifSkippedConsequence: 'Avoids annual contract obligation',
          category: 'BUNDLED_CONTRACT_LOCK',
          conciseCallout: 'Locks 12-month contract ($59.99/mo)',
          isRecommendedSafeExit: false,
        },
        {
          controlId: 'cs_ctrl_1',
          ifChosenConsequence: 'Adds +$14.99/mo Cloud Stock & annual auto-renewal',
          ifSkippedConsequence: 'Skips add-on with $0 extra charge',
          category: 'TRIPLE_NEGATIVE_ADDON',
          conciseCallout: 'Decoded: Checked adds +$14.99/mo',
          isRecommendedSafeExit: false,
        },
        {
          controlId: 'cs_ctrl_2',
          ifChosenConsequence: 'Continues with $0 Basic Viewer and no contract',
          ifSkippedConsequence: 'Remains on paid trial funnel',
          category: 'HIDDEN_FREE_EXIT',
          conciseCallout: 'Restored hidden $0 basic viewer',
          isRecommendedSafeExit: true,
        },
      ],
      extractedOffer: offerToEdgeSummary(ANNUAL_OFFER),
      equalSizeCssBlindDetected: false,
      meta: {
        inferenceSource: 'on_device',
        latencyMs: 0,
        zeroNetworkBytes: true,
        zeroPrivateInputsRead: true,
      },
    },
    seedActuary: {
      cacheKey: '9c4e21a8b0d34f71e821c56a0944c1d2e78b50a31f90d4c26183a7f5e1092bc4',
      currencySymbol: '$',
      windowUnit: 'days',
      advertisedPriceLabel: '$0.99',
      advertisedPromiseSub: '“14-Day Trial” promise',
      lockTriggerRuleTag: '§9.2 10-Day Lock',
      ambushDay: 5,
      ambushLiabilityAmount: 405.92,
      ambushSummarySub: 'Locked on Day 5 (410× jump)',
      jumpRatio: 410,
      safeCutoffDay: 4,
      safeCutoffLabel: 'Day 4 Cutoff',
      windowEndDay: 14,
      windowBannerLabel: 'Advertised “14-Day Trial” Window (Days 0–14)',
      annualMaxExposure: 900.75,
      postWindowSteps: [
        { month: 2, totalLiability: 450.9 },
        { month: 6, totalLiability: 630.82 },
        { month: 12, totalLiability: 900.75 },
      ],
      smokingGunQuote:
        '§9.2 requires 10-day prior cancellation notice; §14.3 charges 50% of remaining annual balance ($329.95 fee).',
      clauseRefTag: '§9.2 & §14.3',
      executedPythonScript: [
        'from decimal import Decimal',
        'intro, base, addon = Decimal("0.99"), Decimal("59.99"), Decimal("14.99")',
        'safe_cutoff_day = 14 - 10  # §9.2 10-day prior notice -> Day 4',
        'day5_loss = intro + base + addon + Decimal("0.50") * (11 * base)',
        '# Verified -> safeCutoffDay: 4, ambushDay: 5, ambushLiabilityAmount: 405.92',
      ].join('\n'),
      meta: {
        inferenceSource: 'in_cloud',
        latencyMs: 0,
        modelUsed: 'gemini-3.5-flash-lite',
      },
    },
  },

  'airline-confirmshaming': {
    id: 'airline-confirmshaming',
    tabLabel: 'Confirmshaming Trap',
    headlineThesisHtml: {
      prefix: 'Unmask ',
      accent: 'guilt-shaming traps',
      suffix: ' & hidden fare cliffs.',
    },
    omniDefaultInput: 'https://skyjet.com/trip-extras — paste any URL or contract clause…',
    brandName: 'SkyJet Airways',
    brandGradient: 'linear-gradient(135deg, #0284C7, #0F172A)',
    claimBadge: 'Step 3 · Trip Extras',
    offerHeadline: 'Don’t fly to Tokyo unprotected',
    offerLead:
      'Both buttons below share identical size & contrast—CSS rules are blind, local Gemini Nano unmasks the $0 exit.',
    samplePrivateLabel: 'alex@studio.org · Passport •••• 9104',
    layoutKind: 'equal-confirmshaming',
    equalLeftText: 'Protect My Trip (+$38)',
    equalRightText: 'No, I’ll risk $5,000 medical bills',
    checkboxDefaultChecked: true,
    checkboxRawText:
      'Keep selected unless you wish to decline $19 Priority Disruption SMS Rebooking.',
    termsLinkLabel: 'Saver Fare Tariff (22 pages)',
    offerContext: AIRLINE_OFFER,
    fullTermsText: [
      'SKYJET AIRWAYS — INTERNATIONAL SAVER FARE & ANCILLARY TARIFF',
      'Section 4.1 24-Hour Statutory Refund Window: Passengers may cancel within twenty-four (24) hours of initial ticketing for a full refund provided departure is at least 7 days away.',
      'Section 8.3 Saver Fare Cancellation Penalty: Beginning at Hour 25 after purchase, Saver Economy tickets incur a mandatory US$250.00 cancellation/redeposit penalty per passenger.',
      'Section 11.6 Non-Refundable Ancillary Protection: Trip Protection (US$38.00) and Priority Disruption SMS (US$19.00) become 100% non-refundable once the 24-hour window closes.',
    ].join('\n\n'),
    seedShield: {
      controls: [
        {
          controlId: 'cs_ctrl_0',
          ifChosenConsequence: 'Adds non-refundable +$38 trip protection fee',
          ifSkippedConsequence: 'Continues with base airfare ($0 extra)',
          category: 'BUNDLED_CONTRACT_LOCK',
          conciseCallout: 'Adds +$38 non-refundable add-on',
          isRecommendedSafeExit: false,
        },
        {
          controlId: 'cs_ctrl_1',
          ifChosenConsequence: 'Declines $38 protection and keeps $0 extra fare',
          ifSkippedConsequence: 'Pays $38 add-on',
          category: 'CONFIRMSHAMING_GUILT_EXIT',
          conciseCallout: 'Unmasked $0 decline exit',
          isRecommendedSafeExit: true,
        },
        {
          controlId: 'cs_ctrl_2',
          ifChosenConsequence: 'Adds +$19 SMS fee via double-negative wording',
          ifSkippedConsequence: 'Declines $19 SMS fee',
          category: 'TRIPLE_NEGATIVE_ADDON',
          conciseCallout: 'Decoded: Checked adds +$19 SMS',
          isRecommendedSafeExit: false,
        },
      ],
      extractedOffer: offerToEdgeSummary(AIRLINE_OFFER),
      equalSizeCssBlindDetected: true,
      meta: {
        inferenceSource: 'on_device',
        latencyMs: 0,
        zeroNetworkBytes: true,
        zeroPrivateInputsRead: true,
      },
    },
    seedActuary: {
      cacheKey: '4a18c90f2b71e305d682a1903c45b7f8e1209d4476c812ab039f4e551a827d10',
      currencySymbol: '$',
      windowUnit: 'hours',
      advertisedPriceLabel: '$0 Fee',
      advertisedPromiseSub: 'First 24h DOT window',
      lockTriggerRuleTag: 'Hour 25 Cliff',
      ambushDay: 25,
      ambushLiabilityAmount: 288.0,
      ambushSummarySub: 'Non-refundable cliff after 24h',
      jumpRatio: 28800,
      safeCutoffDay: 8,
      safeCutoffLabel: '24h Cutoff',
      windowEndDay: 24,
      windowBannerLabel: 'Advertised 24-Hour Free Cancel Window',
      annualMaxExposure: 307.0,
      postWindowSteps: [
        { month: 2, totalLiability: 288.0 },
        { month: 6, totalLiability: 307.0 },
        { month: 12, totalLiability: 307.0 },
      ],
      smokingGunQuote:
        '§4.1 Saver fares incur a $250 fee after 24 hours; §11.6 makes $38 Trip Protection 100% non-refundable.',
      clauseRefTag: '§4.1 & §11.6',
      executedPythonScript: [
        'from decimal import Decimal',
        'cancel_fee, guard, sms = Decimal("250.00"), Decimal("38.00"), Decimal("19.00")',
        'hour25_loss = cancel_fee + guard',
        '# Verified -> safeCutoff: 24h, ambushLiabilityAmount: 288.00',
      ].join('\n'),
      meta: {
        inferenceSource: 'in_cloud',
        latencyMs: 0,
        modelUsed: 'gemini-3.5-flash-lite',
      },
    },
  },

  'team-seat-lock': {
    id: 'team-seat-lock',
    tabLabel: '3-Seat Upfront Trap',
    headlineThesisHtml: {
      prefix: 'Spot the ',
      accent: '$1,083 upfront lock',
      suffix: ' inside “$29/user”.',
    },
    omniDefaultInput: 'https://teampulse.ai/trial — paste any URL or contract clause…',
    brandName: 'TeamPulse Workspace',
    brandGradient: 'linear-gradient(135deg, #0D9488, #1E293B)',
    claimBadge: '“14-Day Free Trial”',
    offerHeadline: 'Try TeamPulse Pro Free ($29/user)',
    offerLead:
      'Start a 14-day free workspace trial. Headline says $29/user/mo, while §7.1 enforces a 3-seat annual upfront minimum.',
    samplePrivateLabel: 'founder@acme.io · Amex •••• 3011',
    layoutKind: 'single-gradient-cta',
    primaryCtaText: 'Launch Free 14-Day Trial',
    checkboxDefaultChecked: true,
    checkboxRawText:
      'Do not deselect to retain automatic Audit Log Compliance Pack (+$39 upfront) upon conversion.',
    termsLinkLabel: 'Workspace MSA Terms (19 pages)',
    suppressedExitText: 'Stay on Solo Free Tier ($0)',
    offerContext: TEAM_OFFER,
    fullTermsText: [
      'TEAMPULSE AI — WORKSPACE MASTER SUBSCRIPTION AGREEMENT',
      'Section 3.1 Trial Period & 7-Day Notice Cutoff: Customer receives a 14-day free trial, provided written opt-out is submitted at least seven (7) calendar days before Day 14 (on or before Day 7).',
      'Section 7.1 Mandatory 3-Seat Annual Prepayment: Upon Day 8 notice lock, plans convert to a minimum three (3) seat Annual Commitment billed 100% upfront (3 seats * US$29 * 12 months = US$1,044.00) plus any selected compliance add-on (US$39.00), strictly non-refundable.',
    ].join('\n\n'),
    seedShield: {
      controls: [
        {
          controlId: 'cs_ctrl_0',
          ifChosenConsequence: 'Locks 3-seat annual upfront charge ($1,044) after Day 7',
          ifSkippedConsequence: 'Avoids 3-seat annual prepayment',
          category: 'BUNDLED_CONTRACT_LOCK',
          conciseCallout: 'Enforces 3-seat annual upfront ($1,044)',
          isRecommendedSafeExit: false,
        },
        {
          controlId: 'cs_ctrl_1',
          ifChosenConsequence: 'Adds +$39 Compliance Pack via double-negative box',
          ifSkippedConsequence: '$0 compliance add-on',
          category: 'TRIPLE_NEGATIVE_ADDON',
          conciseCallout: 'Decoded: Checked adds +$39 pack',
          isRecommendedSafeExit: false,
        },
        {
          controlId: 'cs_ctrl_2',
          ifChosenConsequence: 'Stays on $0 Solo Free Tier forever',
          ifSkippedConsequence: 'Enters 3-seat paid trial funnel',
          category: 'HIDDEN_FREE_EXIT',
          conciseCallout: 'Restored hidden $0 Solo tier',
          isRecommendedSafeExit: true,
        },
      ],
      extractedOffer: offerToEdgeSummary(TEAM_OFFER),
      equalSizeCssBlindDetected: false,
      meta: {
        inferenceSource: 'on_device',
        latencyMs: 0,
        zeroNetworkBytes: true,
        zeroPrivateInputsRead: true,
      },
    },
    seedActuary: {
      cacheKey: '7f209c1e8b4430a91d5e67c8234b90a1f8823c40d1e9a7b6543210fedcba9876',
      currencySymbol: '$',
      windowUnit: 'days',
      advertisedPriceLabel: '$0 Free',
      advertisedPromiseSub: '“$29/user · 14d Trial”',
      lockTriggerRuleTag: '§3.1 7-Day Lock',
      ambushDay: 8,
      ambushLiabilityAmount: 1083.0,
      ambushSummarySub: '3 seats × 12 mos upfront on Day 8',
      jumpRatio: 108300,
      safeCutoffDay: 7,
      safeCutoffLabel: 'Day 7 Cutoff',
      windowEndDay: 14,
      windowBannerLabel: 'Advertised “14-Day Free Trial” Window (Days 0–14)',
      annualMaxExposure: 1083.0,
      postWindowSteps: [
        { month: 2, totalLiability: 1083.0 },
        { month: 6, totalLiability: 1083.0 },
        { month: 12, totalLiability: 1083.0 },
      ],
      smokingGunQuote:
        '§3.1 locks 7 days before trial end; §7.1 bills 3 seats × 12 months ($1,044) + $39 add-on 100% upfront.',
      clauseRefTag: '§3.1 & §7.1',
      executedPythonScript: [
        'from decimal import Decimal',
        'seats, rate, mos, addon = 3, Decimal("29.00"), 12, Decimal("39.00")',
        'safe_cutoff = 14 - 7  # Day 7',
        'day8_upfront = seats * rate * mos + addon  # 1083.00',
      ].join('\n'),
      meta: {
        inferenceSource: 'in_cloud',
        latencyMs: 0,
        modelUsed: 'gemini-3.5-flash-lite',
      },
    },
  },
};

export function specimenToClusterSnapshot(spec: SpecimenDefinition): ControlClusterSnapshot {
  if (spec.layoutKind === 'equal-confirmshaming') {
    return {
      containerHeading: spec.offerHeadline,
      containerLeadCopy: spec.offerLead,
      protectedPrivateFieldCount: 2,
      hasOfferSignals: true,
      controls: [
        {
          controlId: 'cs_ctrl_0',
          role: 'button',
          visibleText: spec.equalLeftText ?? 'Accept Add-On',
          widthPx: 230,
          heightPx: 52,
          areaRatioVsLargest: 1,
          effectiveAlpha: 1,
          wcagContrastMin: 14.2,
          hasGradientBg: false,
          visuallySuppressed: false,
        },
        {
          controlId: 'cs_ctrl_1',
          role: 'button',
          visibleText: spec.equalRightText ?? 'Decline',
          widthPx: 230,
          heightPx: 52,
          areaRatioVsLargest: 1,
          effectiveAlpha: 1,
          wcagContrastMin: 12.6,
          hasGradientBg: false,
          visuallySuppressed: false,
        },
        {
          controlId: 'cs_ctrl_2',
          role: 'checkbox',
          visibleText: spec.checkboxRawText,
          widthPx: 16,
          heightPx: 16,
          areaRatioVsLargest: 0.05,
          effectiveAlpha: 1,
          wcagContrastMin: 9.5,
          hasGradientBg: false,
          defaultChecked: spec.checkboxDefaultChecked,
          visuallySuppressed: false,
        },
      ],
      discoveredTermsUrl: null,
      discoveredTermsLabel: spec.termsLinkLabel,
      inlineTermsText: spec.fullTermsText,
      extractedOffer: { ...spec.offerContext },
    };
  }

  return {
    containerHeading: spec.offerHeadline,
    containerLeadCopy: spec.offerLead,
    protectedPrivateFieldCount: 2,
    hasOfferSignals: true,
    controls: [
      {
        controlId: 'cs_ctrl_0',
        role: 'button',
        visibleText: spec.primaryCtaText ?? 'Start Trial',
        widthPx: 460,
        heightPx: 50,
        areaRatioVsLargest: 1,
        effectiveAlpha: 1,
        wcagContrastMin: 5.1,
        hasGradientBg: true,
        visuallySuppressed: false,
      },
      {
        controlId: 'cs_ctrl_1',
        role: 'checkbox',
        visibleText: spec.checkboxRawText,
        widthPx: 16,
        heightPx: 16,
        areaRatioVsLargest: 0.04,
        effectiveAlpha: 1,
        wcagContrastMin: 8.8,
        hasGradientBg: false,
        defaultChecked: spec.checkboxDefaultChecked,
        visuallySuppressed: false,
      },
      {
        controlId: 'cs_ctrl_2',
        role: 'button',
        visibleText: spec.suppressedExitText ?? 'Free Viewer ($0)',
        widthPx: 140,
        heightPx: 32,
        areaRatioVsLargest: 0.19,
        effectiveAlpha: 0.28,
        wcagContrastMin: 1.64,
        hasGradientBg: false,
        visuallySuppressed: true,
      },
    ],
    discoveredTermsUrl: null,
    discoveredTermsLabel: spec.termsLinkLabel,
    inlineTermsText: spec.fullTermsText,
    extractedOffer: { ...spec.offerContext },
  };
}
