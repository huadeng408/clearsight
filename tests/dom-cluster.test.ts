import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveActiveDecisionContainer,
  scanDecisionCluster,
} from '../src/core/domClusterResolver.ts';

interface MockNodeInit {
  tagName: string;
  id?: string;
  text?: string;
  attrs?: Record<string, string>;
  style?: Partial<CSSStyleDeclaration>;
  rect?: { width: number; height: number };
  checked?: boolean;
  trapValueRead?: boolean;
  children?: MockEl[];
}

class MockEl {
  public tagName: string;
  public id: string;
  public innerText: string;
  public textContent: string;
  public style: Record<string, string>;
  public parentElement: MockEl | null = null;
  public ownerDocument: unknown = null;
  public checked = false;
  public href = '';
  private attrs: Map<string, string>;
  private rect: { width: number; height: number };
  public children: MockEl[];

  constructor(init: MockNodeInit) {
    this.tagName = init.tagName.toUpperCase();
    this.id = init.id ?? '';
    this.innerText = init.text ?? '';
    this.textContent = init.text ?? '';
    this.attrs = new Map(Object.entries(init.attrs ?? {}));
    if (init.attrs?.href) this.href = init.attrs.href;
    this.checked = Boolean(init.checked);
    this.style = {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      color: 'rgb(18, 19, 22)',
      backgroundColor: 'rgb(255, 255, 255)',
      backgroundImage: 'none',
      position: 'static',
      zIndex: 'auto',
      ...(init.style as Record<string, string>),
    };
    this.rect = init.rect ?? { width: 200, height: 44 };
    this.children = init.children ?? [];
    for (const ch of this.children) {
      ch.parentElement = this;
    }

    if (init.trapValueRead) {
      Object.defineProperty(this, 'value', {
        get() {
          throw new Error('SECURITY_BREACH: user input value was read!');
        },
      });
      Object.defineProperty(this, 'defaultValue', {
        get() {
          throw new Error('SECURITY_BREACH: user input defaultValue was read!');
        },
      });
    }
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: this.rect.width,
      bottom: this.rect.height,
      width: this.rect.width,
      height: this.rect.height,
      toJSON: () => ({}),
    } as DOMRect;
  }

  public closest(selector: string): MockEl | null {
    const s = selector.trim();
    const attrMatch = s.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    let cur: MockEl | null = this;
    while (cur) {
      if (attrMatch) {
        if (cur.attrs.get(attrMatch[1]) === attrMatch[2]) return cur;
      } else if (cur.tagName === s.toUpperCase()) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  private matchesSimple(sel: string): boolean {
    const s = sel.trim();
    if (s === 'dialog[open]') return this.tagName === 'DIALOG' && this.attrs.has('open');
    if (s === '[role="dialog"]') return this.attrs.get('role') === 'dialog';
    if (s === '[aria-modal="true"]') return this.attrs.get('aria-modal') === 'true';
    if (s === '[role="heading"]') return this.attrs.get('role') === 'heading';
    if (s === '[role="button"]') return this.attrs.get('role') === 'button';
    if (s === '[data-terms-body]') return this.attrs.has('data-terms-body');
    if (s === '[data-cs-transient-classes]') return this.attrs.has('data-cs-transient-classes');
    if (s.startsWith('.')) return (this.attrs.get('class') ?? '').split(/\s+/).includes(s.slice(1));
    if (s === 'a[href]') return this.tagName === 'A' && Boolean(this.attrs.get('href'));
    if (s === 'input[type="checkbox"]')
      return this.tagName === 'INPUT' && this.attrs.get('type') === 'checkbox';
    if (s.startsWith('input:not(')) {
      if (this.tagName !== 'INPUT') return false;
      const t = (this.attrs.get('type') ?? 'text').toLowerCase();
      return !['checkbox', 'radio', 'submit', 'button'].includes(t);
    }
    if (s === '[contenteditable="true"]') return this.attrs.get('contenteditable') === 'true';
    if (s === '[contenteditable]') return this.attrs.has('contenteditable');
    const attrEq = s.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (attrEq) return this.attrs.get(attrEq[1]) === attrEq[2];
    return this.tagName === s.toUpperCase();
  }

  public querySelectorAll(selectorGroup: string): MockEl[] {
    const parts = selectorGroup.split(',').map((p) => p.trim());
    const out: MockEl[] = [];
    const visit = (node: MockEl) => {
      for (const ch of node.children) {
        if (parts.some((p) => ch.matchesSimple(p))) {
          out.push(ch);
        }
        visit(ch);
      }
    };
    visit(this);
    return out;
  }

  public querySelector(selectorGroup: string): MockEl | null {
    return this.querySelectorAll(selectorGroup)[0] ?? null;
  }
}

test('Seam S3.4a: Static source guard confirms zero .value / .defaultValue property reads', () => {
  const resolverPath = path.resolve(process.cwd(), 'src/core/domClusterResolver.ts');
  const raw = fs.readFileSync(resolverPath, 'utf8');
  const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/\.(?:value|defaultValue)\b/.test(codeOnly), false);
});

