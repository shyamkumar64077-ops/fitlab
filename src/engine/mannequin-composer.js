/**
 * FITLAB Personalized Studio Mannequin Composer
 *
 * Composites the user's real face, left/right hands, left/right feet, and subtle
 * scanned proportions onto the selected matte pearl studio mannequin cutout.
 * Exposes exact normalized anchor rectangles for Try-On garment fitting.
 */

import { clamp } from './color-math.js';

export const MANNEQUIN_ASSETS = {
  neutral: '/public/assets/cutouts/mannequin-neutral.png',
  male: '/public/assets/cutouts/mannequin-male.png',
  female: '/public/assets/cutouts/mannequin-female.png',
};

// Measured directly from the cropped 680px transparent studio mannequin PNGs
export const MANNEQUIN_ANCHORS = {
  neutral: {
    head: { cx: 0.50, cy: 0.08, w: 0.28, h: 0.13 },
    neck: { cx: 0.50, cy: 0.145, w: 0.19, h: 0.04 },
    shouldersY: 0.18,
    leftShoulderX: 0.22,
    rightShoulderX: 0.78,
    waistY: 0.44,
    hipY: 0.51,
    ankleY: 0.92,
    leftHand: { cx: 0.10, cy: 0.53, w: 0.15, h: 0.11 },
    rightHand: { cx: 0.90, cy: 0.53, w: 0.15, h: 0.11 },
    leftFoot: { cx: 0.34, cy: 0.955, w: 0.18, h: 0.075 },
    rightFoot: { cx: 0.66, cy: 0.955, w: 0.18, h: 0.075 },
  },
  male: {
    head: { cx: 0.50, cy: 0.078, w: 0.27, h: 0.128 },
    neck: { cx: 0.50, cy: 0.142, w: 0.20, h: 0.04 },
    shouldersY: 0.18,
    leftShoulderX: 0.20,
    rightShoulderX: 0.80,
    waistY: 0.44,
    hipY: 0.50,
    ankleY: 0.92,
    leftHand: { cx: 0.095, cy: 0.53, w: 0.15, h: 0.11 },
    rightHand: { cx: 0.905, cy: 0.53, w: 0.15, h: 0.11 },
    leftFoot: { cx: 0.31, cy: 0.955, w: 0.20, h: 0.075 },
    rightFoot: { cx: 0.69, cy: 0.955, w: 0.20, h: 0.075 },
  },
  female: {
    head: { cx: 0.50, cy: 0.08, w: 0.28, h: 0.13 },
    neck: { cx: 0.50, cy: 0.145, w: 0.18, h: 0.04 },
    shouldersY: 0.18,
    leftShoulderX: 0.21,
    rightShoulderX: 0.79,
    waistY: 0.42,
    hipY: 0.50,
    ankleY: 0.92,
    leftHand: { cx: 0.10, cy: 0.53, w: 0.14, h: 0.105 },
    rightHand: { cx: 0.90, cy: 0.53, w: 0.14, h: 0.105 },
    leftFoot: { cx: 0.38, cy: 0.955, w: 0.16, h: 0.075 },
    rightFoot: { cx: 0.62, cy: 0.955, w: 0.16, h: 0.075 },
  },
};

export function getMannequinAssetUrl(style = 'neutral') {
  return MANNEQUIN_ASSETS[style] || MANNEQUIN_ASSETS.neutral;
}

export function getMannequinAnchors(style = 'neutral', bodyStats = null) {
  const base = MANNEQUIN_ANCHORS[style] || MANNEQUIN_ANCHORS.neutral;
  const shr = bodyStats?.shoulderHipRatio || 1.07;
  const widthScale = clamp(1 + (shr - 1.07) * 0.14, 0.9, 1.12);
  return {
    ...base,
    widthScale,
    topRect: {
      cx: 0.5,
      y: base.shouldersY - 0.062,
      w: clamp((base.rightShoulderX - base.leftShoulderX) * 1.72 * widthScale, 0.78, 1.12),
      h: base.hipY - base.shouldersY + 0.105,
    },
    outerRect: {
      cx: 0.5,
      y: base.shouldersY - 0.066,
      w: clamp((base.rightShoulderX - base.leftShoulderX) * 1.82 * widthScale, 0.84, 1.18),
      h: base.hipY - base.shouldersY + 0.19,
    },
    bottomRect: {
      cx: 0.5,
      y: base.waistY + 0.015,
      w: clamp(0.62 * (2 - widthScale * 0.96), 0.5, 0.72),
      h: base.ankleY - base.waistY + 0.015,
    },
    accessoryRect: {
      cx: 0.5,
      y: base.shouldersY - 0.01,
      w: 0.34,
      h: 0.14,
    },
  };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = src;
  });
}

/**
 * Composite a personalized studio mannequin PNG with real face, hands, and feet overlays.
 */
export async function composePersonalizedMannequin(persona) {
  const style = persona?.mannequinStyle || 'neutral';
  const baseUrl = getMannequinAssetUrl(style);
  const baseImg = await loadImage(baseUrl);
  const anchors = getMannequinAnchors(style, persona?.bodyStats);

  const canvasW = 360;
  const canvasH = 720;
  const c = document.createElement('canvas');
  c.width = canvasW;
  c.height = canvasH;
  const ctx = c.getContext('2d');

  // Subtle horizontal build proportion scale around center
  const wScale = anchors.widthScale;
  const drawH = canvasH - 16;
  const drawW = Math.round((baseImg.width / baseImg.height) * drawH * wScale);
  const drawX = Math.round((canvasW - drawW) / 2);
  const drawY = 8;

  ctx.drawImage(baseImg, drawX, drawY, drawW, drawH);

  // Helper converting mannequin-normalized box -> canvas pixels
  const toBox = (r) => ({
    x: drawX + (r.cx - r.w / 2) * drawW,
    y: drawY + (r.y != null ? r.y : r.cy - r.h / 2) * drawH,
    w: r.w * drawW,
    h: r.h * drawH,
  });

  // Softly blend face cutout onto featureless ovoid head
  if (persona?.faceCutoutUrl) {
    try {
      const faceImg = await loadImage(persona.faceCutoutUrl);
      const b = toBox(anchors.head);
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w * 0.56, b.h * 0.56, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(faceImg, b.x - b.w * 0.08, b.y - b.h * 0.08, b.w * 1.16, b.h * 1.16);
      ctx.restore();
    } catch { /* skip broken optional texture */ }
  }

  // Blend Left / Right hands
  for (const [url, key] of [
    [persona?.leftHandCutoutUrl, 'leftHand'],
    [persona?.rightHandCutoutUrl, 'rightHand'],
  ]) {
    if (!url) continue;
    try {
      const im = await loadImage(url);
      const b = toBox(anchors[key]);
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w * 0.55, b.h * 0.55, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(im, b.x, b.y, b.w, b.h);
      ctx.restore();
    } catch { /* skip */ }
  }

  // Blend Left / Right feet
  for (const [url, key] of [
    [persona?.leftFootCutoutUrl, 'leftFoot'],
    [persona?.rightFootCutoutUrl, 'rightFoot'],
  ]) {
    if (!url) continue;
    try {
      const im = await loadImage(url);
      const b = toBox(anchors[key]);
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w * 0.56, b.h * 0.56, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(im, b.x, b.y, b.w, b.h);
      ctx.restore();
    } catch { /* skip */ }
  }

  return {
    dataUrl: c.toDataURL('image/png'),
    anchors,
    frameBox: { x: drawX / canvasW, y: drawY / canvasH, w: drawW / canvasW, h: drawH / canvasH },
  };
}
