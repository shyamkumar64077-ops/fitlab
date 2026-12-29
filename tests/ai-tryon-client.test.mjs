import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TRYON_MODELS,
  getModelOrder,
  mapGarmentCategory,
  selectAndOrderVtonItems,
  planTryOnPasses,
  largestOpaqueRun,
  analyzeGarmentTorso,
  parseSseEvents,
  isQuotaErrorMessage,
} from '../src/engine/ai-tryon-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

test('TRYON_MODELS includes 4 live FASHN v1.5 zero-a10g mirrors plus Leffa fallback (no slow cpu-basic Miragic)', () => {
  assert.deepEqual(
    TRYON_MODELS.map((m) => m.id),
    ['fashn-main', 'fashn-merve', 'fashn-nymbo', 'fashn-hmajid', 'leffa-main'],
  );
  for (const m of TRYON_MODELS) {
    assert.match(m.baseUrl, /^https:\/\/.+\.hf\.space$/);
    assert.equal(m.apiPrefix, '/gradio_api');
    assert.ok(m.apiName.length > 0);
  }
  assert.equal(getModelOrder().length, 5);
});

test('ai-tryon-client status messages never leak model names or Hugging Face jargon', async () => {
  const src = await readFile(path.join(root, 'src/engine/ai-tryon-client.js'), 'utf8');
  const msgs = [...src.matchAll(/message:\s*(['"`])([\s\S]*?)\1/g)].map((m) => m[2]);
  assert.ok(msgs.length >= 4, 'Expected friendly status messages');
  for (const msg of msgs) {
    for (const bad of ['fashn', 'leffa', 'miragic', 'hugging', 'zerogpu', 'token', 'queue']) {
      assert.ok(!msg.toLowerCase().includes(bad), `Status message "${msg}" must not expose "${bad}"`);
    }
  }
});

test('mapGarmentCategory maps tops, outerwear, bottoms, dresses, and skips non-wearables', () => {
  assert.deepEqual(mapGarmentCategory({ category: 'top', shape: 'shirt', name: 'Brown Shirt' }), {
    kind: 'top', fashn: 'tops', leffa: 'upper_body',
  });
  assert.deepEqual(mapGarmentCategory({ category: 'outerwear', shape: 'coat', name: 'Wool Coat' }), {
    kind: 'outerwear', fashn: 'tops', leffa: 'upper_body',
  });
  assert.deepEqual(mapGarmentCategory({ category: 'bottom', shape: 'trousers', name: 'Gray Trousers' }), {
    kind: 'bottom', fashn: 'bottoms', leffa: 'lower_body',
  });
  assert.deepEqual(mapGarmentCategory({ category: 'top', shape: 'dress', name: 'Linen Dress' }), {
    kind: 'one-piece', fashn: 'one-pieces', leffa: 'dresses',
  });
  assert.equal(mapGarmentCategory({ category: 'accessory', shape: 'sunglasses', name: 'Shades' }), null);
  assert.equal(mapGarmentCategory({ category: 'footwear', shape: 'sneakers', name: 'Sneakers' }), null);
});

test('selectAndOrderVtonItems orders bottom -> dress -> top -> outerwear and tracks skipped accessories', () => {
  const { wearable, skipped } = selectAndOrderVtonItems([
    { id: 'c', category: 'outerwear', name: 'Jacket', imageDataUrl: 'data:image/png;base64,a' },
    { id: 's', category: 'accessory', shape: 'bag', name: 'Tote', imageDataUrl: 'data:image/png;base64,b' },
    { id: 't', category: 'top', name: 'Shirt', imageDataUrl: 'data:image/png;base64,c' },
    { id: 'b', category: 'bottom', name: 'Pants', imageDataUrl: 'data:image/png;base64,d' },
    { id: 'n', category: 'top', name: 'Missing Image' },
  ]);
  assert.deepEqual(wearable.map((w) => w.item.id), ['b', 't', 'c']);
  assert.deepEqual(skipped.map((x) => x.id), ['s', 'n']);
});

test('planTryOnPasses combines top + outerwear into one layered-top pass and keeps topmost per slot', () => {
  const { passes, skipped } = planTryOnPasses([
    { id: 'old-shirt', category: 'top', name: 'Old Tee', imageDataUrl: 'data:image/png;base64,0' },
    { id: 'jacket', category: 'outerwear', name: 'Denim Jacket', imageDataUrl: 'data:image/png;base64,a' },
    { id: 'shirt', category: 'top', name: 'Vandyke Brown Shirt', imageDataUrl: 'data:image/png;base64,b' },
    { id: 'pants', category: 'bottom', name: 'Olive Cargo Pants', imageDataUrl: 'data:image/png;base64,c' },
    { id: 'bag', category: 'accessory', shape: 'bag', name: 'Tote', imageDataUrl: 'data:image/png;base64,d' },
  ]);
  assert.equal(passes.length, 2, 'Should run bottom + layered-top (2 passes, never erasing the shirt)');
  assert.equal(passes[0].kind, 'bottom');
  assert.equal(passes[0].items[0].id, 'pants');
  assert.equal(passes[1].kind, 'layered-top');
  assert.equal(passes[1].catInfo.fashn, 'tops');
  assert.deepEqual(passes[1].items.map((x) => x.id), ['shirt', 'jacket']);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].id, 'bag');
});

test('largestOpaqueRun and analyzeGarmentTorso locate true placket center ignoring an outstretched sleeve', () => {
  const run = largestOpaqueRun(new Uint8Array([0, 1, 1, 0, 1, 1, 1, 1, 0]));
  assert.deepEqual(run, { len: 4, start: 4, end: 7 });

  // Synthetic 100x100 jacket: torso at x=[45..90] (center ~67.5), detached left sleeve at x=[5..25]
  const w = 100;
  const h = 100;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const paint = (x0, x1, y0, y1, alpha = 255) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        rgba[(y * w + x) * 4 + 3] = alpha;
      }
    }
  };
  paint(45, 90, 2, 95, 255); // main torso
  paint(5, 25, 22, 70, 255); // outstretched sleeve detached by transparent gap
  const info = analyzeGarmentTorso(rgba, w, h);
  assert.ok(info.placketX >= 64 && info.placketX <= 71, `Expected placket near 67.5, got ${info.placketX}`);
  assert.ok(info.coreWidth >= 42 && info.coreWidth <= 48, `Expected torso width ~45, got ${info.coreWidth}`);
  assert.equal(info.openRatio, 0);

  // Open-front jacket (transparent vertical center gap) should report high openRatio
  paint(62, 73, 20, 90, 0);
  const openInfo = analyzeGarmentTorso(rgba, w, h);
  assert.ok(openInfo.openRatio >= 0.8, `Expected high openRatio, got ${openInfo.openRatio}`);
});

test('parseSseEvents parses valid Gradio JSON data frames and ignores partial chunks', () => {
  const events = parseSseEvents(
    'data: {"msg":"estimation","rank":1,"rank_eta":18.4}\n' +
    'data: {"msg":"process_completed","success":true}\n' +
    'data: {broken\n' +
    'data: [DONE]\n',
  );
  assert.equal(events.length, 2);
  assert.equal(events[0].msg, 'estimation');
  assert.equal(events[0].rank, 1);
  assert.equal(events[1].success, true);
});

test('isQuotaErrorMessage catches ZeroGPU quota and rate limit messages', () => {
  assert.equal(isQuotaErrorMessage('You have exceeded your ZeroGPU quota (90s requested vs. 48s left).'), true);
  assert.equal(isQuotaErrorMessage('Too many requests, please retry later'), true);
  assert.equal(isQuotaErrorMessage('Value 20 is less than minimum value 30'), false);
});
