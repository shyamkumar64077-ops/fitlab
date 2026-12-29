/**
 * FITLAB AI Stylist Engine — Rattle-contract-verified outfit combinatorics & scoring.
 *
 * Implements the three transparent rules inspired by Awtfit + Sanzo Wada (1933):
 *   1. Neutrals are wildcards, not failures.
 *   2. Outfits are chosen for coverage (top + bottom, or dress).
 *   3. The outer layer has to earn its place (weather-driven warmth check).
 */

import { requires, ensures, inRange } from './contracts.js';
import { hexToLab, deltaE, isNeutralColour, clamp } from './color-math.js';

export const SLOT_KEYS = ['outerwear', 'top', 'bottom', 'footwear', 'accessory'];

/**
 * Parse a natural-language mood/styling prompt into structured preferences.
 */
export function parseMoodPrompt(prompt = '') {
  const q = String(prompt).toLowerCase();
  let occasion = null;
  if (/office|work|meeting|formal|interview|business/.test(q)) occasion = 'office';
  else if (/date|dinner|romantic|cocktail/.test(q)) occasion = 'date';
  else if (/evening|party|night|gala|event/.test(q)) occasion = 'evening';
  else if (/travel|airport|flight|trip/.test(q)) occasion = 'travel';
  else if (/weekend|coffee|brunch|walk|errand/.test(q)) occasion = 'weekend';
  else if (/casual|relaxed|daily|chill/.test(q)) occasion = 'casual';

  let tempC = null;
  if (/rain|cold|winter|snow|freez|coat|chilly/.test(q)) tempC = 8;
  else if (/cool|breez|autumn|fall|crisp|layer/.test(q)) tempC = 14;
  else if (/warm|mild|spring/.test(q)) tempC = 21;
  else if (/hot|summer|beach|sunny|heat/.test(q)) tempC = 29;

  const keywords = q
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'that', 'this', 'outfit', 'look', 'wear'].includes(w));

  return { occasion, tempC, keywords };
}

/**
 * Score a composed outfit across 5 transparent dimensions (0.0 – 10.0).
 * Every sub-score and final score is contract-checked to remain finite and in [0, 10].
 */
