import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEffectiveControlContrast,
  extractGradientColorStops,
  isVisuallySuppressedControl,
} from '../src/core/wcagSalienceEngine.ts';

test('Seam S2.1: Blue-purple linear-gradient CTA with white text exceeds 4.5:1 WCAG AA contrast', () => {
  const audit = computeEffectiveControlContrast([
    {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      backgroundImage: 'linear-gradient(135deg, #2563EB 0%, #6D28D9 100%)',
      opacity: '1',
    },
    {
      backgroundColor: 'rgb(255, 255, 255)',
      opacity: '1',
    },
  ]);

  assert.equal(audit.hasGradientBg, true);
  assert.ok(
    audit.wcagContrastMin > 4.5,
    `Expected contrast > 4.5 on blue-purple gradient, got ${audit.wcagContrastMin}`,
  );
  assert.equal(
    isVisuallySuppressedControl({
      wcagContrastMin: audit.wcagContrastMin,
      effectiveAlpha: audit.effectiveAlpha,
      areaRatioVsLargest: 1.0,
      visibleText: 'Start $0.99 Intro Trial',
    }),
    false,
  );
});

test('Seam S2.2: Ghosted free-exit button hidden via ancestor/self opacity 0.28 yields low effective contrast (<2.0:1)', () => {
  const audit = computeEffectiveControlContrast([
    {
      color: 'rgb(17, 17, 17)',
      backgroundColor: 'transparent',
      opacity: '0.56',
    },
    {
      backgroundColor: 'rgb(255, 255, 255)',
      opacity: '0.50',
    },
  ]);

  assert.equal(audit.effectiveAlpha, 0.28);
  assert.ok(
    audit.wcagContrastMin < 2.0,
    `Expected low contrast < 2.0 when opacity=0.28, got ${audit.wcagContrastMin}`,
  );
  assert.equal(
    isVisuallySuppressedControl({
      wcagContrastMin: audit.wcagContrastMin,
      effectiveAlpha: audit.effectiveAlpha,
      areaRatioVsLargest: 0.18,
      visibleText: 'Continue with free basic viewer ($0)',
    }),
    true,
  );
});

test('Seam S2.3: Gradient stop parser extracts both hex and rgb/rgba stops accurately', () => {
  const stops = extractGradientColorStops(
    'linear-gradient(90deg, #0D7A5F, rgba(20, 21, 23, 0.95))',
  );
  assert.equal(stops.length, 2);
  assert.equal(stops[0].r, 13);
  assert.equal(stops[1].r, 20);
});

test('Seam S2.4: Opaque solid child button cleanly occludes ancestor gradient banner without false low-contrast penalty', () => {
  const audit = computeEffectiveControlContrast([
    {
      color: '#121316',
      backgroundColor: '#FFFFFF',
      backgroundImage: 'none',
      opacity: '1',
    },
    {
      backgroundColor: 'transparent',
      backgroundImage: 'linear-gradient(90deg, #121316, #000000)',
      opacity: '1',
    },
  ]);

  assert.equal(audit.hasGradientBg, false);
  assert.ok(audit.wcagContrastMin > 15, `Expected >15:1 on opaque white button, got ${audit.wcagContrastMin}`);
});
