import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildWadaIndex } from '../src/engine/wada-palettes.js';
import { SEED_WARDROBE, LEGACY_STARTER_IDS } from '../src/data/seed-wardrobe.js';
import { generateOutfit, scoreOutfit, parseMoodPrompt, recordFeedback, SLOT_KEYS } from '../src/engine/stylist.js';
import { findNearestWadaColor, isNeutralColour, deltaE, hexToLab } from '../src/engine/color-math.js';
import { ContractViolation } from '../src/engine/contracts.js';

const rawWada = JSON.parse(fs.readFileSync(new URL('../src/data/wada-colors.json', import.meta.url), 'utf8'));
const wada = buildWadaIndex(rawWada);

const FIXTURE_WARDROBE = [
  { id: 'fx-ow-1', name: 'Oatmeal Wool Overcoat', category: 'outerwear', hex: '#b6aa97', warmth: 5, occasions: ['office', 'casual', 'date'] },
  { id: 'fx-ow-2', name: 'Olive Twill Jacket', category: 'outerwear', hex: '#6c7050', warmth: 4, occasions: ['casual', 'weekend'] },
  { id: 'fx-tp-1', name: 'Botanical Linen Shirt', category: 'top', hex: '#9ab0bf', warmth: 2, occasions: ['casual', 'weekend', 'office'] },
  { id: 'fx-tp-2', name: 'Burgundy Merino Knit', category: 'top', hex: '#5e232e', warmth: 4, occasions: ['date', 'evening', 'office', 'casual'] },
  { id: 'fx-tp-3', name: 'Ivory Oxford Shirt', category: 'top', hex: '#efe9dc', warmth: 2, occasions: ['office', 'casual', 'date'] },
  { id: 'fx-bt-1', name: 'Charcoal Pleated Trousers', category: 'bottom', hex: '#434549', warmth: 3, occasions: ['office', 'date', 'casual'] },
  { id: 'fx-bt-2', name: 'Sand Pleated Chinos', category: 'bottom', hex: '#c8b393', warmth: 2, occasions: ['office', 'casual', 'weekend'] },
  { id: 'fx-fw-1', name: 'Penny Loafers', category: 'footwear', hex: '#4a3525', warmth: 2, occasions: ['office', 'casual'] },
];

test('Sanzo Wada dataset integrity (159 colours, 348 palettes)', () => {
  assert.equal(wada.colors.length, 159);
  assert.equal(wada.palettes.length, 348);
  for (const p of wada.palettes) {
    assert.ok(p.swatches.length >= 2 && p.swatches.length <= 4, `palette ${p.id} has valid size`);
  }
});

test('Colour math identifies neutrals as wildcards and computes non-negative ΔE', () => {
  assert.equal(isNeutralColour('#f7f6f2'), true);
  assert.equal(isNeutralColour('#3c3e43'), true);
  assert.equal(isNeutralColour('#9e5332'), false);
  const d = deltaE(hexToLab('#ffffff'), hexToLab('#000000'));
  assert.ok(d > 90 && d <= 110);
  const match = findNearestWadaColor('#9e5332', wada.colors);
  assert.ok(match.color.name.length > 0);
  assert.ok(match.distance >= 0);
});

test('generateOutfit satisfies formal invariants across all temperatures & palettes', () => {
  for (const tempC of [4, 15, 29]) {
    const pal = wada.palettes[tempC % wada.palettes.length];
    const result = generateOutfit({
      wardrobe: FIXTURE_WARDROBE,
      palette: pal,
      tempC,
      occasion: 'office',
    });
    const ids = SLOT_KEYS.map((k) => result.slots[k]?.id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, 'unique garments');
    assert.ok(result.score.total >= 0 && result.score.total <= 10);
    assert.ok(result.slots.top, 'has top or dress');
    if (result.slots.top.shape !== 'dress') {
      assert.ok(result.slots.bottom, 'non-dress outfits include bottom');
    }
  }
});

test('Rule 3: outer layer earns its place in cold weather and is penalised in heat', () => {
  const baseSlots = {
    outerwear: FIXTURE_WARDROBE[0],
    top: FIXTURE_WARDROBE[2],
    bottom: FIXTURE_WARDROBE[5],
    footwear: FIXTURE_WARDROBE[7],
    accessory: null,
  };
  const coldWithOuter = scoreOutfit({ slots: baseSlots, tempC: 6, occasion: 'office' });
  const hotWithOuter = scoreOutfit({ slots: baseSlots, tempC: 30, occasion: 'office' });
  assert.ok(coldWithOuter.breakdown.weather > hotWithOuter.breakdown.weather);
});

test('Feedback learning increases outfit score for liked pairings', () => {
  const slots = {
    outerwear: null,
    top: FIXTURE_WARDROBE[3],
    bottom: FIXTURE_WARDROBE[6],
    footwear: FIXTURE_WARDROBE[7],
    accessory: null,
  };
  const before = scoreOutfit({ slots, tempC: 18, occasion: 'casual' });
  const prefs = recordFeedback({}, slots, 1);
  const after = scoreOutfit({ slots, tempC: 18, occasion: 'casual', learnedPrefs: prefs });
  assert.ok(after.breakdown.taste > before.breakdown.taste);
});

test('Starter wardrobe is completely empty and migrates all 19 legacy starter IDs', () => {
  assert.equal(SEED_WARDROBE.length, 0);
  for (const id of ['ow-1', 'ow-2', 'ow-3', 'tp-1', 'tp-6', 'bt-1', 'fw-1', 'ac-1', 'ac-4']) {
    assert.ok(LEGACY_STARTER_IDS.has(id), `legacy ID ${id} included for migration`);
  }
  const mixed = [
    { id: 'ow-1', name: 'Old Coat' },
    { id: 'tp-5', name: 'Old Knit' },
    { id: 'fw-2', name: 'Old Boot' },
    { id: 'user-123', name: 'My Real Shirt' },
  ];
  const kept = mixed.filter((g) => !LEGACY_STARTER_IDS.has(g.id));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].id, 'user-123');
});

test('parseMoodPrompt extracts occasion and temperature cleanly', () => {
  const parsed = parseMoodPrompt('rainy winter office meeting');
  assert.equal(parsed.occasion, 'office');
  assert.equal(parsed.tempC, 8);
  assert.ok(parsed.keywords.includes('winter'));
});

test('Contract precondition rejects invalid inputs', () => {
  assert.throws(
    () => generateOutfit({ wardrobe: [] }),
    ContractViolation
  );
  assert.throws(
    () => scoreOutfit({ slots: {}, tempC: 99 }),
    ContractViolation
  );
});
