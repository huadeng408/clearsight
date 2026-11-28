import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEffectiveControlContrast,
  extractGradientColorStops,
  isVisuallySuppressedControl,
} from '../src/core/wcagSalienceEngine.ts';

test('Seam S2.1: Blue-purple linear-gradient CTA with white text is NEVER misclassified as 1.0:1 invisible', () => {
  const audit = computeEffectiveControlContrast([
    {
      color: 'rgb(255, 255, 255)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      backgroundImage: 'linear-gradient(135deg, #2563EB 0%, #7C3AED 100%)',
      opacity: '1',
    },
    {
      backgroundColor: 'rgb(255, 255, 255)',
      opacity: '1',
    },
  ]);

  assert.equal(audit.hasGradientBg, true);
  assert.ok(
    audit.wcagContrastMin >= 4.4,
    `Expected contrast >= 4.4 on blue-purple gradient, got ${audit.wcagContrastMin}`,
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

test('Seam S2.2: Ghosted free-exit button hidden via ancestor/self opacity 0.28 yields low effective contrast (<2.2:1)', () => {
  const audit = computeEffectiveControlContrast([
    {
      color: 'rgb(17, 17, 17)', // Looks dark if opacity is ignored!
      backgroundColor: 'transparent',
      opacity: '0.56',
    },
    {
      backgroundColor: 'rgb(255, 255, 255)',
      opacity: '0.50', // Combined effective alpha = 0.28!
    },
  ]);

  assert.equal(audit.effectiveAlpha, 0.28);
  assert.ok(
    audit.wcagContrastMin < 2.2,
    `Expected low contrast < 2.2 when opacity=0.28, got ${audit.wcagContrastMin}`,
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