export function scoreOutfit({
  slots,
  palette = null,
  tempC = 16,
  occasion = 'casual',
  learnedPrefs = { likedIds: {}, dislikedIds: {}, likedPairs: {} },
  moodKeywords = [],
}) {
  requires(slots && typeof slots === 'object', 'slots object provided');
  requires(inRange(tempC, -20, 50), 'tempC realistic', String(tempC));

  const items = SLOT_KEYS.map((k) => slots[k]).filter(Boolean);
  const ids = items.map((i) => i.id);
  ensures(new Set(ids).size === ids.length, 'no duplicate garment IDs in outfit');

  const isDress = slots.top?.shape === 'dress';

  // 1. Coverage score (0..10)
  let coverageScore = 0;
  let coverageNote = '';
  if (isDress) {
    coverageScore = slots.footwear ? 10 : 7.5;
    coverageNote = slots.footwear ? 'One-piece dress + footwear complete.' : 'Add footwear to finish the dress.';
  } else if (slots.top && slots.bottom && slots.footwear) {
    coverageScore = 10;
    coverageNote = 'Full silhouette covered (top, bottom, footwear).';
  } else if (slots.top && slots.bottom) {
    coverageScore = 8;
    coverageNote = 'Core top + bottom set; add footwear for completion.';
  } else if (slots.top || slots.bottom) {
    coverageScore = 4.5;
    coverageNote = 'Incomplete coverage — missing a paired top or bottom.';
  } else {
    coverageScore = 1;
    coverageNote = 'Add garments from your wardrobe to begin.';
  }

  // 2. Colour Harmony score (0..10) via Sanzo Wada palette + neutral wildcard rule
  let colourScore = 7.0;
  let colourNote = '';
  if (items.length > 0) {
    const neutralCount = items.filter((i) => isNeutralColour(i.hex)).length;
    const expressiveItems = items.filter((i) => !isNeutralColour(i.hex));

    if (palette && Array.isArray(palette.swatches) && palette.swatches.length > 0) {
      let totalFit = 0;
      let matched = 0;
      for (const item of items) {
        if (isNeutralColour(item.hex)) {
          totalFit += 9.2; // Rule 1: neutrals are wildcards, not failures
          continue;
        }
        const lab = hexToLab(item.hex);
        const minDist = Math.min(...palette.swatches.map((s) => deltaE(lab, s.lab)));
        const fit = clamp(10 - Math.max(0, minDist - 8) * 0.14, 3.0, 10);
        if (minDist <= 28) matched += 1;
        totalFit += fit;
      }
      colourScore = totalFit / items.length;
      colourNote = expressiveItems.length === 0
        ? `Monochrome neutral wildcard fit (${neutralCount}/${items.length} neutrals).`
        : `${matched}/${expressiveItems.length} accent pieces align with "${palette.name}" + ${neutralCount} neutral wildcard${neutralCount === 1 ? '' : 's'}.`;
    } else {
      // Automatic harmony scoring: balance of neutrals + pairwise chromatic restraint
      if (expressiveItems.length === 0) {
        colourScore = 9.0;
        colourNote = 'Tonal all-neutral capsule — effortlessly cohesive.';
      } else if (expressiveItems.length <= 2) {
        let pairPenalty = 0;
        if (expressiveItems.length === 2) {
          const d = deltaE(hexToLab(expressiveItems[0].hex), hexToLab(expressiveItems[1].hex));
          // Either harmonious analogous (15..45) or confident contrast (55..95)
          if (d < 12) pairPenalty = 0.6;
          else if (d >= 46 && d <= 54) pairPenalty = 0.5;
        }
        colourScore = clamp(9.4 - pairPenalty, 6.0, 9.8);
        colourNote = `${expressiveItems.length} accent colour${expressiveItems.length > 1 ? 's' : ''} anchored by ${neutralCount} neutral wildcard${neutralCount === 1 ? '' : 's'}.`;
      } else {
        colourScore = clamp(8.2 - (expressiveItems.length - 2) * 0.8, 4.2, 8.2);
        colourNote = `${expressiveItems.length} competing hues — anchor one slot with a neutral wildcard.`;
      }
    }
  }

  // 3. Outer layer & thermal score (0..10) — Rule 3: outer layer has to earn its place
  let weatherScore = 8.0;
  let weatherNote = '';
  const hasOuter = Boolean(slots.outerwear);
  const outerWarmth = slots.outerwear?.warmth ?? 0;

  if (tempC <= 13) {
    if (hasOuter && outerWarmth >= 3) {
      weatherScore = 9.8;
      weatherNote = `${tempC}°C — outerwear earned its place with solid warmth.`;
    } else if (hasOuter) {
      weatherScore = 8.1;
      weatherNote = `${tempC}°C — light layer present; consider a heavier coat.`;
    } else {
      weatherScore = 4.8;
      weatherNote = `${tempC}°C — chilly outside; add an outer layer.`;
    }
  } else if (tempC <= 21) {
    if (hasOuter && outerWarmth <= 4) {
      weatherScore = 9.4;
      weatherNote = `${tempC}°C — balanced layering for mild weather.`;
    } else if (hasOuter) {
      weatherScore = 7.4;
      weatherNote = `${tempC}°C — heavy coat may feel warm indoors.`;
    } else {
      weatherScore = 8.6;
      weatherNote = `${tempC}°C — crisp single layer works cleanly.`;
    }
  } else {
    if (!hasOuter) {
      weatherScore = 9.8;
      weatherNote = `${tempC}°C — smartly skipped outerwear for warm weather.`;
    } else {
      weatherScore = 5.0;
      weatherNote = `${tempC}°C — outer layer hasn't earned its place in the heat.`;
    }
  }

  // 4. Occasion & Mood alignment (0..10)
  let occasionScore = 7.5;
  if (items.length > 0) {
    const matches = items.filter((i) => (i.occasions || []).includes(occasion)).length;
    occasionScore = clamp(4.5 + (matches / items.length) * 5.5, 4.0, 10);
  }
  let moodBonus = 0;
  if (moodKeywords.length > 0) {
    const haystack = items.map((i) => `${i.name} ${i.wadaName || ''} ${i.category}`).join(' ').toLowerCase();
    for (const kw of moodKeywords) {
      if (haystack.includes(kw)) moodBonus += 0.45;
    }
  }
  occasionScore = clamp(occasionScore + Math.min(moodBonus, 1.5), 0, 10);

  // 5. Override / Learned preference score (0..10)
  let tasteDelta = 0;
  for (const item of items) {
    tasteDelta += (learnedPrefs.likedIds?.[item.id] || 0) * 0.6;
    tasteDelta -= (learnedPrefs.dislikedIds?.[item.id] || 0) * 0.8;
  }
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const pairKey = [ids[i], ids[j]].sort().join('|');
      tasteDelta += (learnedPrefs.likedPairs?.[pairKey] || 0) * 0.8;
    }
  }
  const tasteScore = clamp(7.2 + tasteDelta, 2.0, 10);

  const weighted =
    colourScore * 0.40 +
    coverageScore * 0.20 +
    weatherScore * 0.20 +
    occasionScore * 0.12 +
    tasteScore * 0.08;

  const total = Number(clamp(weighted, 0, 10).toFixed(1));
  const round1 = (v) => Number(clamp(v, 0, 10).toFixed(1));

  const result = {
    total,
    breakdown: {
      colour: round1(colourScore),
      coverage: round1(coverageScore),
      weather: round1(weatherScore),
      occasion: round1(occasionScore),
      taste: round1(tasteScore),
    },
    notes: {
      colour: colourNote,
      coverage: coverageNote,
      weather: weatherNote,
      occasion: `Styled for ${occasion}.`,
      taste: tasteDelta === 0 ? 'Rate looks to teach FITLAB your vibe.' : tasteDelta > 0 ? 'Boosted by items you favourited.' : 'Penalised based on past skips.',
    },
    verdict: total >= 9.0 ? 'Signature Look' : total >= 8.0 ? 'Refined Match' : total >= 6.8 ? 'Solid Pairing' : 'Needs Tweaking',
  };

  // Postconditions (Rattle-style ensures)
  ensures(inRange(result.total, 0, 10), 'total score in [0, 10]');
  ensures(Object.values(result.breakdown).every((v) => inRange(v, 0, 10)), 'all sub-scores in [0, 10]');
  return result;
}

