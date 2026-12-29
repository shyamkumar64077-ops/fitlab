import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  classifyShelfFromSilhouette,
  buildGarmentMetadata,
  GARMENT_CLASS_PROMPTS,
  MATERIAL_PROMPTS,
  PATTERN_PROMPTS,
  FIT_PROMPTS,
  mapZeroShotScoresToShelf,
  mapAttributeScores,
  buildGarmentDescription,
  computeVersatilityScore,
  syncGarmentNameWithShelf,
} from '../src/engine/garment-analyzer.js';
import { buildWadaIndex } from '../src/engine/wada-palettes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

async function loadWadaColors() {
  const raw = JSON.parse(await readFile(path.join(root, 'src/data/wada-colors.json'), 'utf8'));
  return buildWadaIndex(raw).colors;
}

test('classifyShelfFromSilhouette infers garment categories from aspect ratio and leg-gap', () => {
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 2.5, lowerCenterGap: 0, upperFill: 0.9 }), 'belts');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 1.85, lowerCenterGap: 0, upperFill: 0.7 }), 'eyewear');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 1.4, lowerCenterGap: 0, upperFill: 0.5 }), 'shoes');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 0.65, lowerCenterGap: 0.55, upperFill: 0.8 }), 'bottoms');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 0.98, lowerCenterGap: 0, upperFill: 0.72 }), 'bags');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 0.52, lowerCenterGap: 0.1, upperFill: 0.8 }), 'jackets');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 0.82, lowerCenterGap: 0.08, upperFill: 0.7 }), 'tops');
});

test('classifyShelfFromSilhouette classifies narrow dark cargo pants with touching legs as bottoms', () => {
  assert.equal(
    classifyShelfFromSilhouette({
      aspectRatio: 0.59,
      lowerCenterGap: 0.0,
      ankleGap: 0.13,
      upperFill: 0.75,
      topBandFill: 0.72,
      topBandWidth: 0.72,
      upperBandWidth: 0.84,
      midBandWidth: 0.89,
      lowerBandWidth: 0.79,
    }),
    'bottoms',
  );
  assert.equal(
    classifyShelfFromSilhouette({
      aspectRatio: 0.48,
      lowerCenterGap: 0.0,
      ankleGap: 0.0,
      upperFill: 0.82,
      topBandFill: 0.78,
      topBandWidth: 0.76,
      upperBandWidth: 0.86,
      midBandWidth: 0.9,
      lowerBandWidth: 0.84,
    }),
    'bottoms',
  );
  assert.equal(
    classifyShelfFromSilhouette({
      aspectRatio: 0.96,
      lowerCenterGap: 0.14,
      ankleGap: 0.28,
      upperFill: 0.72,
    }),
    'bottoms',
  );
  assert.equal(
    classifyShelfFromSilhouette({
      aspectRatio: 0.58,
      lowerCenterGap: 0.0,
      ankleGap: 0.0,
      upperFill: 0.71,
      topBandFill: 0.55,
      topBandWidth: 0.56,
      upperBandWidth: 0.89,
      midBandWidth: 0.97,
      lowerBandWidth: 0.64,
    }),
    'jackets',
  );
});

test('classifyShelfFromSilhouette respects explicit shelf chosen from a shelf + box', () => {
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 2.6, lowerCenterGap: 0, preferredShelf: 'tops' }), 'tops');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 0.5, lowerCenterGap: 0.7, preferredShelf: 'neckwear' }), 'neckwear');
  assert.equal(classifyShelfFromSilhouette({ aspectRatio: 0.8, lowerCenterGap: 0, preferredShelf: 'unknown-shelf' }), 'tops');
});