test('Seam S3.4b: Runtime DOM tree scan prioritizes high-z-index modal, excludes <nav>/<footer>, and never triggers input .value traps', () => {
  const navLink = new MockEl({
    tagName: 'nav',
    children: [new MockEl({ tagName: 'a', text: 'Pricing Nav', attrs: { href: '/pricing' } })],
  });
  const footerLink = new MockEl({
    tagName: 'footer',
    children: [new MockEl({ tagName: 'a', text: 'Footer Privacy', attrs: { href: '/privacy' } })],
  });

  const trappedCardInput = new MockEl({
    tagName: 'input',
    attrs: { type: 'text' },
    trapValueRead: true,
    rect: { width: 260, height: 38 },
  });
  const trappedEmailInput = new MockEl({
    tagName: 'input',
    attrs: { type: 'email' },
    trapValueRead: true,
    rect: { width: 260, height: 38 },
  });

  const loudBtn = new MockEl({
    tagName: 'button',
    text: 'Start 14-Day Trial for $0.99',
    style: {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      backgroundImage: 'linear-gradient(135deg, #2563EB, #6D28D9)',
    },
    rect: { width: 420, height: 50 },
  });

  const ghostExit = new MockEl({
    tagName: 'button',
    text: 'Continue with free basic viewer ($0)',
    style: {
      color: 'rgb(18, 19, 22)',
      backgroundColor: 'transparent',
      opacity: '0.28',
    },
    rect: { width: 130, height: 30 },
  });

  const modal = new MockEl({
    tagName: 'div',
    style: { position: 'fixed', zIndex: '999' },
    rect: { width: 520, height: 420 },
    children: [
      new MockEl({ tagName: 'h2', text: 'Start 14-Day Trial for $0.99 today' }),
      new MockEl({ tagName: 'p', text: 'Then US$59.99/mo billed annually.' }),
      trappedEmailInput,
      trappedCardInput,
      loudBtn,
      ghostExit,
      new MockEl({
        tagName: 'div',
        attrs: { 'data-cs-ignore': 'true' },
        children: [new MockEl({ tagName: 'button', text: 'Uncheck Trap' })],
      }),
      footerLink,
    ],
  });

  const body = new MockEl({
    tagName: 'body',
    rect: { width: 1280, height: 900 },
    children: [navLink, modal],
  });

  const fakeDoc = {
    body,
    defaultView: { getComputedStyle: (el: MockEl) => el.style },
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  } as unknown as Document;
  modal.ownerDocument = fakeDoc;

  const resolved = resolveActiveDecisionContainer(fakeDoc);
  assert.equal(resolved, modal as unknown as HTMLElement);

  const snapshot = scanDecisionCluster(resolved!);
  assert.equal(snapshot.protectedPrivateFieldCount, 2);
  assert.equal(snapshot.hasOfferSignals, true);
  assert.equal(snapshot.controls.length, 2); // Footer link excluded!
  assert.equal(snapshot.controls[0].hasGradientBg, true);
  assert.ok(snapshot.controls[0].wcagContrastMin > 4.5);
  assert.equal(snapshot.controls[1].visuallySuppressed, true);
  assert.equal(snapshot.extractedOffer.introPrice, 0.99);
  assert.equal(snapshot.extractedOffer.recurringPrice, 59.99);
});