/**
 * Generate a high-scoring outfit from the user's wardrobe honoring locked slots.
 */
export function generateOutfit({
  wardrobe,
  lockedSlots = {},
  palette = null,
  tempC = 16,
  occasion = 'casual',
  learnedPrefs = {},
  moodKeywords = [],
  randomFn = Math.random,
  samples = 48,
}) {
  requires(Array.isArray(wardrobe), 'wardrobe must be an array');
  requires(wardrobe.length >= 1, 'wardrobe must contain at least 1 garment');
  requires(samples >= 1, 'samples must be positive');

  const byCat = {
    outerwear: wardrobe.filter((g) => g.category === 'outerwear'),
    top: wardrobe.filter((g) => g.category === 'top'),
    bottom: wardrobe.filter((g) => g.category === 'bottom'),
    footwear: wardrobe.filter((g) => g.category === 'footwear'),
    accessory: wardrobe.filter((g) => g.category === 'accessory'),
  };

  const pick = (arr) => (arr.length ? arr[Math.floor(randomFn() * arr.length)] : null);
  const candidates = [];

  for (let i = 0; i < samples; i++) {
    const slots = { outerwear: null, top: null, bottom: null, footwear: null, accessory: null };
    const usedIds = new Set();

    // Respect locked slots first
    for (const k of SLOT_KEYS) {
      if (lockedSlots[k]) {
        slots[k] = lockedSlots[k];
        usedIds.add(lockedSlots[k].id);
      }
    }

    if (!slots.top && byCat.top.length) {
      const avail = byCat.top.filter((g) => !usedIds.has(g.id));
      slots.top = pick(avail);
      if (slots.top) usedIds.add(slots.top.id);
    }

    const isDress = slots.top?.shape === 'dress';
    if (!isDress && !slots.bottom && byCat.bottom.length) {
      const avail = byCat.bottom.filter((g) => !usedIds.has(g.id));
      slots.bottom = pick(avail);
      if (slots.bottom) usedIds.add(slots.bottom.id);
    }

    // Rule 3: Outerwear only added when temp warrants it (or occasionally at mild temps)
    if (!slots.outerwear && byCat.outerwear.length) {
      const wantsOuter = tempC <= 14 || (tempC <= 21 && randomFn() < 0.72);
      if (wantsOuter) {
        const avail = byCat.outerwear.filter((g) => !usedIds.has(g.id));
        slots.outerwear = pick(avail);
        if (slots.outerwear) usedIds.add(slots.outerwear.id);
      }
    }

    if (!slots.footwear && byCat.footwear.length) {
      const avail = byCat.footwear.filter((g) => !usedIds.has(g.id));
      slots.footwear = pick(avail);
      if (slots.footwear) usedIds.add(slots.footwear.id);
    }

    if (!slots.accessory && byCat.accessory.length && randomFn() < 0.85) {
      const avail = byCat.accessory.filter((g) => !usedIds.has(g.id));
      slots.accessory = pick(avail);
      if (slots.accessory) usedIds.add(slots.accessory.id);
    }

    const scored = scoreOutfit({ slots, palette, tempC, occasion, learnedPrefs, moodKeywords });
    // Tiny jitter among top contenders so consecutive Shuffles feel genuinely fresh
    candidates.push({ slots, scored, rank: scored.total + randomFn() * 0.65 });
  }

  candidates.sort((a, b) => b.rank - a.rank);
  const winner = candidates[0];

  // Postcondition: unique IDs & valid score
  const finalIds = SLOT_KEYS.map((k) => winner.slots[k]?.id).filter(Boolean);
  ensures(new Set(finalIds).size === finalIds.length, 'generated outfit has unique items');
  ensures(inRange(winner.scored.total, 0, 10), 'generated outfit score valid');

  return { slots: winner.slots, score: winner.scored };
}

/**
 * Update preference weights when the user clicks "Love this" or "Skip / Off".
 */
export function recordFeedback(learnedPrefs, slots, delta) {
  requires(delta === 1 || delta === -1, 'feedback delta must be +1 or -1');
  const next = {
    likedIds: { ...(learnedPrefs?.likedIds || {}) },
    dislikedIds: { ...(learnedPrefs?.dislikedIds || {}) },
    likedPairs: { ...(learnedPrefs?.likedPairs || {}) },
  };
  const ids = SLOT_KEYS.map((k) => slots[k]?.id).filter(Boolean);
  for (const id of ids) {
    if (delta > 0) next.likedIds[id] = (next.likedIds[id] || 0) + 1;
    else next.dislikedIds[id] = (next.dislikedIds[id] || 0) + 1;
  }
  if (delta > 0) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = [ids[i], ids[j]].sort().join('|');
        next.likedPairs[key] = (next.likedPairs[key] || 0) + 1;
      }
    }
  }
  return next;
}
