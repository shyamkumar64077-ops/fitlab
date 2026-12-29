/**
 * FITLAB Smart Garment Analyzer (100% Free, Client-Side, Private)
 *
 * Analyzes a transparent garment cutout canvas to automatically infer:
 *   - Dominant Sanzo Wada colour & neutral/accent classification
 *   - Friendly human-readable garment name (zero raw ΔE jargon)
 *   - Pattern hint (Solid / Textured / Patterned)
 *   - Warmth rating (1–5), seasons & occasions
 *   - Best-matching closet shelf from silhouette ratio & leg-gap detection
 *     (respects user's chosen shelf when launched from a specific '+' box)
 */

import { findNearestWadaColor, isNeutralColour, rgbToHex, clamp, hexToLab, deltaE } from './color-math.js';

const SHELF_LABEL_WORDS = {
  jackets: 'Jacket',
  tops: 'Shirt',
  bottoms: 'Pants',
  shoes: 'Shoes',
  bags: 'Bag',
  neckwear: 'Scarf',
  belts: 'Belt',
  eyewear: 'Sunglasses',
};

/**
 * Product-photo zero-shot prompts mapped cleanly to FITLAB Home shelves.
 * Used by the off-thread on-device vision classifier in bg-worker.js.
 */
export const GARMENT_CLASS_PROMPTS = [
  { label: 'cargo pants', shelf: 'bottoms', word: 'Cargo Pants' },
  { label: 'denim jeans', shelf: 'bottoms', word: 'Jeans' },
  { label: 'pants or trousers', shelf: 'bottoms', word: 'Pants' },
  { label: 'shorts', shelf: 'bottoms', word: 'Shorts' },
  { label: 'skirt', shelf: 'bottoms', word: 'Skirt' },
  { label: 'short-sleeve button-up shirt', shelf: 'tops', word: 'Shirt' },
  { label: 't-shirt', shelf: 'tops', word: 'T-Shirt' },
  { label: 'long-sleeve shirt', shelf: 'tops', word: 'Shirt' },
  { label: 'sweater or hoodie', shelf: 'tops', word: 'Sweater' },
  { label: 'jacket or coat', shelf: 'jackets', word: 'Jacket' },
  { label: 'sneakers or shoes', shelf: 'shoes', word: 'Shoes' },
  { label: 'bag or backpack', shelf: 'bags', word: 'Bag' },
  { label: 'neck scarf', shelf: 'neckwear', word: 'Scarf' },
  { label: 'leather belt', shelf: 'belts', word: 'Belt' },
  { label: 'sunglasses', shelf: 'eyewear', word: 'Sunglasses' },
];

export const MATERIAL_PROMPTS = [
  { label: 'cotton fabric', value: 'Cotton' },
  { label: 'denim fabric', value: 'Denim' },
  { label: 'wool knit or fleece', value: 'Wool Knit' },
  { label: 'linen fabric', value: 'Linen' },
  { label: 'leather', value: 'Leather' },
  { label: 'polyester twill', value: 'Twill' },
];

export const PATTERN_PROMPTS = [
  { label: 'solid plain single color', value: 'Solid' },
  { label: 'floral or leaf print', value: 'Floral' },
  { label: 'striped pattern', value: 'Striped' },
  { label: 'plaid or checkered', value: 'Plaid' },
  { label: 'colorful wavy graphic print', value: 'Patterned' },
];

export const FIT_PROMPTS = [
  { label: 'slim fitted', value: 'Slim' },
  { label: 'regular classic fit', value: 'Regular' },
  { label: 'relaxed baggy fit', value: 'Relaxed' },
  { label: 'oversized boxy fit', value: 'Oversized' },
];

const LABEL_TO_META = new Map(GARMENT_CLASS_PROMPTS.map((entry) => [entry.label, entry]));