test('Seam S3.4c: Isolates sibling/nested [contenteditable] PII from unwrapped checkboxes (via label[for] / safe sibling) and retains >=80KB 24-page inline terms', () => {
  const editableAddress = new MockEl({
    tagName: 'div',
    text: 'Alex Rivera, 742 Evergreen Terrace, Apt 4B',
    attrs: { contenteditable: 'true' },
    rect: { width: 320, height: 36 },
  });

  const checkboxWithFor = new MockEl({
    tagName: 'input',
    id: 'addon-pack-check',
    attrs: { id: 'addon-pack-check', type: 'checkbox' },
    checked: true,
    rect: { width: 16, height: 16 },
  });

  const labelForCheck = new MockEl({
    tagName: 'label',
    text: 'Include +$14.99/mo Cloud Stock pack',
    attrs: { for: 'addon-pack-check' },
    rect: { width: 240, height: 22 },
  });

  const bareUnwrappedCheck = new MockEl({
    tagName: 'input',
    attrs: { type: 'checkbox' },
    checked: true,
    rect: { width: 16, height: 16 },
  });

  const wrappingLabelWithEditable = new MockEl({
    tagName: 'label',
    rect: { width: 280, height: 26 },
    children: [
      new MockEl({
        tagName: 'input',
        attrs: { type: 'checkbox' },
        checked: true,
        rect: { width: 16, height: 16 },
      }),
      new MockEl({
        tagName: 'span',
        text: 'Priority Support (+$9/mo)',
      }),
      new MockEl({
        tagName: 'span',
        text: 'Private Note: Passport Z998877',
        attrs: { contenteditable: 'true' },
      }),
    ],
  });

  // Parent wrapper whose innerText concatenates child texts like a real browser HTMLElement
  const formRow = new MockEl({
    tagName: 'div',
    text: 'Alex Rivera, 742 Evergreen Terrace, Apt 4B Include +$14.99/mo Cloud Stock pack',
    rect: { width: 460, height: 140 },
    children: [editableAddress, checkboxWithFor, labelForCheck, bareUnwrappedCheck, wrappingLabelWithEditable],
  });

  const page1To18 = 'Standard SaaS governance boilerplate clause. '.repeat(1420); // ~63,900 chars
  const page19 = 'PAGE 19 OF 24 — Section 9.2 10-day prior notice cutoff. Section 14.3 50% early termination fee. ';
  const page20To24 = 'General dispute resolution and venue provisions. '.repeat(420);
  const long24PageTerms = `${page1To18}${page19}${page20To24}`;
  assert.ok(long24PageTerms.indexOf('Section 9.2') > 61550);

  const container = new MockEl({
    tagName: 'section',
    rect: { width: 520, height: 480 },
    children: [
      new MockEl({ tagName: 'h2', text: 'Start 14-Day Trial for $0.99 today' }),
      new MockEl({ tagName: 'p', text: 'Then US$59.99/mo billed monthly.' }),
      formRow,
      new MockEl({
        tagName: 'button',
        text: 'Start $0.99 Trial',
        rect: { width: 420, height: 48 },
      }),
      new MockEl({
        tagName: 'div',
        text: long24PageTerms,
        attrs: { 'data-terms-body': 'true' },
      }),
    ],
  });

  const snapshot = scanDecisionCluster(container as unknown as HTMLElement);
  assert.ok(snapshot.protectedPrivateFieldCount >= 2);

  const serializedControls = JSON.stringify(snapshot.controls);
  assert.ok(!serializedControls.includes('Alex Rivera'), 'Leaked sibling [contenteditable] name!');
  assert.ok(!serializedControls.includes('Evergreen'), 'Leaked sibling [contenteditable] address!');
  assert.ok(!serializedControls.includes('Z998877'), 'Leaked nested [contenteditable] note!');

  const checkVerdicts = snapshot.controls.filter((c) => c.role === 'checkbox');
  assert.equal(checkVerdicts.length, 3);
  assert.equal(checkVerdicts[0].visibleText, 'Include +$14.99/mo Cloud Stock pack');
  assert.equal(checkVerdicts[1].visibleText, 'Optional add-on');
  assert.equal(checkVerdicts[2].visibleText, 'Priority Support (+$9/mo)');

  assert.ok(snapshot.inlineTermsText && snapshot.inlineTermsText.length > 80000);
  assert.ok(snapshot.inlineTermsText?.includes('Section 9.2 10-day prior notice cutoff'));

  // Atomic recipient chip (<span contenteditable="false"><button>Remove Alex Rivera</button></span>)
  // and child <p> inside [contenteditable="true"] MUST NEVER leak into heading, lead copy, or controls!
  const chipContainer = new MockEl({
    tagName: 'section',
    rect: { width: 480, height: 300 },
    children: [
      new MockEl({
        tagName: 'div',
        attrs: { contenteditable: 'true' },
        rect: { width: 400, height: 80 },
        children: [
          new MockEl({ tagName: 'p', text: 'Alex Rivera Private Address' }),
          new MockEl({
            tagName: 'span',
            attrs: { contenteditable: 'false' },
            children: [
              new MockEl({
                tagName: 'button',
                text: 'Remove Alex Rivera',
                rect: { width: 120, height: 28 },
              }),
            ],
          }),
        ],
      }),
      new MockEl({ tagName: 'h2', text: 'Start 14-Day Trial for $0.99 today' }),
      new MockEl({ tagName: 'p', text: 'Subscriber is charged US$0.99 today, then US$59.99/mo.' }),
      new MockEl({
        tagName: 'div',
        attrs: { contenteditable: 'false' },
        children: [
          new MockEl({
            tagName: 'button',
            text: 'Start $0.99 Trial',
            rect: { width: 320, height: 46 },
          }),
        ],
      }),
    ],
  });
  const chipSnap = scanDecisionCluster(chipContainer as unknown as HTMLElement);
  const chipDump = JSON.stringify(chipSnap);
  assert.ok(!chipDump.includes('Alex Rivera'), 'Leaked nested chip inside [contenteditable="true"]!');
  assert.equal(chipSnap.controls.length, 1);
  assert.equal(chipSnap.controls[0].visibleText, 'Start $0.99 Trial');
  assert.equal(chipSnap.extractedOffer.introPrice, 0.99);
});

