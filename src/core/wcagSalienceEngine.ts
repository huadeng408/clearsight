/**
 * Conservative W3C WCAG 2.1 Optical Salience & Contrast Engine (SPEC-CLEARSIGHT-V2 §2.2).
 *
 * Solves two real-world browser CSS traps uncovered in Red-Team audits:
 * 1. `linear-gradient` / `radial-gradient` buttons report `backgroundColor: rgba(0,0,0,0)` —
 *    naively walking ancestors to white modal backgrounds misclassifies bright white-text CTAs as 1.0:1!
 * 2. Predatory "Continue with free viewer" links hide via `opacity: 0.28` on self or parent while
 *    keeping `color: rgb(17, 17, 17)`, fooling naive color-only contrast checkers!
 */

export interface RgbaColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
  a: number; // 0..1
}

export interface StyleLayerInput {
  color?: string;
  backgroundColor?: string;
  backgroundImage?: string;
  opacity?: string | number;
}

const NAMED_COLORS: Record<string, RgbaColor> = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  black: { r: 0, g: 0, b: 0, a: 1 },
};

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(0, Math.min(1, v));
}

/**
 * Parses hex (#rgb, #rgba, #rrggbb, #rrggbbaa) or rgb()/rgba() CSS color strings.
 */
export function parseCssColor(raw: string | undefined | null): RgbaColor | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s in NAMED_COLORS) return { ...NAMED_COLORS[s] };

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return { r, g, b, a: clamp01(a) };
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a: clamp01(a) };
    }
    return null;
  }

  const m = s.match(/^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.%]+))?\s*\)$/);
  if (m) {
    const r = Math.max(0, Math.min(255, Number(m[1])));
    const g = Math.max(0, Math.min(255, Number(m[2])));
    const b = Math.max(0, Math.min(255, Number(m[3])));
    let a = 1;
    if (m[4] !== undefined) {
      a = m[4].endsWith('%') ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    }
    return { r, g, b, a: clamp01(a) };
  }
  return null;
}

/**
 * Extracts all color stops from a CSS `linear-gradient(...)` or `radial-gradient(...)` value.
 */
export function extractGradientColorStops(backgroundImage: string | undefined | null): RgbaColor[] {
  if (!backgroundImage || backgroundImage === 'none' || !/gradient\(/i.test(backgroundImage)) {
    return [];
  }
  const matches = backgroundImage.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)/g) ?? [];
  const stops: RgbaColor[] = [];
  for (const token of matches) {
    const c = parseCssColor(token);
    if (c && c.a > 0.05) {
      stops.push(c);
    }
  }
  return stops;
}

/**
 * Alpha-composites foreground `fg` over opaque/semi-opaque `bg` (Porter-Duff source-over).
 */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const alpha = clamp01(fg.a);
  const inv = 1 - alpha;
  return {
    r: fg.r * alpha + bg.r * inv,
    g: fg.g * alpha + bg.g * inv,
    b: fg.b * alpha + bg.b * inv,
    a: alpha + bg.a * inv,
  };
}

/**
 * W3C WCAG 2.1 sRGB relative luminance in [0, 1].
 */
export function relativeLuminance(c: RgbaColor): number {
  const lin = (channel255: number): number => {
    const s = Math.max(0, Math.min(255, channel255)) / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/**
 * W3C WCAG 2.1 contrast ratio in [1, 21].
 */
export function wcagContrastRatio(fgOpaque: RgbaColor, bgOpaque: RgbaColor): number {
  const l1 = relativeLuminance(fgOpaque);
  const l2 = relativeLuminance(bgOpaque);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export interface OpticalContrastAudit {
  effectiveAlpha: number;
  wcagContrastMin: number;
  hasGradientBg: boolean;
}

/**
 * Computes conservative WCAG 2.1 contrast across an element and its ancestor chain
 * ordered from `[elementSelf, parent, grandparent, ..., root]`.
 */
export function computeEffectiveControlContrast(
  chainSelfToRoot: StyleLayerInput[],
  rootCanvasFallback: RgbaColor = { r: 255, g: 255, b: 255, a: 1 },
): OpticalContrastAudit {
  if (chainSelfToRoot.length === 0) {
    return { effectiveAlpha: 1, wcagContrastMin: 21, hasGradientBg: false };
  }

  const fgRaw = parseCssColor(chainSelfToRoot[0].color) ?? { r: 18, g: 19, b: 22, a: 1 };

  // Multiply ancestor opacities: \alpha_eff = \alpha_f * \prod_k \omega_k
  let opacityProduct = 1;
  for (const layer of chainSelfToRoot) {
    if (layer.opacity !== undefined && layer.opacity !== '') {
      const op = Number(layer.opacity);
      if (Number.isFinite(op)) {
        opacityProduct *= clamp01(op);
      }
    }
  }
  const effectiveAlpha = Number(clamp01(fgRaw.a * opacityProduct).toFixed(4));

  // Resolve backdrop solid stack from root -> parent -> self
  let compositedSolidBg: RgbaColor = { ...rootCanvasFallback, a: 1 };
  let gradientCandidates: RgbaColor[] = [];

  for (let i = chainSelfToRoot.length - 1; i >= 0; i--) {
    const layer = chainSelfToRoot[i];
    const bgCol = parseCssColor(layer.backgroundColor);
    if (bgCol && bgCol.a > 0) {
      compositedSolidBg = compositeOver(bgCol, compositedSolidBg);
    }
    const stops = extractGradientColorStops(layer.backgroundImage);
    if (stops.length > 0) {
      gradientCandidates = stops.map((st) => compositeOver(st, compositedSolidBg));
    }
  }

  const hasGradientBg = gradientCandidates.length > 0;
  const candidateBackdrops = hasGradientBg ? gradientCandidates : [compositedSolidBg];

  const effectiveFg: RgbaColor = {
    r: fgRaw.r,
    g: fgRaw.g,
    b: fgRaw.b,
    a: effectiveAlpha,
  };

  let minContrast = 21;
  for (const backdrop of candidateBackdrops) {
    const blendedFg = compositeOver(effectiveFg, backdrop);
    const ratio = wcagContrastRatio(blendedFg, backdrop);
    if (ratio < minContrast) {
      minContrast = ratio;
    }
  }

  return {
    effectiveAlpha,
    wcagContrastMin: minContrast,
    hasGradientBg,
  };
}

/**
 * Determines whether a secondary exit control is optically suppressed via low contrast,
 * low effective alpha, or extreme area disparity against the primary CTA.
 */
export function isVisuallySuppressedControl(params: {
  wcagContrastMin: number;
  effectiveAlpha: number;
  areaRatioVsLargest: number;
  visibleText: string;
}): boolean {
  const { wcagContrastMin, effectiveAlpha, areaRatioVsLargest, visibleText } = params;
  const isExitCopy =
    /\b(no\b|skip|decline|basic|free|without|cancel|later|continue without|limited|standard)\b/i.test(
      visibleText,
    );
  if (!isExitCopy) return false;
  return (wcagContrastMin < 3.2 || effectiveAlpha < 0.48) && areaRatioVsLargest < 0.45;
}
