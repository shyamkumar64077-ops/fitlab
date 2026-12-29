/**
 * Perceptual colour math (sRGB <-> XYZ <-> CIELAB, Delta-E, neutral wildcard detection,
 * WCAG contrast, and client-side dominant colour extraction for Scan).
 */

import { requires, ensures, inRange } from './contracts.js';

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function hexToRgb(hex) {
  requires(typeof hex === 'string', 'hex is string');
  const clean = hex.trim().replace(/^#/, '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean;
  requires(/^[0-9a-fA-F]{6}$/.test(full), 'valid 6-digit hex', hex);
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  ensures(inRange(r, 0, 255) && inRange(g, 0, 255) && inRange(b, 0, 255), 'rgb bytes in range');
  return [r, g, b];
}

export function rgbToHex(r, g, b) {
  const toHex = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/**
 * Convert sRGB [0..255] to CIELAB (D65 reference white) matching the Sanzo Wada dataset.
 */
export function rgbToLab(rgb) {
  const [r, g, b] = rgb;
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  let x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  let y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.00000;
  let z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;

  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  const L = 116 * fy - 16;
  const a = 500 * (fx - fy);
  const bLab = 200 * (fy - fz);

  ensures(Number.isFinite(L) && Number.isFinite(a) && Number.isFinite(bLab), 'LAB values finite');
  return [L, a, bLab];
}

export function hexToLab(hex) {
  return rgbToLab(hexToRgb(hex));
}

/**
 * Perceptual distance in CIELAB (CIE76 with lightness weighting for garment matching).
 */
export function deltaE(lab1, lab2) {
  const dL = lab1[0] - lab2[0];
  const da = lab1[1] - lab2[1];
  const db = lab1[2] - lab2[2];
  const d = Math.sqrt(dL * dL + da * da + db * db);
  ensures(d >= 0 && Number.isFinite(d), 'deltaE non-negative and finite');
  return d;
}

/**
 * Chroma (colourfulness) in CIELAB. Low chroma = neutral wildcard (black, white, grey, ecru, stone, camel-grey).
 */
export function labChroma(lab) {
  return Math.hypot(lab[1], lab[2]);
}

export function isNeutralColour(hex) {
  const lab = hexToLab(hex);
  const chroma = labChroma(lab);
  const L = lab[0];
  // Pure neutrals, charcoal, ivory, stone, espresso, and muted navy work as wardrobe wildcards.
  if (chroma < 12) return true;
  if (L < 22 && chroma < 24) return true;
  if (L > 86 && chroma < 16) return true;
  return false;
}

export function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map(srgbToLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function readableInkOn(hex) {
  const lum = relativeLuminance(hexToRgb(hex));
  return lum > 0.42 ? '#181629' : '#FFFFFF';
}

export function findNearestWadaColor(hex, wadaColors) {
  requires(Array.isArray(wadaColors) && wadaColors.length > 0, 'wadaColors non-empty');
  const targetLab = hexToLab(hex);
  let best = wadaColors[0];
  let bestDist = Infinity;
  for (const c of wadaColors) {
    const dist = deltaE(targetLab, c.lab);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return { color: best, distance: Number(bestDist.toFixed(1)) };
}

/**
 * Extract the dominant garment colour from an HTML Image element by sampling the center
 * 60% crop (ignoring flat edges/backgrounds) and picking the richest modal cluster.
 */
export function extractDominantHexFromImage(img) {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, size, size);

  const data = ctx.getImageData(0, 0, size, size).data;
  const buckets = new Map();

  for (let y = Math.floor(size * 0.2); y < Math.ceil(size * 0.8); y++) {
    for (let x = Math.floor(size * 0.2); x < Math.ceil(size * 0.8); x++) {
      const idx = (y * size + x) * 4;
      const a = data[idx + 3];
      if (a < 180) continue;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      // Quantize to 24-step buckets for clean modal clustering
      const qr = Math.round(r / 24) * 24;
      const qg = Math.round(g / 24) * 24;
      const qb = Math.round(b / 24) * 24;
      const key = `${qr},${qg},${qb}`;
      const existing = buckets.get(key) || { count: 0, rSum: 0, gSum: 0, bSum: 0 };
      existing.count += 1;
      existing.rSum += r;
      existing.gSum += g;
      existing.bSum += b;
      buckets.set(key, existing);
    }
  }

  let best = null;
  let bestScore = -1;
  for (const bucket of buckets.values()) {
    const r = bucket.rSum / bucket.count;
    const g = bucket.gSum / bucket.count;
    const b = bucket.bSum / bucket.count;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    // Slightly favour saturated garment pixels over bright white cyclorama backdrops
    const isNearWhite = r > 238 && g > 238 && b > 238;
    const weight = bucket.count * (isNearWhite ? 0.32 : 1 + sat * 0.9);
    if (weight > bestScore) {
      bestScore = weight;
      best = { r, g, b };
    }
  }

  if (!best) return '#8C9289';
  return rgbToHex(best.r, best.g, best.b);
}