test('mapZeroShotScoresToShelf aggregates scores by shelf and handles low confidence', () => {
  const cargoPrompt = GARMENT_CLASS_PROMPTS.find((p) => p.word === 'Cargo Pants').label;
  const pantsPrompt = GARMENT_CLASS_PROMPTS.find((p) => p.word === 'Pants').label;
  const jacketPrompt = GARMENT_CLASS_PROMPTS.find((p) => p.word === 'Jacket').label;
  const res = mapZeroShotScoresToShelf([
    { label: cargoPrompt, score: 0.42 },
    { label: pantsPrompt, score: 0.29 },
    { label: jacketPrompt, score: 0.19 },
  ]);
  assert.deepEqual(res, { shelf: 'bottoms', word: 'Cargo Pants', confidence: 0.71 });
  assert.equal(mapZeroShotScoresToShelf([{ label: jacketPrompt, score: 0.11 }]), null);

  assert.equal(
    mapAttributeScores([{ label: MATERIAL_PROMPTS[0].label, score: 0.65 }], MATERIAL_PROMPTS, 'Cotton'),
    'Cotton',
  );
  assert.equal(
    mapAttributeScores([{ label: PATTERN_PROMPTS[1].label, score: 0.58 }], PATTERN_PROMPTS, 'Solid'),
    'Floral',
  );
  assert.equal(
    mapAttributeScores([{ label: FIT_PROMPTS[2].label, score: 0.51 }], FIT_PROMPTS, 'Regular'),
    'Relaxed',
  );

  // Fusion guard: patterned flat-lay shirt slightly mis-scored as scarf MUST stay in Tops
  const scarfPrompt = GARMENT_CLASS_PROMPTS.find((p) => p.word === 'Scarf').label;
  const shirtPrompt = GARMENT_CLASS_PROMPTS.find((p) => p.word === 'Shirt').label;
  const fusedShirt = mapZeroShotScoresToShelf(
    [
      { label: scarfPrompt, score: 0.31 },
      { label: shirtPrompt, score: 0.26 },
    ],
    0.24,
    {
      aspectRatio: 0.84,
      lowerCenterGap: 0.0,
      ankleGap: 0.0,
      topBandFill: 0.36,
      topBandWidth: 0.38,
      upperBandWidth: 0.82,
      midBandWidth: 0.9,
      lowerBandWidth: 0.9,
    },
  );
  assert.equal(fusedShirt.shelf, 'tops');

  // Fusion guard: dark narrow cargo pant slightly mis-scored as jacket MUST stay in Bottoms
  const fusedPant = mapZeroShotScoresToShelf(
    [
      { label: jacketPrompt, score: 0.36 },
      { label: pantsPrompt, score: 0.25 },
    ],
    0.24,
    {
      aspectRatio: 0.59,
      lowerCenterGap: 0.0,
      ankleGap: 0.17,
      topBandFill: 0.72,
      topBandWidth: 0.71,
      upperBandWidth: 0.84,
      midBandWidth: 0.89,
      lowerBandWidth: 0.79,
    },
  );
  assert.equal(fusedPant.shelf, 'bottoms');
});

test('syncGarmentNameWithShelf fixes "Black Jacket" in bottoms -> "Black Pants" while keeping custom names', () => {
  assert.equal(syncGarmentNameWithShelf('Black Jacket', 'bottoms'), 'Black Pants');
  assert.equal(syncGarmentNameWithShelf('Black Cargo Pants', 'jackets'), 'Black Jacket');
  assert.equal(syncGarmentNameWithShelf('Black Pants', 'bottoms'), 'Black Pants');
  assert.equal(syncGarmentNameWithShelf("Dad's Favorite Vintage", 'bottoms'), "Dad's Favorite Vintage");
});

test('buildGarmentDescription and computeVersatilityScore return friendly values', () => {
  assert.equal(
    buildGarmentDescription({ wadaName: 'Black', material: 'Cotton', fit: 'Relaxed', pattern: 'Solid', labelWord: 'Cargo Pants' }),
    'black cotton relaxed cargo pants',
  );
  const v = computeVersatilityScore({ id: 'a', category: 'bottom', hex: '#141414', pattern: 'Solid', seasons: ['spring', 'summer', 'autumn', 'winter'] }, [
    { id: 'b', category: 'top', hex: '#eae6dc' },
  ]);
  assert.ok(v >= 7.0 && v <= 9.8);
});

test('buildGarmentMetadata returns friendly name without technical ΔE jargon and valid fields', async () => {
  const wadaColors = await loadWadaColors();
  const shirt = buildGarmentMetadata({ hex: '#2e4a7d', shelf: 'tops', pattern: 'Solid', wadaColors });
  assert.equal(shirt.category, 'top');
  assert.equal(shirt.shelf, 'tops');
  assert.equal(shirt.shape, 'shirt');
  assert.match(shirt.name, /Shirt$/);
  assert.ok(!shirt.name.includes('ΔE'), 'Name must not contain ΔE');
  assert.ok(!shirt.name.includes('('), 'Name must not contain technical parentheticals');
  assert.equal(shirt.pattern, 'Solid');
  assert.ok(shirt.warmth >= 1 && shirt.warmth <= 5);
  assert.ok(shirt.seasons.length >= 2);
  assert.ok(shirt.occasions.length >= 2);

  const patternedCoat = buildGarmentMetadata({ hex: '#2a2c30', shelf: 'jackets', pattern: 'Patterned', wadaColors });
  assert.match(patternedCoat.name, /^Patterned .+ Jacket$/);
  assert.equal(patternedCoat.category, 'outerwear');
  assert.equal(patternedCoat.warmth, 5);
  assert.equal(patternedCoat.isNeutral, true);
});

test('buildGarmentMetadata handles eyewear/belts/bags with lightweight warmth', async () => {
  const wadaColors = await loadWadaColors();
  const belt = buildGarmentMetadata({ hex: '#6d4c3d', shelf: 'belts', pattern: 'Textured', wadaColors });
  assert.equal(belt.warmth, 1);
  assert.equal(belt.category, 'accessory');
  assert.match(belt.name, /Belt$/);
});
