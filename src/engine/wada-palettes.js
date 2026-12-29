/**
 * Sanzo Wada (1933) Dictionary of Colour Combinations index.
 * Built from the MIT-licensed dataset (159 named colours, 348 combinations).
 */

import { isNeutralColour } from './color-math.js';

export function buildWadaIndex(rawColors) {
  const colors = rawColors.map((c, index) => ({
    id: index,
    swatch: c.swatch ?? index,
    name: c.name,
    hex: c.hex.toLowerCase(),
    rgb: c.rgb,
    lab: c.lab,
    cmyk: c.cmyk,
    combinations: c.combinations || [],
    neutral: isNeutralColour(c.hex),
  }));

  const comboMap = new Map();
  for (const color of colors) {
    for (const comboId of color.combinations) {
      if (!comboMap.has(comboId)) {
        comboMap.set(comboId, []);
      }
      comboMap.get(comboId).push(color);
    }
  }

  const palettes = [...comboMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, swatches]) => ({
      id,
      size: swatches.length,
      name: buildPaletteTitle(swatches),
      swatches,
      mood: classifyPaletteMood(swatches),
    }));

  return { colors, palettes, colorByHex: new Map(colors.map((c) => [c.hex, c])) };
}

function buildPaletteTitle(swatches) {
  if (swatches.length === 0) return 'Untitled Palette';
  if (swatches.length === 2) return `${swatches[0].name} & ${swatches[1].name}`;
  return `${swatches[0].name}, ${swatches[1].name} +${swatches.length - 2}`;
}

function classifyPaletteMood(swatches) {
  const avgL = swatches.reduce((s, c) => s + c.lab[0], 0) / swatches.length;
  const avgA = swatches.reduce((s, c) => s + c.lab[1], 0) / swatches.length;
  const avgB = swatches.reduce((s, c) => s + c.lab[2], 0) / swatches.length;
  const avgChroma = swatches.reduce((s, c) => s + Math.hypot(c.lab[1], c.lab[2]), 0) / swatches.length;

  if (avgChroma < 22) return 'Quiet Neutral';
  if (avgL > 72) return 'Airy Pastel';
  if (avgL < 40) return 'Evening Deep';
  if (avgA > 14 && avgB > 12) return 'Warm Earth';
  if (avgB < -6) return 'Cool Mineral';
  return 'Editorial Contrast';
}
