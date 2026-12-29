import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBodyStatsFromLandmarks, estimateBodyStatsManual } from '../src/engine/body-scan.js';
import { getMannequinAnchors, getMannequinAssetUrl } from '../src/engine/mannequin-composer.js';
import { sortGarmentsForTryOn, TRYON_Z_ORDER } from '../src/engine/tryon-engine.js';
import { ContractViolation } from '../src/engine/contracts.js';

function makeLandmarks(shoulderSpan = 0.24, hipSpan = 0.17) {
  const pts = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.98 }));
  pts[0] = { x: 0.5, y: 0.11, z: 0, visibility: 0.99 }; // nose
  pts[7] = { x: 0.46, y: 0.10, z: 0, visibility: 0.95 }; // L ear
  pts[8] = { x: 0.54, y: 0.10, z: 0, visibility: 0.95 }; // R ear
  pts[11] = { x: 0.5 - shoulderSpan / 2, y: 0.21, z: 0, visibility: 0.99 }; // L shoulder
  pts[12] = { x: 0.5 + shoulderSpan / 2, y: 0.21, z: 0, visibility: 0.99 }; // R shoulder
  pts[15] = { x: 0.5 - shoulderSpan / 2 - 0.04, y: 0.47, z: 0, visibility: 0.95 }; // L wrist
  pts[16] = { x: 0.5 + shoulderSpan / 2 + 0.04, y: 0.47, z: 0, visibility: 0.95 }; // R wrist
  pts[23] = { x: 0.5 - hipSpan / 2, y: 0.49, z: 0, visibility: 0.99 }; // L hip
  pts[24] = { x: 0.5 + hipSpan / 2, y: 0.49, z: 0, visibility: 0.99 }; // R hip
  pts[27] = { x: 0.44, y: 0.88, z: 0, visibility: 0.98 }; // L ankle
  pts[28] = { x: 0.56, y: 0.88, z: 0, visibility: 0.98 }; // R ankle
  pts[29] = { x: 0.44, y: 0.91, z: 0, visibility: 0.95 };
  pts[30] = { x: 0.56, y: 0.91, z: 0, visibility: 0.95 };
  return pts;
}

test('computeBodyStatsFromLandmarks calculates realistic ratios and height scaling', () => {
  const lm = makeLandmarks(0.42, 0.30);
  const s170 = computeBodyStatsFromLandmarks({ landmarks: lm, heightCm: 170, mannequinStyle: 'neutral', imgWidth: 400, imgHeight: 800 });
  const s185 = computeBodyStatsFromLandmarks({ landmarks: lm, heightCm: 185, mannequinStyle: 'neutral', imgWidth: 400, imgHeight: 800 });
  assert.equal(s170.engine, 'mediapipe-pose+ormbg');
  assert.ok(s170.shoulderHipRatio > 1.2);
  assert.ok(s185.estWeightKg > s170.estWeightKg);
  assert.ok(s185.shoulderCm > s170.shoulderCm);
  assert.ok(s170.weightMinKg < s170.estWeightKg && s170.weightMaxKg > s170.estWeightKg);
  assert.equal(s170.framingOk, true);
});

test('computeBodyStatsFromLandmarks enforces Rattle contracts on invalid inputs', () => {
  assert.throws(() => computeBodyStatsFromLandmarks({ landmarks: [], heightCm: 170 }), ContractViolation);
  assert.throws(() => computeBodyStatsFromLandmarks({ landmarks: makeLandmarks(), heightCm: 40 }), ContractViolation);
});

test('estimateBodyStatsManual produces safe bounds across all silhouettes', () => {
  for (const style of ['neutral', 'male', 'female']) {
    const st = estimateBodyStatsManual({ heightCm: 172, mannequinStyle: style, buildHint: 'balanced' });
    assert.equal(st.heightCm, 172);
    assert.ok(st.estWeightKg >= 40 && st.estWeightKg <= 130);
    assert.ok(getMannequinAssetUrl(style).endsWith('.png'));
  }
});

test('getMannequinAnchors returns normalized fitting rectangles for all 3 mannequins', () => {
  for (const style of ['neutral', 'male', 'female']) {
    const a = getMannequinAnchors(style, { shoulderHipRatio: 1.15 });
    assert.ok(a.topRect.w > 0.5 && a.topRect.w <= 1.12);
    assert.ok(a.outerRect.w >= a.topRect.w);
    assert.ok(a.bottomRect.h > 0.3 && a.bottomRect.h < 0.7);
    assert.ok(a.head.cy > 0 && a.head.cy < 0.2);
  }
});

test('sortGarmentsForTryOn enforces strict depth layering order', () => {
  const input = [
    { id: '1', category: 'accessory' },
    { id: '2', category: 'outerwear' },
    { id: '3', category: 'footwear' },
    { id: '4', category: 'top' },
    { id: '5', category: 'bottom' },
  ];
  const sorted = sortGarmentsForTryOn(input);
  assert.deepEqual(sorted.map((g) => g.category), TRYON_Z_ORDER);
});
