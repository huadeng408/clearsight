/**
 * Conservative W3C WCAG 2.1 Optical Salience & Contrast Engine (SPEC-CLEARSIGHT-V2 §2.2).
 *
 * Implements W3C CSS Backgrounds & Borders painting order (root -> leaf, backgroundColor under
 * backgroundImage per element) so:
 * 1. `linear-gradient` / `radial-gradient` CTAs evaluate against all gradient color stops;
 * 2. Opaque solid child buttons inside a gradient parent banner cleanly occlude the parent gradient;
 * 3. `opacity: 0.28` ghosted free-exit controls yield accurate composited contrast (< 2.0:1).
 */

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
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

  const m = s.match(
    /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)(?:\s*[,/]\s*([\d.%]+))?\s*\)$/,
  );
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

export function relativeLuminance(c: RgbaColor): number {
  const lin = (channel255: number): number => {
    const s = Math.max(0, Math.min(255, channel255)) / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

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
 * Computes conservative WCAG 2.1 contrast across `[elementSelf, parent, ..., root]`.
 */
export function computeEffectiveControlContrast(
  chainSelfToRoot: StyleLayerInput[],
  rootCanvasFallback: RgbaColor = { r: 255, g: 255, b: 255, a: 1 },
): OpticalContrastAudit {
  if (chainSelfToRoot.length === 0) {
    return { effectiveAlpha: 1, wcagContrastMin: 21, hasGradientBg: false };
  }

  const fgRaw = parseCssColor(chainSelfToRoot[0].color) ?? { r: 18, g: 19, b: 22, a: 1 };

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

  // Paint backdrop from root (last) down to self (0): backgroundColor first, then backgroundImage
  let backdropSamples: RgbaColor[] = [{ ...rootCanvasFallback, a: 1 }];
  let hasGradientBg = false;

  for (let i = chainSelfToRoot.length - 1; i >= 0; i--) {
    const layer = chainSelfToRoot[i];
    const bgCol = parseCssColor(layer.backgroundColor);
    if (bgCol && bgCol.a > 0) {
      backdropSamples = backdropSamples.map((b) => compositeOver(bgCol, b));
      if (bgCol.a >= 0.99) {
        // Opaque solid fill completely occludes any ancestor gradient behind this layer
        backdropSamples = [backdropSamples[0]];
        hasGradientBg = false;
      }
    }
    const stops = extractGradientColorStops(layer.backgroundImage);
    if (stops.length > 0) {
      backdropSamples = stops.flatMap((st) =>
        backdropSamples.slice(0, 4).map((b) => compositeOver(st, b)),
      );
      hasGradientBg = true;
    }
  }

  const effectiveFg: RgbaColor = {
    r: fgRaw.r,
    g: fgRaw.g,
    b: fgRaw.b,
    a: effectiveAlpha,
  };

  let minContrast = 21;
  for (const backdrop of backdropSamples) {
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

export function hasEqualSizeConfirmshamingGeometry(
  controls: Array<{ role: string; areaRatioVsLargest: number; wcagContrastMin: number }>,
): boolean {
  const buttons = controls.filter((c) => c.role !== 'checkbox');
  return (
    buttons.length >= 2 &&
    Math.abs(buttons[0].areaRatioVsLargest - buttons[1].areaRatioVsLargest) < 0.08 &&
    buttons.every((b) => b.wcagContrastMin >= 4.5)
  );
}