const ALL_SHELF_WORDS = [
  'Jacket', 'Coat', 'Overshirt', 'Blazer',
  'Shirt', 'T-Shirt', 'Sweater', 'Top', 'Hoodie',
  'Trousers', 'Pants', 'Jeans', 'Shorts', 'Skirt',
  'Shoes', 'Sneakers', 'Boots',
  'Bag', 'Scarf', 'Belt', 'Sunglasses',
];

const WORD_SHELF_MAP = {
  jacket: 'jackets', coat: 'jackets', overshirt: 'jackets', blazer: 'jackets',
  shirt: 'tops', 't-shirt': 'tops', sweater: 'tops', top: 'tops', hoodie: 'tops',
  trousers: 'bottoms', pants: 'bottoms', jeans: 'bottoms', shorts: 'bottoms', skirt: 'bottoms',
  shoes: 'shoes', sneakers: 'shoes', boots: 'shoes',
  bag: 'bags', scarf: 'neckwear', belt: 'belts', sunglasses: 'eyewear',
};

/**
 * Aggregate zero-shot image classification outputs by Home shelf,
 * fused with geometric silhouette priors so tiny-CLIP false positives
 * (e.g. a patterned shirt scored as scarf, or dark cargo pants as jacket) are prevented.
 * Returns null if confidence is too low so silhouette fallback takes over.
 */
export function mapZeroShotScoresToShelf(scores = [], minConfidence = 0.24, silhouette = null) {
  if (!Array.isArray(scores) || scores.length === 0) return null;
  const shelfTotals = new Map();
  const shelfBestWord = new Map();

  for (const row of scores) {
    if (!row || typeof row.score !== 'number') continue;
    const meta = LABEL_TO_META.get(row.label);
    if (!meta) continue;
    const prevTotal = shelfTotals.get(meta.shelf) || 0;
    shelfTotals.set(meta.shelf, prevTotal + row.score);
    const prevBest = shelfBestWord.get(meta.shelf);
    if (!prevBest || row.score > prevBest.score) {
      shelfBestWord.set(meta.shelf, { word: meta.word, score: row.score });
    }
  }

  // Fuse with silhouette geometry when available
  if (silhouette && typeof silhouette.aspectRatio === 'number') {
    const ar = silhouette.aspectRatio;
    const lg = silhouette.lowerCenterGap ?? 0;
    const ag = silhouette.ankleGap ?? 0;
    const tbf = silhouette.topBandFill ?? null;
    const topW = silhouette.topBandWidth ?? null;
    const upW = silhouette.upperBandWidth ?? null;
    const midW = silhouette.midBandWidth ?? null;
    const lowW = silhouette.lowerBandWidth ?? null;
    const flare = (topW !== null && upW !== null) ? upW / Math.max(0.1, topW) : null;
    const hemToMid = (midW !== null && lowW !== null) ? lowW / Math.max(0.1, midW) : null;

    const looksLikeTrousers =
      (ar < 1.15 && (lg >= 0.22 || ag >= 0.18)) ||
      (ar <= 0.72 && tbf !== null && topW !== null && flare !== null && hemToMid !== null &&
        tbf >= 0.58 && topW >= 0.6 && flare <= 1.38 && hemToMid >= 0.72);

    const looksLikeTorsoTop =
      ar >= 0.62 && ar <= 1.08 && lg < 0.15 &&
      (flare !== null && flare >= 1.48 && (tbf === null || tbf <= 0.58));

    const scaleShelf = (shelf, factor) => {
      if (shelfTotals.has(shelf)) shelfTotals.set(shelf, shelfTotals.get(shelf) * factor);
    };

    if (looksLikeTrousers) {
      scaleShelf('bottoms', 1.65);
      scaleShelf('jackets', 0.45);
      scaleShelf('neckwear', 0.2);
      scaleShelf('belts', 0.2);
      scaleShelf('eyewear', 0.15);
    } else if (looksLikeTorsoTop) {
      scaleShelf('tops', 1.35);
      scaleShelf('jackets', 1.15);
      scaleShelf('neckwear', 0.15);
      scaleShelf('belts', 0.15);
      scaleShelf('eyewear', 0.1);
      scaleShelf('shoes', 0.2);
      scaleShelf('bottoms', 0.45);
    } else if (ar >= 0.7 && ar <= 1.25) {
      // Guard against square/flat-lay patterned garments misfiring as scarves/belts/eyewear
      scaleShelf('neckwear', 0.35);
      scaleShelf('belts', 0.25);
      scaleShelf('eyewear', 0.25);
    }
  }

  let bestShelf = null;
  let bestScore = -1;
  for (const [shelf, total] of shelfTotals.entries()) {
    if (total > bestScore) {
      bestScore = total;
      bestShelf = shelf;
    }
  }

  if (!bestShelf || bestScore < minConfidence) return null;
  return {
    shelf: bestShelf,
    word: shelfBestWord.get(bestShelf)?.word || SHELF_LABEL_WORDS[bestShelf],
    confidence: Number(bestScore.toFixed(3)),
  };
}

