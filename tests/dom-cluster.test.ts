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
    if (s === '.fine-print-drawer') return (this.attrs.get('class') ?? '').includes('fine-print-drawer');
    if (s === 'a[href]') return this.tagName === 'A' && Boolean(this.attrs.get('href'));
    if (s === 'input[type="checkbox"]')
      return this.tagName === 'INPUT' && this.attrs.get('type') === 'checkbox';
    if (s.startsWith('input:not(')) {
      if (this.tagName !== 'INPUT') return false;
      const t = (this.attrs.get('type') ?? 'text').toLowerCase();
      return !['checkbox', 'radio', 'submit', 'button'].includes(t);
    }
    if (s === '[contenteditable="true"]') return this.attrs.get('contenteditable') === 'true';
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