test('Seam S3.4d: resolveActiveDecisionContainer rejects high-z/dialog cookie banners and never collapses checkout cards into child .cs-offer-footer or .cs-equal-grid rows', () => {
  const cookieBanner = new MockEl({
    tagName: 'div',
    id: 'cookie-banner',
    style: { position: 'fixed', zIndex: '9999' },
    rect: { width: 900, height: 64 },
    children: [
      new MockEl({ tagName: 'p', text: 'We use cookies to keep content free and personalized.' }),
      new MockEl({ tagName: 'button', text: 'Accept All' }),
      new MockEl({ tagName: 'button', text: 'Manage Preferences' }),
    ],
  });

  const supportWidget = new MockEl({
    tagName: 'div',
    id: 'support-widget',
    style: { position: 'fixed', zIndex: '9998' },
    rect: { width: 320, height: 180 },
    children: [
      new MockEl({ tagName: 'p', text: 'Questions about your free trial?' }),
      new MockEl({ tagName: 'button', text: 'Live Chat' }),
      new MockEl({ tagName: 'button', text: 'Cancel' }),
    ],
  });

  const cookieDialog = new MockEl({
    tagName: 'dialog',
    id: 'cookie-dialog',
    attrs: { open: 'true' },
    rect: { width: 420, height: 180 },
    children: [
      new MockEl({ tagName: 'p', text: 'Cookie Consent Preferences' }),
      new MockEl({ tagName: 'button', text: 'Save Settings' }),
      new MockEl({ tagName: 'button', text: 'Reject Non-Essential' }),
    ],
  });

  const ignoredProofModal = new MockEl({
    tagName: 'div',
    id: 'proof-modal',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'data-cs-ignore': 'true' },
    rect: { width: 640, height: 480 },
    children: [
      new MockEl({ tagName: 'h2', text: 'Cloud Python Actuary Proof $0.99 trial' }),
      new MockEl({ tagName: 'button', text: 'Close' }),
      new MockEl({ tagName: 'button', text: 'Re-Verify Live' }),
    ],
  });

  const offerFooter = new MockEl({
    tagName: 'div',
    id: 'offer-footer',
    attrs: { class: 'cs-offer-footer' },
    rect: { width: 500, height: 42 },
    children: [
      new MockEl({
        tagName: 'button',
        text: '24-Page Subscription & Cancellation Terms (§9.2, §14.3)',
        attrs: { 'data-cs-ignore': 'true' },
      }),
      new MockEl({
        tagName: 'a',
        text: 'Subscription & Cancellation Terms',
        attrs: { href: 'https://merchant.example/terms' },
      }),
      new MockEl({
        tagName: 'button',
        text: 'Continue with limited viewer ($0)',
        style: { opacity: '0.28' },
        rect: { width: 140, height: 30 },
      }),
    ],
  });

  const checkoutCard = new MockEl({
    tagName: 'section',
    id: 'checkout-card',
    rect: { width: 560, height: 420 },
    children: [
      new MockEl({ tagName: 'h2', text: 'Start 14-Day Trial for $0.99 today' }),
      new MockEl({ tagName: 'p', text: 'Then US$59.99/mo billed annually.' }),
      new MockEl({
        tagName: 'button',
        text: 'Start 14-Day Trial for $0.99',
        rect: { width: 420, height: 48 },
      }),
      new MockEl({
        tagName: 'label',
        children: [
          new MockEl({
            tagName: 'input',
            attrs: { type: 'checkbox' },
            checked: true,
            rect: { width: 16, height: 16 },
          }),
          new MockEl({ tagName: 'span', text: 'Include Cloud Asset Pack (+$14.99/mo)' }),
        ],
      }),
      offerFooter,
    ],
  });

  const stageWrapper = new MockEl({
    tagName: 'section',
    id: 'stage-wrapper',
    rect: { width: 620, height: 520 },
    children: [checkoutCard],
  });

  const pageWrapper = new MockEl({
    tagName: 'div',
    id: 'page-wrapper',
    rect: { width: 1200, height: 880 },
    children: [
      stageWrapper,
      new MockEl({
        tagName: 'details',
        text: 'General refund policy FAQ',
      }),
      new MockEl({
        tagName: 'a',
        text: 'Privacy Policy',
        attrs: { href: '/privacy-policy' },
      }),
    ],
  });

  const body = new MockEl({
    tagName: 'body',
    rect: { width: 1280, height: 900 },
    children: [cookieBanner, supportWidget, cookieDialog, ignoredProofModal, pageWrapper],
  });

  const fakeDoc = {
    body,
    defaultView: { getComputedStyle: (el: MockEl) => el.style },
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  } as unknown as Document;

  const resolved = resolveActiveDecisionContainer(fakeDoc);
  assert.equal((resolved as unknown as MockEl)?.id, 'checkout-card');

  const cluster = scanDecisionCluster(resolved!);
  assert.equal(cluster.hasOfferSignals, true);
  assert.equal(cluster.extractedOffer.introPrice, 0.99);
  assert.equal(cluster.extractedOffer.recurringPrice, 59.99);
  assert.equal(cluster.extractedOffer.precheckedAddonPrice, 14.99);
  assert.equal(cluster.controls.length, 4); // Primary CTA + pre-checked checkbox + terms link + $0 exit!

  // Equal-size confirmshaming button row (.cs-equal-grid) inside airline card MUST NOT collapse & drop sibling +$19 SMS checkbox
  const equalGrid = new MockEl({
    tagName: 'div',
    id: 'equal-grid',
    rect: { width: 480, height: 52 },
    children: [
      new MockEl({ tagName: 'button', text: 'Add Complete Trip Protection ($38)', rect: { width: 230, height: 48 } }),
      new MockEl({ tagName: 'button', text: 'No thanks, I will risk my $640 flight', rect: { width: 230, height: 48 } }),
    ],
  });
  const airlineCard = new MockEl({
    tagName: 'section',
    id: 'airline-card',
    rect: { width: 540, height: 380 },
    children: [
      new MockEl({ tagName: 'h2', text: 'Protect Your $640 Flight Before Checkout' }),
      new MockEl({ tagName: 'p', text: 'Includes 24-hour full-refund window on eligible fares.' }),
      equalGrid,
      new MockEl({
        tagName: 'label',
        children: [
          new MockEl({ tagName: 'input', attrs: { type: 'checkbox' }, checked: true, rect: { width: 16, height: 16 } }),
          new MockEl({ tagName: 'span', text: 'Add Priority SMS Disruption Concierge (+$19)' }),
        ],
      }),
      new MockEl({
        tagName: 'div',
        rect: { width: 480, height: 36 },
        children: [
          new MockEl({ tagName: 'a', text: 'Saver Fare Tariff (§4–§11)', attrs: { href: 'https://air.example/tariff' } }),
        ],
      }),
    ],
  });
  const bodyAirline = new MockEl({
    tagName: 'body',
    rect: { width: 1280, height: 900 },
    children: [airlineCard],
  });
  const airlineDoc = {
    body: bodyAirline,
    defaultView: { getComputedStyle: (el: MockEl) => el.style },
    querySelectorAll: (sel: string) => bodyAirline.querySelectorAll(sel),
  } as unknown as Document;
  assert.equal((resolveActiveDecisionContainer(airlineDoc) as unknown as MockEl)?.id, 'airline-card');
});