/**
 * Pick the highest-scoring attribute label (material, pattern, or fit).
 */
export function mapAttributeScores(scores = [], promptList = [], fallback = '', minScore = 0.18) {
  if (!Array.isArray(scores) || !scores.length || !Array.isArray(promptList) || !promptList.length) {
    return fallback;
  }
  const map = new Map(promptList.map((p) => [p.label, p.value]));
  let bestVal = fallback;
  let bestScore = minScore;
  for (const row of scores) {
    if (!row || typeof row.score !== 'number') continue;
    const val = map.get(row.label);
    if (val && row.score > bestScore) {
      bestScore = row.score;
      bestVal = val;
    }
  }
  return bestVal;
}

/**
 * Build a concise natural-language garment description matching the item detail card.
 */
export function buildGarmentDescription({ wadaName = 'classic', material = 'Cotton', fit = 'Regular', pattern = 'Solid', labelWord = 'piece' } = {}) {
  const parts = [
    String(wadaName || '').toLowerCase().trim(),
    String(material || '').toLowerCase().trim(),
    String(fit || '').toLowerCase().trim(),
    pattern && pattern !== 'Solid' ? String(pattern).toLowerCase().trim() : '',
    String(labelWord || 'piece').toLowerCase().trim(),
  ].filter(Boolean);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Find up to 4 Sanzo Wada palettes whose swatches harmonize best with the garment color.
 */
export function findMatchingWadaPalettes(hex = '#7c858b', palettes = [], limit = 4) {
  if (!Array.isArray(palettes) || !palettes.length) return [];
  const target = hexToLab(hex);
  const scored = palettes.map((pal) => {
    const swatches = pal.swatches || [];
    let bestD = 999;
    for (const s of swatches) {
      if (!s?.hex) continue;
      const d = deltaE(target, hexToLab(s.hex));
      if (d < bestD) bestD = d;
    }
    return { pal, dist: bestD };
  });
  scored.sort((a, b) => a.dist - b.dist);
  return scored.slice(0, limit).map((row) => row.pal);
}

/**
 * Compute a realistic 0–10 Closet Versatility Score for a garment against the user's wardrobe.
 */
export function computeVersatilityScore(item, wardrobe = []) {
  if (!item) return 5.0;
  const others = (Array.isArray(wardrobe) ? wardrobe : []).filter((w) => w && w.id !== item.id && w.category !== item.category);
  let score = 4.2;
  if (isNeutralColour(item.hex)) score += 2.2;
  else score += 0.9;
  const seasonCount = Array.isArray(item.seasons) ? item.seasons.length : 2;
  score += Math.min(1.4, seasonCount * 0.35);
  const pattern = String(item.pattern || 'Solid').toLowerCase();
  if (pattern === 'solid') score += 1.0;
  else if (pattern === 'textured') score += 0.5;
  else score += 0.15;

  if (others.length > 0 && item.hex) {
    const itemLab = hexToLab(item.hex);
    let pairs = 0;
    for (const o of others) {
      if (!o.hex) continue;
      if (isNeutralColour(o.hex) || deltaE(itemLab, hexToLab(o.hex)) <= 36) {
        pairs += 1;
      }
    }
    const pairRatio = pairs / others.length;
    score += pairRatio * 1.4;
  } else {
    score += 0.6;
  }
  return Number(clamp(score, 2.0, 9.8).toFixed(1));
}

/**
 * Keep auto-generated garment names aligned with their assigned shelf
 * (e.g. "Black Jacket" moved to "bottoms" becomes "Black Pants"),
 * while leaving custom user-typed names untouched.
 */
export function syncGarmentNameWithShelf(name, newShelf) {
  const safeShelf = SHELF_LABEL_WORDS[newShelf] ? newShelf : null;
  if (!safeShelf || !name || typeof name !== 'string') return name;
  const trimmed = name.trim();
  if (!trimmed) return name;
  const words = trimmed.split(/\s+/);
  const lastWord = words[words.length - 1];
  const lastKey = lastWord.toLowerCase();
  if (!WORD_SHELF_MAP[lastKey]) return trimmed;
  if (WORD_SHELF_MAP[lastKey] === safeShelf) return trimmed;
  const replacement = SHELF_LABEL_WORDS[safeShelf];
  if (!ALL_SHELF_WORDS.some((w) => w.toLowerCase() === lastKey)) return trimmed;
  // Replace multi-word "Cargo Pants" cleanly if moving away from bottoms
  if (words.length >= 2 && words[words.length - 2].toLowerCase() === 'cargo' && lastKey === 'pants') {
    words.splice(words.length - 2, 2, replacement);
    return words.join(' ');
  }
  words[words.length - 1] = replacement;
  return words.join(' ');
}

const SHELF_CATEGORY = {
  jackets: 'outerwear',
  tops: 'top',
  bottoms: 'bottom',
  shoes: 'footwear',
  bags: 'accessory',
  neckwear: 'accessory',
  belts: 'accessory',
  eyewear: 'accessory',
};

const SHELF_DEFAULT_SHAPE = {
  jackets: 'overshirt',
  tops: 'shirt',
  bottoms: 'trousers',
  shoes: 'sneakers',
  bags: 'bag',
  neckwear: 'scarf',
  belts: 'belt',
  eyewear: 'sunglasses',
};

/**
 * Pure heuristic shelf classifier from normalized silhouette metrics.
 * Testable directly in Node without DOM APIs.
 */
export function classifyShelfFromSilhouette({
  aspectRatio = 0.85,
  lowerCenterGap = 0,
  ankleGap = null,
  upperFill = 0.65,
  topBandFill = null,
  topBandWidth = null,
  upperBandWidth = null,
  midBandWidth = null,
  lowerBandWidth = null,
  preferredShelf = null,
} = {}) {
  if (preferredShelf && SHELF_CATEGORY[preferredShelf]) {
    return preferredShelf;
  }
  if (aspectRatio >= 2.2) return 'belts';
  if (aspectRatio >= 1.65) return 'eyewear';
  if (aspectRatio >= 1.25) return 'shoes';

  // Primary leg-separation check (handles wide-leg, straight, and shin/ankle-split trousers)
  const effectiveGap = Math.max(lowerCenterGap, ankleGap ?? 0);
  if (aspectRatio < 1.15 && (lowerCenterGap >= 0.22 || (ankleGap !== null && ankleGap >= 0.18))) {
    return 'bottoms';
  }

  // Secondary flat-waistband / straight-column trouser check for dark or narrow pants
  // whose inner legs touch closely after background removal (prevents falling into jackets)
  if (
    aspectRatio <= 0.72 &&
    topBandFill !== null &&
    topBandWidth !== null &&
    upperBandWidth !== null &&
    midBandWidth !== null &&
    lowerBandWidth !== null
  ) {
    const sleeveFlare = upperBandWidth / Math.max(0.1, topBandWidth);
    const hemToMid = lowerBandWidth / Math.max(0.1, midBandWidth);
    const isFlatWaistTrouser =
      topBandFill >= 0.58 &&
      topBandWidth >= 0.6 &&
      sleeveFlare <= 1.38 &&
      hemToMid >= 0.72;
    if (isFlatWaistTrouser) return 'bottoms';
    if (effectiveGap >= 0.1 && topBandWidth >= 0.6 && sleeveFlare <= 1.35) return 'bottoms';
  }

  if (aspectRatio >= 0.92 && upperFill >= 0.62) return 'bags';
  if (aspectRatio <= 0.65) return 'jackets';
  return 'tops';
}

/**
 * Pure metadata generator combining colour, pattern, and shelf into clean item properties.
 */
export function buildGarmentMetadata({
  hex = '#7c858b',
  shelf = 'tops',
  pattern = 'Solid',
  wadaColors = [],
  labelWord = null,
} = {}) {
  const safeShelf = SHELF_CATEGORY[shelf] ? shelf : 'tops';
  const match = wadaColors.length ? findNearestWadaColor(hex, wadaColors) : { color: { name: 'Neutral', hex } };
  const colorName = match.color?.name || 'Classic';
  const baseWord = (typeof labelWord === 'string' && labelWord.trim()) || SHELF_LABEL_WORDS[safeShelf] || 'Piece';
  const neutral = isNeutralColour(hex);

  // Friendly name without technical codes
  const name = pattern === 'Patterned' ? `Patterned ${colorName} ${baseWord}` : `${colorName} ${baseWord}`;

  // Estimate warmth from luminance & shelf
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 128;
  const g = parseInt(clean.slice(2, 4), 16) || 128;
  const b = parseInt(clean.slice(4, 6), 16) || 128;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  let warmth = 3;
  if (safeShelf === 'jackets') warmth = lum < 0.48 ? 5 : 4;
  else if (safeShelf === 'tops') warmth = lum < 0.35 ? 3 : 2;
  else if (safeShelf === 'bottoms') warmth = lum < 0.4 ? 3 : 2;
  else if (safeShelf === 'neckwear') warmth = 4;
  else if (safeShelf === 'eyewear' || safeShelf === 'belts' || safeShelf === 'bags') warmth = 1;
  else warmth = 2;

  const seasons = warmth >= 4
    ? ['autumn', 'winter', 'spring']
    : warmth <= 2
      ? ['spring', 'summer', 'autumn']
      : ['spring', 'summer', 'autumn', 'winter'];

  const occasions = safeShelf === 'jackets'
    ? ['casual', 'office', 'travel', 'weekend']
    : safeShelf === 'bottoms'
      ? ['casual', 'office', 'date', 'weekend', 'travel']
      : safeShelf === 'tops'
        ? ['casual', 'office', 'date', 'weekend']
        : ['casual', 'weekend', 'travel'];

  return {
    name,
    category: SHELF_CATEGORY[safeShelf],
    shelf: safeShelf,
    shape: SHELF_DEFAULT_SHAPE[safeShelf],
    hex: hex.toLowerCase(),
    wadaName: colorName,
    pattern,
    isNeutral: neutral,
    warmth,
    seasons,
    occasions,
  };
}

/**
 * Inspect an RGBA cutout canvas in the browser to measure silhouette ratio,
 * leg-gap ratio (trousers vs shirts), dominant foreground colour, and pattern variance.
 */
export function analyzeCutoutCanvas(canvas, {
  preferredShelf = null,
  aiPrediction = null,
  aiTypeScores = null,
  dominantHex = null,
  wadaColors = [],
} = {}) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, w, h).data;

  let minX = w, minY = h, maxX = 0, maxY = 0;
  let lumSum = 0, lumSqSum = 0, opaqueCount = 0;
  const buckets = new Map();

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const a = data[p + 3];
      if (a < 32) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (a > 205 && (x + y) % 4 === 0) {
        const r = data[p], g = data[p + 1], b = data[p + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        lumSum += lum;
        lumSqSum += lum * lum;
        opaqueCount += 1;

        const key = `${Math.round(r / 18) * 18},${Math.round(g / 18) * 18},${Math.round(b / 18) * 18}`;
        const bk = buckets.get(key) || { count: 0, rs: 0, gs: 0, bs: 0 };
        bk.count += 1; bk.rs += r; bk.gs += g; bk.bs += b;
        buckets.set(key, bk);
      }
    }
  }

  let bestHex = dominantHex || '#7c858b';
  if (!dominantHex && buckets.size) {
    let bestWeight = -1;
    for (const bk of buckets.values()) {
      const r = bk.rs / bk.count, g = bk.gs / bk.count, b = bk.bs / bk.count;
      const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
      const weight = bk.count * (1 + sat * 0.4);
      if (weight > bestWeight) {
        bestWeight = weight;
        bestHex = rgbToHex(r, g, b);
      }
    }
  }

  const bw = Math.max(1, maxX - minX + 1);
  const bh = Math.max(1, maxY - minY + 1);
  const aspectRatio = bw / bh;

  // Measure lower-center transparent gap (detects trousers/jeans leg separation)
  let lowerGapSamples = 0, lowerGapEmpty = 0;
  const cxStart = Math.floor(minX + bw * 0.42);
  const cxEnd = Math.ceil(minX + bw * 0.58);
  const yLowStart = Math.floor(minY + bh * 0.58);
  const yLowEnd = Math.ceil(minY + bh * 0.94);
  for (let y = yLowStart; y < yLowEnd; y += 3) {
    for (let x = cxStart; x < cxEnd; x += 2) {
      if (x >= 0 && x < w && y >= 0 && y < h) {
        lowerGapSamples += 1;
        if (data[(y * w + x) * 4 + 3] < 40) lowerGapEmpty += 1;
      }
    }
  }
  const lowerCenterGap = lowerGapSamples ? lowerGapEmpty / lowerGapSamples : 0;

  // Measure ankle/hem center transparent gap (catches narrow/flared trousers that split near shins)
  let ankleSamples = 0, ankleEmpty = 0;
  const axStart = Math.floor(minX + bw * 0.43);
  const axEnd = Math.ceil(minX + bw * 0.57);
  const yAnkleStart = Math.floor(minY + bh * 0.76);
  const yAnkleEnd = Math.ceil(minY + bh * 0.98);
  for (let y = yAnkleStart; y < yAnkleEnd; y += 2) {
    for (let x = axStart; x < axEnd; x += 2) {
      if (x >= 0 && x < w && y >= 0 && y < h) {
        ankleSamples += 1;
        if (data[(y * w + x) * 4 + 3] < 40) ankleEmpty += 1;
      }
    }
  }
  const ankleGap = ankleSamples ? ankleEmpty / ankleSamples : 0;

  // Measure upper-region fill density
  let upSamples = 0, upFilled = 0;
  const yUpEnd = Math.floor(minY + bh * 0.35);
  for (let y = minY; y < yUpEnd; y += 3) {
    for (let x = minX; x <= maxX; x += 3) {
      if (x >= 0 && x < w && y >= 0 && y < h) {
        upSamples += 1;
        if (data[(y * w + x) * 4 + 3] > 160) upFilled += 1;
      }
    }
  }
  const upperFill = upSamples ? upFilled / upSamples : 0.6;

  // Measure flat top-band fill (waistband on trousers fills ~0.62–0.85; collars/shoulders ~0.18–0.55)
  let topBandSamples = 0, topBandFilled = 0;
  const txStart = Math.floor(minX + bw * 0.05);
  const txEnd = Math.ceil(minX + bw * 0.95);
  const tyStart = Math.floor(minY + bh * 0.02);
  const tyEnd = Math.ceil(minY + bh * 0.12);
  for (let y = tyStart; y < tyEnd; y += 2) {
    for (let x = txStart; x < txEnd; x += 2) {
      if (x >= 0 && x < w && y >= 0 && y < h) {
        topBandSamples += 1;
        if (data[(y * w + x) * 4 + 3] > 160) topBandFilled += 1;
      }
    }
  }
  const topBandFill = topBandSamples ? topBandFilled / topBandSamples : 0.5;

  // Median normalized row span inside a vertical band (detects sleeve flare vs straight pant legs)
  const measureBandWidth = (y0Frac, y1Frac) => {
    const widths = [];
    const y0 = Math.max(0, Math.floor(minY + bh * y0Frac));
    const y1 = Math.min(h - 1, Math.ceil(minY + bh * y1Frac));
    const stepY = Math.max(1, Math.floor((y1 - y0) / 14));
    for (let y = y0; y <= y1; y += stepY) {
      let left = -1, right = -1;
      for (let x = minX; x <= maxX; x++) {
        if (data[(y * w + x) * 4 + 3] >= 40) {
          if (left === -1) left = x;
          right = x;
        }
      }
      if (left !== -1) widths.push((right - left + 1) / bw);
    }
    if (!widths.length) return 0;
    widths.sort((a, b) => a - b);
    return widths[Math.floor(widths.length / 2)];
  };

  const topBandWidth = measureBandWidth(0.02, 0.14);
  const upperBandWidth = measureBandWidth(0.2, 0.38);
  const midBandWidth = measureBandWidth(0.42, 0.6);
  const lowerBandWidth = measureBandWidth(0.75, 0.92);

  // Pattern estimation from foreground luminance std-dev
  const meanLum = opaqueCount ? lumSum / opaqueCount : 128;
  const variance = opaqueCount ? Math.max(0, lumSqSum / opaqueCount - meanLum * meanLum) : 0;
  const stdDev = Math.sqrt(variance);
  const pattern = stdDev > 48 ? 'Patterned' : stdDev > 28 ? 'Textured' : 'Solid';

  const silhouette = {
    aspectRatio,
    lowerCenterGap,
    ankleGap,
    upperFill,
    topBandFill,
    topBandWidth,
    upperBandWidth,
    midBandWidth,
    lowerBandWidth,
  };
  const fusedPrediction = Array.isArray(aiTypeScores)
    ? mapZeroShotScoresToShelf(aiTypeScores, 0.24, silhouette)
    : aiPrediction;
  const hasValidAi = fusedPrediction && SHELF_CATEGORY[fusedPrediction.shelf];
  const shelf = preferredShelf && SHELF_CATEGORY[preferredShelf]
    ? preferredShelf
    : hasValidAi
      ? fusedPrediction.shelf
      : classifyShelfFromSilhouette({
          ...silhouette,
          preferredShelf,
        });
  const labelWord = hasValidAi && fusedPrediction.shelf === shelf ? fusedPrediction.word : null;
  const meta = buildGarmentMetadata({ hex: bestHex, shelf, pattern, wadaColors, labelWord });

  return {
    ...meta,
    labelWord: labelWord || SHELF_LABEL_WORDS[shelf],
    source: hasValidAi && !preferredShelf ? 'ai-vision' : 'silhouette',
    confidence: hasValidAi && fusedPrediction.shelf === shelf ? fusedPrediction.confidence : null,
    aspectRatio: Number(clamp(aspectRatio, 0.1, 10).toFixed(2)),
    lowerCenterGap: Number(lowerCenterGap.toFixed(2)),
    ankleGap: Number(ankleGap.toFixed(2)),
  };
}
