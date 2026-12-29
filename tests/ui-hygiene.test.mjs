import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

async function read(rel) {
  return readFile(path.join(root, rel), 'utf8');
}

test('No old blocking BG modal or unwanted editing controls remain in HTML or JS', async () => {
  const html = await read('index.html');
  const appJs = await read('src/scripts/app.js');

  const forbiddenIdsAndLabels = [
    'bg-modal',
    'bg-edit-canvas',
    'bg-sample-btn',
    'bg-brush-erase',
    'bg-brush-restore',
    'bg-fast-cut',
    'bg-rerun-ai',
    'bg-tol',
    'add-item-form',
    'add-and-lab-btn',
    'Fast Edge Cut',
    'Fast Edge-Guard',
    'AI Cutout',
  ];

  for (const token of forbiddenIdsAndLabels) {
    assert.ok(!html.includes(token), `index.html must not contain "${token}"`);
    assert.ok(!appJs.includes(token), `app.js must not contain "${token}"`);
  }
});

test('Zero technical model-loading jargon leaks to user-facing UI text', async () => {
  const html = await read('index.html');
  const bgRemover = await read('src/engine/bg-remover.js');
  const bodyScan = await read('src/engine/body-scan.js');
  const appJs = await read('src/scripts/app.js');

  // HTML visible content must never contain technical jargon
  for (const word of ['Downloading AI', 'Loading AI', 'cached once', 'ORMBG', 'MediaPipe', 'BlazePose', 'WASM', 'ΔE']) {
    assert.ok(!html.includes(word), `index.html must not expose "${word}"`);
  }

  // onProgress(...) calls in bg-remover.js and body-scan.js must use clean user-friendly labels
  const bgProgressMsgs = [...bgRemover.matchAll(/onProgress\((['"`])([\s\S]*?)\1/g)].map((m) => m[2]);
  assert.ok(bgProgressMsgs.length >= 4, 'bg-remover should emit friendly stage messages');
  for (const msg of bgProgressMsgs) {
    for (const bad of ['model', 'download', 'cache', 'ORMBG', 'WASM', 'engine', '%', 'cutout engine', 'edge-guard']) {
      assert.ok(!msg.toLowerCase().includes(bad.toLowerCase()), `bg-remover progress "${msg}" must not expose "${bad}"`);
    }
  }

  const scanProgressMsgs = [...bodyScan.matchAll(/onProgress\((['"`])([\s\S]*?)\1/g)].map((m) => m[2]);
  for (const msg of scanProgressMsgs) {
    for (const bad of ['ORMBG', 'MediaPipe', 'WASM', 'edge-guard', 'model', 'download']) {
      assert.ok(!msg.toLowerCase().includes(bad.toLowerCase()), `body-scan progress "${msg}" must not expose "${bad}"`);
    }
  }

  // app.js user-visible strings must not expose old modal loading jargon
  for (const bad of ['Downloading AI', 'Loading AI cutout', 'cached once', 'ORMBG AI Cutout', 'Used Fast Edge', 'ΔE ']) {
    assert.ok(!appJs.includes(bad), `app.js must not show "${bad}"`);
  }
  assert.ok(!/textContent\s*=\s*['"`][^'"`]*(ORMBG|MediaPipe|BlazePose|WASM)/i.test(appJs), 'app.js textContent must not mention ORMBG/MediaPipe/BlazePose/WASM');
});

test('Every static #id queried in app.js exists in index.html', async () => {
  const html = await read('index.html');
  const appJs = await read('src/scripts/app.js');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  // IDs created dynamically via innerHTML template strings inside app.js
  const dynamicIds = new Set([...appJs.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

  const missing = [];
  for (const m of appJs.matchAll(/\$\('#([a-zA-Z0-9_-]+)'\)/g)) {
    const id = m[1];
    if (!htmlIds.has(id) && !dynamicIds.has(id)) {
      missing.push(id);
    }
  }

  assert.deepEqual([...new Set(missing)], [], `Missing DOM IDs referenced by app.js: ${missing.join(', ')}`);
});

test('v11 boot flask screen, pocket analyzer, done banner, quick add picker, and assets are properly configured', async () => {
  const html = await read('index.html');
  const css = await read('src/styles/main.css');
  const appJs = await read('src/scripts/app.js');

  for (const id of ['app-splash', 'fitlab-splash-card', 'add-picker-modal', 'add-camera-input', 'add-gallery-input', 'add-sample-btn', 'ai-pocket', 'fitlab-analyzer', 'pocket-close-btn', 'ai-done-banner', 'done-banner-img', 'done-banner-title', 'done-banner-meta', 'done-banner-view', 'done-banner-close', 'lab-tryon-stage', 'lab-tryon-close', 'lab-tryon-img', 'lab-tryon-beam', 'lab-tryon-status', 'lab-tryon-status-text', 'lab-tryon-timer', 'lab-tryon-bar-fill', 'lab-tryon-error', 'lab-tryon-error-text', 'lab-tryon-retry', 'lab-tryon-instant', 'lab-tryon-dock', 'lab-tryon-toggle-before', 'lab-tryon-toggle-mode', 'lab-tryon-save', 'lab-tryon-regen', 'lab-tryon-download']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }

  // User requested NO separate Try-On modal, NO visible Skip button, and NO model names / HF token UI
  assert.ok(!html.includes('tryon-modal'), 'index.html must not contain separate #tryon-modal');
  assert.ok(!appJs.includes('tryon-modal'), 'app.js must not reference #tryon-modal');
  assert.ok(!html.includes('splash-skip-btn'), 'index.html must not contain #splash-skip-btn');
  assert.ok(!appJs.includes('splash-skip-btn'), 'app.js must not reference #splash-skip-btn');
  assert.ok(!css.includes('.splash-skip-btn'), 'main.css must not contain unused .splash-skip-btn');
  for (const forbidden of ['FASHN', 'Leffa', 'Miragic', 'HF token', 'Hugging Face', 'Quota Limit', 'Studio Busy', 'Open-Source AI']) {
    assert.ok(!html.toLowerCase().includes(forbidden.toLowerCase()), `index.html must not expose "${forbidden}"`);
    assert.ok(!appJs.toLowerCase().includes(forbidden.toLowerCase()), `app.js must not expose "${forbidden}"`);
  }

  // Ensure multi-select is enabled on gallery picker
  assert.match(html, /id="add-gallery-input"[^>]*multiple/);

  // Ensure cache-busting is bumped cleanly for v18
  assert.match(html, /main\.css\?v=32/);
  assert.match(html, /app\.js\?v=31/);
  assert.match(appJs, /bg-remover\.js\?v=4/);
  assert.match(appJs, /garment-analyzer\.js\?v=4/);
  assert.match(appJs, /ai-tryon-client\.js\?v=3/);
  assert.match(appJs, /#cal-year-btn'\)\.addEventListener\('click'/);
  assert.ok(appJs.includes('classifyGarmentCanvas'), 'app.js must run on-device AI garment classifier');
  assert.ok(appJs.includes('is-item-detail'), 'openItemSheet must use Awtfit-inspired Liquid Glass card');
  assert.ok(appJs.includes('closeInfoModal'), 'app.js must close Item Detail Card cleanly');
  assert.ok(appJs.includes('Sure?'), 'Delete button must confirm inline before deleting');
  assert.ok(appJs.includes('const syncedName = syncGarmentNameWithShelf'), 'init() must auto-repair mismatched garment names');
  // v18 calm Item Detail window: no pop-up / stagger / sheen / spin animations
  for (const removedKf of ['@keyframes id-window-pop', '@keyframes id-window-out', '@keyframes id-pop-in', '@keyframes id-sheen', '@keyframes id-float-soft', '@keyframes id-spin-slow']) {
    assert.ok(!css.includes(removedKf), `main.css must remove ${removedKf} so Item Detail opens normally`);
  }
  assert.ok(!appJs.includes('id-glass-sheen'), 'openItemSheet must not inject sheen animation');
  assert.ok(!appJs.includes('id-pop'), 'openItemSheet must not stagger pop-in elements');
  // Custom Liquid Glass category dropdown & edit chips (no native white Android select popup)
  assert.ok(appJs.includes('item-inline-shelf'), 'item detail card must offer inline Category trigger');
  assert.ok(appJs.includes('item-shelf-menu'), 'item detail card must use custom Liquid Glass Category menu');
  assert.ok(appJs.includes('data-edit-shelf') && appJs.includes('data-edit-fit'), 'item edit form must use Liquid Glass chips instead of native selects');
  assert.ok(css.includes('.id-glass-menu') && css.includes('.id-edit-chip'), 'main.css must style custom Liquid Glass pickers');
  const itemSheetBlock = appJs.slice(appJs.indexOf('function openItemSheet('), appJs.indexOf('async function exportCanvasPng('));
  assert.ok(!itemSheetBlock.includes('<select'), 'openItemSheet must not render any native <select> dialog');
  assert.ok(appJs.includes('item-before-thumb'), 'item detail card must display before-analysis original thumbnail');
  assert.ok(appJs.includes('item-attach-original') && appJs.includes('item-original-input'), 'item detail card must let older saved pieces attach an original photo');
  assert.ok(!appJs.includes('No<br/>original'), 'item detail card must replace dead No original tile with interactive attach button');
  assert.ok(!html.includes('TinyCLIP') && !appJs.includes('TinyCLIP'), 'UI must not leak TinyCLIP model name');
  assert.ok(appJs.includes('runAiVirtualTryOn'), 'app.js must use silent AI Virtual Try-On engine');
  // v15 Lab hygiene: zero cloning, tray hides off Lab, clickable trash, and swap button
  assert.match(html, /<button[^>]*id="lab-trash-zone"/, '#lab-trash-zone must be a clickable button');
  assert.ok(appJs.includes('seenCanvasIds'), 'init() must auto-dedupe cloned canvas items');
  assert.ok(appJs.includes('const existing = state.canvasItems.find((ci) => ci.itemId === itemId);'), 'addItemToCanvas must never clone duplicates');
  assert.ok(appJs.includes('function swapCanvasItem'), 'app.js must support swapping pieces in Lab');
  assert.ok(appJs.includes('data-ci-act="swap"'), 'Lab item toolbar must expose Swap button');
  assert.ok(appJs.includes("if (nav !== 'lab')"), 'setNav must hide #lab-tray when leaving Lab');
  assert.ok(css.includes('.tray-strip button.is-on-canvas'), 'main.css must highlight tray items on canvas');
  for (const cls of ['.fla-backdrop', '.fla-sheet', '.fla-card-camera', '.fla-card-photos', '.fla-sample', '.fla-how', '@keyframes fla-sheet-pop', '@keyframes fla-photo-fan', '@keyframes fla-shutter-pulse', '@keyframes fla-step-glow', '@keyframes fla-scan-sweep']) {
    assert.ok(css.includes(cls), `main.css missing ${cls}`);
  }
  assert.ok(html.includes('id="add-picker-sheet"'), 'index.html missing #add-picker-sheet');
  assert.ok(html.includes("Pick how you'd like to bring it in."), 'Add window must include Lovable subtitle');
  assert.ok(html.includes('Try a sample shirt'), 'Add window must include Lovable sample banner');
  assert.ok(html.includes('How it works'), 'Add window must include 3-step How it works strip');

  // Ensure Lab mannequin and Try On pill are NEVER occluded by .lab-items-layer
  assert.match(css, /\.lab-avatar-anchor\s*\{[^}]*z-index:\s*1[2-9]/, 'Mannequin button must sit above canvas items layer');
  assert.match(css, /\.lab-items-layer\s*\{[^}]*pointer-events:\s*none/, '.lab-items-layer must be click-through');
  assert.match(css, /\.canvas-item\s*\{[^}]*pointer-events:\s*auto/, '.canvas-item must remain draggable');
  assert.ok(html.includes('id="lab-mannequin-pill"'), 'Lab mannequin Try On pill must exist');

  // Ensure Lovable Erlenmeyer flask boot screen is wired properly
  const bootJs = await read('src/engine/fitlab-boot-screen.js');
  assert.ok(bootJs.includes('flb-screen'), 'fitlab-boot-screen.js must render .flb-screen');
  assert.ok(bootJs.includes('flb-flask-clip'), 'fitlab-boot-screen.js must render Erlenmeyer flask clipPath');
  assert.ok(bootJs.includes('flb-ruler-track'), 'fitlab-boot-screen.js must render measuring-tape ruler');
  assert.ok(bootJs.includes('Warming up the Lab'), 'fitlab-boot-screen.js must include boot caption');
  assert.ok(bootJs.includes('Welcome to Fitlab'), 'fitlab-boot-screen.js must include completion caption');
  assert.ok(bootJs.includes('flb-meniscus'), 'fitlab-boot-screen.js must render meniscus layer');
  for (const cls of ['.flb-screen', '.flb-flask', '.flb-wave.wave-slide', '.flb-ruler-track', '.flb-ruler-needle', '@keyframes flb-wave-slide', '@keyframes flb-bubble-rise', '@keyframes flb-twinkle']) {
    assert.ok(css.includes(cls), `main.css missing ${cls}`);
  }

  // Ensure slow one-by-one clothes rail, backward countdown timer, recalibration, honest worker telemetry, and GPU drag
  const cardJs = await read('src/engine/fitlab-analyzer-card.js');
  const workerJs = await read('src/engine/bg-worker.js');
  const bgRemoverJs = await read('src/engine/bg-remover.js');
  assert.ok(!cardJs.includes('card.demo'), 'fitlab-analyzer-card.js must remove temporary demo()');
  assert.ok(!cardJs.includes('sample-photo.jpg'), 'fitlab-analyzer-card.js must not hardcode sample-photo.jpg');
  assert.ok(cardJs.includes('[16, 36, 56, 76, 96]'), 'Garments must hang evenly one after another');
  assert.ok(cardJs.includes('Time left'), 'Timer must show backward countdown (Time left)');
  assert.ok(cardJs.includes('opts.recalibrate'), 'Card must support ETA recalibration for slow networks/devices');
  assert.ok(workerJs.includes('onnx-community/ormbg-ONNX'), 'Web Worker must run neural cutout off main thread');
  assert.ok(workerJs.includes("stage: 'download'") && workerJs.includes('loaded:') && workerJs.includes('total:'), 'Web Worker must emit honest download byte telemetry');
  assert.ok(workerJs.includes("type === 'warmup'"), 'Web Worker must support boot warmup');
  assert.ok(bgRemoverJs.includes('/src/engine/bg-worker.js'), 'bg-remover must spawn bg-worker.js');
  assert.ok(bgRemoverJs.includes('export function warmupBgWorker'), 'bg-remover must export warmupBgWorker()');

  for (const cls of ['.app-splash', '.fl-card', '.fl-card-pocket', '.fl-photo', '.fl-scan', '.fl-corner', '.fl-pill', '.fl-rail', '.fl-garment', '.fl-spark', '.fl-stats', '@keyframes fl-scan', '@keyframes fl-drop', '@keyframes fl-sway', '@keyframes fl-spin']) {
    assert.ok(css.includes(cls), `main.css missing ${cls}`);
  }
  assert.match(css, /\.ai-pocket\s*\{[^}]*width:\s*216px/, 'Pocket window must stay compact at 216px');
  assert.match(css, /\.ai-pocket\s*\{[^}]*will-change:\s*transform/, 'Pocket drag must run on GPU transform compositor');
  assert.match(css, /\.fl-photo img\s*\{[^}]*object-fit:\s*contain/, 'Uploaded garment photo must use object-fit: contain so it never cuts off');
  assert.match(css, /\.ai-pocket\s*\{[^}]*touch-action:\s*none/, 'Pocket must disable browser scroll hijack for smooth mobile drag');
  assert.ok(css.includes('[data-theme="dark"] .fl-card'), 'Dark mode support required for .fl-card');
  assert.ok(css.includes('.ai-pocket.is-hidden-tab'));
  assert.ok(css.includes('.ai-done-banner.show'));

  // Ensure app.js uses boot preloading, tap-to-skip, honest ETA telemetry, no 88% stall cap, GPU drag, and Home-only pocket
  assert.ok(appJs.includes('mountFitlabBootScreen'));
  assert.ok(appJs.includes('mountFitlabAnalyzer'));
  assert.ok(appJs.includes('runLaunchSplash()'));
  assert.ok(appJs.includes('predecodeImages('));
  assert.ok(appJs.includes('warmupBgWorker()'));
  assert.ok(appJs.includes('glidePocketToFinish'));
  assert.ok(appJs.includes('computeHonestProgressAndEta'));
  assert.ok(appJs.includes('readLearnedInferSec'));
  assert.ok(appJs.includes('saveLearnedInferSec'));
  assert.ok(!appJs.includes('pocketVisualPct < 88'), 'app.js must not hard-stop progress at 88%');
  assert.ok(!appJs.includes('readEstimatedCutoutSec'), 'app.js must not call deleted readEstimatedCutoutSec');
  assert.ok(!appJs.includes('saveEstimatedCutoutSec'), 'app.js must not call deleted saveEstimatedCutoutSec');
  assert.ok(!appJs.includes('pocketRealTargetPct'), 'app.js must not reference deleted pocketRealTargetPct');
  assert.ok(appJs.includes('translate3d('));
  assert.ok(appJs.includes("window.addEventListener('pointermove'"));
  assert.ok(appJs.includes("window.addEventListener('touchmove'"));
  assert.ok(appJs.includes("classList.toggle('is-hidden-tab', state.nav !== 'home')"));
  assert.ok(appJs.includes('syncPocketVisibility();'));

  // Verify static assets exist and are non-empty
  for (const asset of [
    'public/assets/sample-upload.jpg',
    'public/assets/add/jacket.jpg',
    'public/assets/add/shirt.jpg',
    'public/assets/add/trousers.jpg',
    'public/assets/cutouts/mannequin-neutral.png',
    'public/assets/cutouts/mannequin-male.png',
    'public/assets/cutouts/mannequin-female.png',
  ]) {
    const info = await stat(path.join(root, asset));
    assert.ok(info.size > 10_000, `${asset} should exist and be non-empty`);
  }
});

test('server.js serves Cache-Control no-store for live HTML/CSS/JS updates', async () => {
  const srv = await read('server.js');
  assert.ok(srv.includes('no-store'));
});