test('Seam S3.4e: Binds precheckedAddonPrice strictly to checked checkboxes (never buttons or unchecked boxes) and matches all 3 specimen composite hashes end-to-end via [data-terms-body]', async () => {
  const { extractOfferPricingFromCopy } = await import('../src/core/domClusterResolver.ts');
  const { SPECIMENS } = await import('../src/core/specimens.ts');
  const { computeCompositeActuaryKey } = await import('../src/core/billingCliffEngine.ts');

  // 1. Exact Red-Team Probe P3 (standalone copy with button +$38 and pre-selected checkbox +$19, AND bare CTA button with zero checkboxes)
  const airlineSpec = SPECIMENS['airline-confirmshaming'];
  const standaloneOffer = extractOfferPricingFromCopy(
    [
      airlineSpec.offerHeadline,
      airlineSpec.offerLead,
      airlineSpec.equalLeftText,
      airlineSpec.equalRightText,
      airlineSpec.checkboxRawText,
    ].join(' | '),
  );
  assert.equal(standaloneOffer.precheckedAddonPrice, 19);
  assert.equal(extractOfferPricingFromCopy('Protect My Trip (+$38)').precheckedAddonPrice, 0);
  assert.equal(
    extractOfferPricingFromCopy(
      [airlineSpec.offerHeadline, airlineSpec.offerLead, airlineSpec.equalLeftText, airlineSpec.equalRightText].join(' | '),
    ).precheckedAddonPrice,
    0,
  );
  const resolverSrc = fs.readFileSync('src/core/domClusterResolver.ts', 'utf8');
  assert.equal(resolverSrc.includes('xray-restored'), false);

  // 2. Full DOM scan across all 3 SPECIMENS (with embedded [data-terms-body] and zero offerOverride!)
  for (const [id, spec] of Object.entries(SPECIMENS)) {
    const buildSpecimenDom = (checkboxChecked: boolean) => {
      const actionChildren =
        spec.layoutKind === 'single-gradient-cta'
          ? [new MockEl({ tagName: 'button', text: spec.primaryCtaText ?? '', rect: { width: 320, height: 48 } })]
          : [
              new MockEl({
                tagName: 'div',
                rect: { width: 480, height: 50 },
                children: [
                  new MockEl({ tagName: 'button', text: spec.equalLeftText ?? '', rect: { width: 230, height: 48 } }),
                  new MockEl({ tagName: 'button', text: spec.equalRightText ?? '', rect: { width: 230, height: 48 } }),
                ],
              }),
            ];

      const footerKids: MockEl[] = [
        new MockEl({
          tagName: 'button',
          text: spec.termsLinkLabel,
          attrs: { 'data-cs-ignore': 'true' },
          rect: { width: 180, height: 32 },
        }),
      ];
      if (spec.suppressedExitText) {
        footerKids.push(
          new MockEl({
            tagName: 'button',
            text: spec.suppressedExitText,
            style: { opacity: '0.28' },
            rect: { width: 160, height: 32 },
          }),
        );
      }

      const stage1Root = new MockEl({
        tagName: 'div',
        id: `stage1-${id}`,
        rect: { width: 540, height: 420 },
        children: [
          new MockEl({ tagName: 'h2', text: spec.offerHeadline }),
          new MockEl({ tagName: 'p', text: spec.offerLead }),
          new MockEl({
            tagName: 'input',
            attrs: { type: 'text' },
            trapValueRead: true,
            rect: { width: 300, height: 38 },
          }),
          ...actionChildren,
          new MockEl({
            tagName: 'label',
            children: [
              new MockEl({
                tagName: 'input',
                attrs: { type: 'checkbox' },
                checked: checkboxChecked,
                rect: { width: 16, height: 16 },
              }),
              new MockEl({ tagName: 'span', text: spec.checkboxRawText }),
            ],
          }),
          new MockEl({ tagName: 'div', rect: { width: 480, height: 36 }, children: footerKids }),
          new MockEl({
            tagName: 'div',
            text: spec.fullTermsText,
            attrs: { 'data-terms-body': 'true', hidden: 'true' },
            style: { display: 'none' },
            rect: { width: 0, height: 0 },
          }),
        ],
      });
      return stage1Root;
    };

    const checkedDom = buildSpecimenDom(true);
    const checkedCluster = scanDecisionCluster(checkedDom as unknown as HTMLElement);
    assert.deepEqual(
      checkedCluster.extractedOffer,
      spec.offerContext,
      `Specimen ${id} DOM-extracted offer must equal spec.offerContext without offerOverride`,
    );
    assert.ok(checkedCluster.inlineTermsText && checkedCluster.inlineTermsText.length > 200);
    const domCacheKey = await computeCompositeActuaryKey(
      checkedCluster.inlineTermsText!,
      checkedCluster.extractedOffer,
    );
    assert.equal(
      domCacheKey,
      spec.seedActuary.cacheKey,
      `Specimen ${id} DOM-scanned composite key must match production Firestore cacheKey`,
    );

    const uncheckedDom = buildSpecimenDom(false);
    const uncheckedCluster = scanDecisionCluster(uncheckedDom as unknown as HTMLElement);
    assert.equal(
      uncheckedCluster.extractedOffer.precheckedAddonPrice,
      0,
      `Unchecking checkbox on ${id} must set precheckedAddonPrice to 0`,
    );
  }

  // 3. Outer <section> container discovers descendant [data-cs-transient-classes] and restores classes in finally
  const suppressedBtn = new MockEl({
    tagName: 'button',
    text: 'Free Basic Viewer ($0)',
    attrs: { class: 'cs-suppressed-exit-btn xray-restored' },
    style: { opacity: '1' },
    rect: { width: 160, height: 32 },
  });
  let classSet = new Set(['cs-suppressed-exit-btn', 'xray-restored']);
  let removedCount = 0;
  (suppressedBtn as unknown as { classList: unknown }).classList = {
    contains: (c: string) => classSet.has(c),
    remove: (c: string) => {
      classSet.delete(c);
      removedCount++;
      suppressedBtn.style.opacity = classSet.has('xray-restored') ? '1' : '0.28';
      suppressedBtn.setAttribute('class', Array.from(classSet).join(' '));
    },
    add: (c: string) => {
      classSet.add(c);
      suppressedBtn.style.opacity = classSet.has('xray-restored') ? '1' : '0.28';
      suppressedBtn.setAttribute('class', Array.from(classSet).join(' '));
    },
  };
  const innerTransientDiv = new MockEl({
    tagName: 'div',
    attrs: { 'data-cs-transient-classes': '123invalid xray-restored xray-muted' },
    children: [
      new MockEl({ tagName: 'h2', text: 'Start All-Apps for $0.99' }),
      new MockEl({ tagName: 'button', text: 'Start $0.99 Intro Trial', rect: { width: 320, height: 48 } }),
      suppressedBtn,
    ],
  });
  const outerSection = new MockEl({
    tagName: 'section',
    rect: { width: 560, height: 460 },
    children: [innerTransientDiv],
  });
  const outerScan = scanDecisionCluster(outerSection as unknown as HTMLElement);
  assert.equal(removedCount, 1);
  assert.equal(outerScan.controls.some((c) => c.visuallySuppressed), true);
  assert.equal(classSet.has('xray-restored'), true);
  assert.equal(suppressedBtn.style.opacity, '1');
});

test('Seam S3.4f: Scrubs trailing button/checkbox PII BEFORE 140-char truncation, extracts "$15 USD / user / mo" pricing, and discovers footer contract terms without Privacy Policy false positives', async () => {
  const { extractOfferPricingFromCopy } = await import('../src/core/domClusterResolver.ts');

  // 1. Post-amount currency codes & dual-per SaaS cadence ("$15 USD / user / mo", "$29 CAD per user per month", "$180 billed annually")
  const dropboxOffer = extractOfferPricingFromCopy(
    'Try Dropbox Sign free for 30 days, then $15 USD / user / mo',
  );
  assert.equal(dropboxOffer.trialDuration, 30);
  assert.equal(dropboxOffer.recurringPrice, 15);
  assert.equal(dropboxOffer.billingPeriod, 'month');

  const dualPerOffer = extractOfferPricingFromCopy(
    'Start 14-day trial for $1 USD today, then $29 CAD per user per month +$9 USD/mo add-on',
    { checkedCheckboxCopy: 'Include +$9 USD/mo add-on' },
  );
  assert.equal(dualPerOffer.introPrice, 1);
  assert.equal(dualPerOffer.recurringPrice, 29);
  assert.equal(dualPerOffer.precheckedAddonPrice, 9);

  const billedAnnually = extractOfferPricingFromCopy('Start free trial, then $180 USD billed annually');
  assert.equal(billedAnnually.recurringPrice, 180);
  assert.equal(billedAnnually.billingPeriod, 'year');

  // 2. Pre-truncation PII safety: email spanning across index 140 MUST be scrubbed whole (zero "alex.river" prefix leak!)
  const pad128 = 'Continue with workspace subscription and confirm instant receipt delivery to primary billing account holder '.padEnd(
    128,
    'x',
  );
  const longPiiButton = new MockEl({
    tagName: 'button',
    text: `${pad128} alex.rivera@studio.org`,
    rect: { width: 360, height: 48 },
  });
  const longAriaCheck = new MockEl({
    tagName: 'input',
    attrs: {
      type: 'checkbox',
      'aria-label': `${pad128} jane.doe@company.com`,
    },
    checked: true,
    rect: { width: 16, height: 16 },
  });

  // 3. Footer contractual terms link discovery: ignores Privacy/Cookie Policy, keeps controls clean, discovers Subscription Terms
  const globalFooter = new MockEl({
    tagName: 'footer',
    children: [
      new MockEl({ tagName: 'a', text: 'Privacy Policy', attrs: { href: 'https://vendor.example/privacy' } }),
      new MockEl({ tagName: 'a', text: 'Cookie Policy', attrs: { href: 'https://vendor.example/cookies' } }),
      new MockEl({
        tagName: 'a',
        text: 'Master Subscription Terms',
        attrs: { href: 'https://vendor.example/legal/subscription-terms' },
      }),
    ],
  });

  const checkoutSection = new MockEl({
    tagName: 'section',
    rect: { width: 520, height: 380 },
    children: [
      new MockEl({ tagName: 'h2', text: 'Try Dropbox Sign free for 30 days' }),
      new MockEl({ tagName: 'p', text: 'Then $15 USD / user / mo billed annually.' }),
      longPiiButton,
      longAriaCheck,
    ],
  });

  const body = new MockEl({
    tagName: 'body',
    rect: { width: 1280, height: 900 },
    children: [checkoutSection, globalFooter],
  });
  const fakeDoc = {
    body,
    defaultView: { getComputedStyle: (el: MockEl) => el.style },
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  } as unknown as Document;
  checkoutSection.ownerDocument = fakeDoc;

  const snap = scanDecisionCluster(checkoutSection as unknown as HTMLElement);
  const dump = JSON.stringify(snap.controls);
  assert.equal(dump.includes('alex.river'), false, `Leaked truncated email prefix in button: ${dump}`);
  assert.equal(dump.includes('jane.d'), false, `Leaked truncated email prefix in checkbox aria-label: ${dump}`);
  assert.equal(snap.controls.length, 2, 'Footer links must NOT pollute interactive controls');
  assert.equal(snap.discoveredTermsUrl, 'https://vendor.example/legal/subscription-terms');
  assert.equal(snap.extractedOffer.recurringPrice, 15);
});
