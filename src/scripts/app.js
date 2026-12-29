/**
 * FITLAB v2 — App-First Apple Liquid Glass Wardrobe & Outfit Lab Controller
 */

import { buildWadaIndex } from '../engine/wada-palettes.js';
import {
  SLOT_KEYS,
  generateOutfit,
  scoreOutfit,
  parseMoodPrompt,
  recordFeedback,
} from '../engine/stylist.js';
import { findNearestWadaColor, isNeutralColour, clamp, hexToLab, deltaE } from '../engine/color-math.js';
import { renderGarmentSVG } from '../engine/garments-svg.js';
import {
  removeBackgroundNeural,
  removeBackgroundLocal,
  warmupBgWorker,
  classifyGarmentCanvas,
  createOriginalThumb,
} from '../engine/bg-remover.js?v=4';
import {
  analyzeCutoutCanvas,
  GARMENT_CLASS_PROMPTS,
  MATERIAL_PROMPTS,
  PATTERN_PROMPTS,
  FIT_PROMPTS,
  mapAttributeScores,
  buildGarmentDescription,
  findMatchingWadaPalettes,
  computeVersatilityScore,
  syncGarmentNameWithShelf,
} from '../engine/garment-analyzer.js?v=4';
import { mountFitlabAnalyzer } from '../engine/fitlab-analyzer-card.js';
import { mountFitlabBootScreen } from '../engine/fitlab-boot-screen.js';
import { loadPersona, savePersona, clearPersona, DEFAULT_PERSONA } from '../engine/persona-store.js';
import { scanFacePhoto, scanFullBodyPhoto, estimateBodyStatsManual } from '../engine/body-scan.js';
import { composePersonalizedMannequin, getMannequinAssetUrl } from '../engine/mannequin-composer.js';
import { renderTryOnPreview } from '../engine/tryon-engine.js';
import { runAiVirtualTryOn, readHfToken } from '../engine/ai-tryon-client.js?v=3';
import { SEED_WARDROBE, SHELVES, LEGACY_SVG_IDS } from '../data/seed-wardrobe.js';

const STORAGE_KEY = 'fitlab_v2_state';
const ARC_LEN = 125.66;
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const state = {
  theme: 'light',
  nav: 'home',
  homeTab: 'wardrobe',
  labTab: 'canvas',
  wardrobe: [],
  fits: [],
  planner: {},
  learnedPrefs: { likedIds: {}, dislikedIds: {}, likedPairs: {} },
  collapsedShelves: {},

  // Lab freeform canvas state: [{ uid, itemId, x, y, scale, rotate, z, pinned }]
  canvasItems: [],
  selectedUid: null,
  layoutMode: 0, // 0: Flatlay Grid, 1: Vertical On-Body Stack, 2: Editorial Collage
  persona: structuredClone(DEFAULT_PERSONA),
  palette: null,
  occasion: 'casual',
  tempC: 16,
  moodKeywords: [],
  score: null,
  lockShuffle: false,
  findCat: 'all',
  findQuery: '',
  zCounter: 10,

  // Calendar state
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  calQuery: '',

  // World Wada explorer state
  wadaMood: 'all',
  wadaQuery: '',
  wadaLimit: 24,

  // AI Body & Face Scan modal state
  scanMode: 'face',
  scanHeightCm: 170,
  scanPending: null,
  scanBusy: false,
  scanToken: 0,

  // Try-On Studio modal state
  tryOnResult: null,
  tryOnViewAfter: true,
  tryOnMode: 'mannequin',

  // v6 Floating Pocket AI Analyser queue & window state (Home tab only, runs in BG)
  pickerShelf: null, // null => auto-detect shelf; shelf id => pinned from shelf '+' box
  analyzerQueue: [], // [{ id, img, dataUrl, preferredShelf }]
  analyzerRunning: false,
  analyzerTotalInBatch: 0,
  analyzerDoneInBatch: 0,
  pocketDismissed: false,
  pocketPos: null, // { left, top } px remembered across drags
  lastAddedItemId: null,
};

let wadaIndex = { colors: [], palettes: [] };

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2400);
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      theme: state.theme,
      wardrobe: state.wardrobe,
      fits: state.fits,
      planner: state.planner,
      learnedPrefs: state.learnedPrefs,
      layoutMode: state.layoutMode,
      occasion: state.occasion,
      tempC: state.tempC,
      canvasItems: state.canvasItems,
    }));
  } catch {
    // Graceful skip if localStorage quota fills with large photos
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw);
    if (s.theme === 'dark' || s.theme === 'light') state.theme = s.theme;
    if (Array.isArray(s.wardrobe) && s.wardrobe.length > 0) state.wardrobe = s.wardrobe;
    if (Array.isArray(s.fits)) state.fits = s.fits;
    if (s.planner && typeof s.planner === 'object') state.planner = s.planner;
    if (s.learnedPrefs) state.learnedPrefs = s.learnedPrefs;
    if (typeof s.layoutMode === 'number') state.layoutMode = s.layoutMode % 3;
    if (s.occasion) state.occasion = s.occasion;
    if (typeof s.tempC === 'number') state.tempC = s.tempC;
    if (Array.isArray(s.canvasItems)) state.canvasItems = s.canvasItems;
    return true;
  } catch {
    return false;
  }
}

let splashDismissed = false;

function dismissSplash() {
  if (splashDismissed) return;
  splashDismissed = true;
  const el = $('#app-splash');
  if (!el) return;
  el.classList.add('is-leaving');
  setTimeout(() => { el.hidden = true; }, 440);
}

function predecodeImages(urls, timeoutMs = 1800) {
  const unique = [...new Set((urls || []).filter(Boolean))];
  if (!unique.length) return Promise.resolve();
  const tasks = unique.map((src) => new Promise((resolve) => {
    const im = new Image();
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => { clearTimeout(timer); resolve(); };
    im.onload = () => {
      if (typeof im.decode === 'function') im.decode().then(done, done);
      else done();
    };
    im.onerror = done;
    im.src = src;
  }));
  return Promise.all(tasks);
}

function runLaunchSplash() {
  const splashEl = $('#app-splash');
  const slot = $('#fitlab-splash-card');
  if (!splashEl || !slot) {
    return { setTarget: () => {}, complete: () => Promise.resolve(), fail: () => {} };
  }

  // Apply saved theme immediately so dark-mode users never see a white flash
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.theme === 'dark' || parsed?.theme === 'light') {
        document.documentElement.dataset.theme = parsed.theme;
      }
    }
  } catch { /* ignore */ }

  const bootScreen = mountFitlabBootScreen(slot);
  bootScreen.setProgress(0);

  let rafId = 0;
  let visualPct = 0;
  let targetPct = 14;
  let bootComplete = false;
  let skipped = false;
  let finished = false;
  let resolveDone = null;
  const donePromise = new Promise((r) => { resolveDone = r; });
  const startMs = performance.now();
  const minVisualMs = 2800; // Calm ~2.8-3.5s fill so every pastel band rises cleanly without stalling

  const finishNow = () => {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(rafId);
    bootScreen.finish();
    dismissSplash();
    if (resolveDone) resolveDone();
  };

  // Tap anywhere on the boot screen to skip the animation right away
  splashEl.addEventListener('click', () => {
    skipped = true;
    if (bootComplete) finishNow();
  });

  const tick = (now) => {
    if (finished || splashDismissed || skipped) return;
    const elapsed = Math.max(0, now - startMs);
    if (visualPct < targetPct) {
      const gap = targetPct - visualPct;
      visualPct = Math.min(targetPct, visualPct + clamp(gap * 0.1, 0.45, 1.35));
    }
    const maxByClock = (elapsed / minVisualMs) * 100;
    const displayPct = Math.min(bootComplete ? 100 : 94, Math.min(visualPct, maxByClock));

    bootScreen.setProgress(displayPct);

    if (bootComplete && displayPct >= 99.5 && elapsed >= minVisualMs) {
      finished = true;
      bootScreen.finish();
      setTimeout(() => {
        dismissSplash();
        if (resolveDone) resolveDone();
      }, 340);
      return;
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  return {
    setTarget(pct) {
      targetPct = Math.max(targetPct, clamp(pct, 0, 99));
    },
    complete() {
      bootComplete = true;
      targetPct = 100;
      if (skipped) {
        finishNow();
        return Promise.resolve();
      }
      return donePromise;
    },
    fail() {
      finishNow();
    },
  };
}

async function init() {
  const splash = runLaunchSplash();
  try {
    // Stage 1 (0 -> 22%): Load Sanzo Wada 159 hues & 348 palettes index
    splash.setTarget(16);
    const res = await fetch('/src/data/wada-colors.json');
    const rawWada = await res.json();
    wadaIndex = buildWadaIndex(rawWada);
    splash.setTarget(24);

    // Stage 2 (24 -> 46%): Load IndexedDB persona, migrate closet, decode user garment cutouts
    state.persona = await loadPersona();
    state.scanHeightCm = state.persona.bodyStats?.heightCm || 170;

    const loaded = loadState();
    if (!loaded || state.wardrobe.length === 0) {
      state.wardrobe = structuredClone(SEED_WARDROBE);
    } else {
      // Auto-migrate v2/v3 -> v4+: strip all legacy starter IDs without touching user uploads
      const beforeLen = state.wardrobe.length;
      state.wardrobe = state.wardrobe.filter((g) => g && !LEGACY_SVG_IDS.has(g.id));
      state.canvasItems = state.canvasItems.filter((ci) => ci && !LEGACY_SVG_IDS.has(ci.itemId));
      state.fits = state.fits.map((f) => ({
        ...f,
        itemIds: (f.itemIds || []).filter((id) => !LEGACY_SVG_IDS.has(id)),
      })).filter((f) => f.itemIds.length > 0);
      for (const key of Object.keys(state.planner)) {
        const entry = state.planner[key];
        if (entry && Array.isArray(entry.itemIds)) {
          entry.itemIds = entry.itemIds.filter((id) => !LEGACY_SVG_IDS.has(id));
          if (entry.itemIds.length === 0) delete state.planner[key];
        }
      }
      const seenCanvasIds = new Set();
      const beforeCanvasLen = state.canvasItems.length;
      const validIds = new Set(state.wardrobe.map((g) => g.id));
      state.canvasItems = state.canvasItems.filter((ci) => {
        if (!ci || LEGACY_SVG_IDS.has(ci.itemId) || !validIds.has(ci.itemId)) return false;
        if (seenCanvasIds.has(ci.itemId)) return false;
        seenCanvasIds.add(ci.itemId);
        return true;
      });
      // Auto-fix mismatched auto-generated names & descriptions (e.g. "Black Jacket" in Bottoms -> "Black Pants")
      let renamedAny = false;
      for (const g of state.wardrobe) {
        if (!g || !g.shelf || !g.name) continue;
        const syncedName = syncGarmentNameWithShelf(g.name, g.shelf);
        if (syncedName && syncedName !== g.name) {
          g.name = syncedName;
          renamedAny = true;
        }
        if (g.description) {
          const syncedDesc = syncGarmentNameWithShelf(g.description, g.shelf);
          if (syncedDesc && syncedDesc !== g.description) {
            g.description = syncedDesc.toLowerCase();
            renamedAny = true;
          }
        }
      }
      if (state.wardrobe.length !== beforeLen || state.canvasItems.length !== beforeCanvasLen || renamedAny) {
        saveState();
      }
    }

    const garmentUrls = state.wardrobe
      .slice(0, 24)
      .map((g) => g.imageDataUrl || g.imageUrl)
      .filter(Boolean);
    await predecodeImages(garmentUrls, 1400);
    splash.setTarget(48);

    // Stage 3 (48 -> 66%): Pre-decode studio mannequins, sample photo & personalized avatar
    const studioUrls = [
      '/public/assets/cutouts/mannequin-neutral.png',
      '/public/assets/cutouts/mannequin-male.png',
      '/public/assets/cutouts/mannequin-female.png',
      '/public/assets/sample-upload.jpg',
      '/public/assets/add/jacket.jpg',
      '/public/assets/add/shirt.jpg',
      '/public/assets/add/trousers.jpg',
      state.persona?.composedMannequinUrl,
      state.persona?.fullBodyCutoutUrl,
    ];
    await predecodeImages(studioUrls, 1600);
    applyTheme(state.theme, false);
    updateAvatars();
    computeScoreFromCanvas();
    splash.setTarget(68);

    // Stage 4 (68 -> 84%): Bind events & pre-render ALL 5 views off-screen for zero-lag tab switches
    bindEvents();
    renderAll();
    initVerticalScrollRuler();
    positionDockTraveller();
    splash.setTarget(84);

    // Stage 5 (84 -> 96%): Pre-warm Web Worker, fonts (capped), and 2 compositor paint frames
    warmupBgWorker();
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready.catch(() => {}), sleep(650)]);
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    positionDockTraveller();
    updateVerticalScrollRuler();
    splash.setTarget(96);

    await splash.complete();
  } catch (err) {
    splash.fail();
    throw err;
  }
}

function applyTheme(theme, persist = true) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', theme === 'dark' ? '#16141D' : '#F7F2E7');
  }
  const btn = $('#you-theme-toggle');
  if (btn) btn.textContent = theme === 'dark' ? 'Light Mode' : 'Dark Mode';
  if (persist) saveState();
}

function getAvatarUrls() {
  const p = state.persona || DEFAULT_PERSONA;
  const baseMannequin = p.composedMannequinUrl || getMannequinAssetUrl(p.mannequinStyle);
  const figure = p.displayMode === 'persona' && p.fullBodyCutoutUrl
    ? p.fullBodyCutoutUrl
    : baseMannequin;
  const portrait = p.faceCutoutUrl || baseMannequin;
  return { portrait, cutout: figure, mannequin: baseMannequin };
}

function updateAvatars() {
  const { portrait, cutout, mannequin } = getAvatarUrls();
  if ($('#lab-avatar-img')) $('#lab-avatar-img').src = cutout;
  if ($('#you-avatar-img')) $('#you-avatar-img').src = portrait;
  if ($('#bnav-avatar-img')) $('#bnav-avatar-img').src = portrait;
  if ($('#you-mannequin-preview')) $('#you-mannequin-preview').src = mannequin;
}

/* ==========================================================================
   Navigation & Global Vertical Tailor-Ruler Scrollbar
   ========================================================================== */
let updateVerticalScrollRuler = () => {};

function getActiveScrollState() {
  const doc = document.documentElement;
  const body = document.body;
  const activeView = document.querySelector('.app-view.active');
  const candidates = [...new Set([
    document.scrollingElement,
    body,
    doc,
    activeView,
  ].filter(Boolean))];

  let active = null;
  let fallback = { el: document.scrollingElement || body || doc, y: 0, max: 0, viewH: window.innerHeight || 700 };
  for (const el of candidates) {
    const viewH = el === doc || el === body ? (el.clientHeight || window.innerHeight) : el.clientHeight;
    const max = Math.max(0, el.scrollHeight - viewH);
    if (max > fallback.max) fallback = { el, y: el.scrollTop || 0, max, viewH };
    if (max > 16 && el.scrollTop > 0) {
      if (!active || max > active.max) {
        active = { el, y: el.scrollTop, max, viewH };
      }
    }
  }
  if (active) return active;
  return {
    el: fallback.el,
    y: Math.max(0, window.scrollY || 0, doc.scrollTop || 0, body?.scrollTop || 0),
    max: fallback.max,
    viewH: fallback.viewH,
  };
}

function initVerticalScrollRuler() {
  const ruler = $('#vertical-scroll-ruler');
  const thumb = $('#vruler-thumb');
  if (!ruler || !thumb) return;

  let rafId = 0;
  let dragging = false;
  let dragPointerId = null;

  const paint = () => {
    rafId = 0;
    const st = getActiveScrollState();
    if (st.max <= 16) {
      ruler.hidden = true;
      ruler.setAttribute('aria-valuenow', '0');
      return;
    }
    ruler.hidden = false;
    const progress = clamp(st.y / st.max, 0, 1);
    const trackH = ruler.clientHeight || Math.max(120, window.innerHeight - 100);
    const thumbH = Math.round(clamp((st.viewH / Math.max(st.viewH + st.max, 1)) * trackH, 44, 96));
    const maxThumbY = Math.max(0, trackH - thumbH);

    thumb.style.height = `${thumbH}px`;
    thumb.style.transform = `translate3d(0, ${(progress * maxThumbY).toFixed(1)}px, 0)`;
    ruler.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  };

  updateVerticalScrollRuler = () => {
    if (!rafId) rafId = requestAnimationFrame(paint);
  };

  const scrollFromClientY = (clientY) => {
    const st = getActiveScrollState();
    if (!st.el || st.max <= 16) return;
    const rect = ruler.getBoundingClientRect();
    const thumbH = thumb.offsetHeight || 56;
    const usable = Math.max(1, rect.height - thumbH);
    const ratio = clamp((clientY - rect.top - thumbH / 2) / usable, 0, 1);
    const target = Math.round(ratio * st.max);
    if (st.el === document.documentElement || st.el === document.scrollingElement) {
      window.scrollTo(0, target);
    }
    st.el.scrollTop = target;
    paint();
  };

  if (!initVerticalScrollRuler._bound) {
    initVerticalScrollRuler._bound = true;
    document.addEventListener('scroll', () => updateVerticalScrollRuler(), { capture: true, passive: true });
    window.addEventListener('scroll', () => updateVerticalScrollRuler(), { passive: true });
    window.addEventListener('resize', () => updateVerticalScrollRuler(), { passive: true });

    ruler.addEventListener('pointerdown', (e) => {
      dragging = true;
      dragPointerId = e.pointerId;
      ruler.classList.add('is-dragging');
      e.preventDefault();
      try { ruler.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      scrollFromClientY(e.clientY);
    });
    ruler.addEventListener('pointermove', (e) => {
      if (!dragging || (dragPointerId != null && e.pointerId !== dragPointerId)) return;
      e.preventDefault();
      scrollFromClientY(e.clientY);
    });
    const endDrag = () => {
      dragging = false;
      dragPointerId = null;
      ruler.classList.remove('is-dragging');
    };
    ruler.addEventListener('pointerup', endDrag);
    ruler.addEventListener('pointercancel', endDrag);
  }
  paint();
}

function positionDockTraveller() {
  const nav = $('#bottom-nav');
  const dot = $('#dock-traveller');
  if (!nav || !dot) return;
  const active = nav.querySelector('.bnav-btn.active');
  if (!active || active.offsetWidth === 0) return;
  const navRect = nav.getBoundingClientRect();
  const btnRect = active.getBoundingClientRect();
  const dotW = dot.offsetWidth || 16;
  const x = btnRect.left - navRect.left - nav.clientLeft + (btnRect.width - dotW) / 2;
  dot.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
}

function setNav(nav) {
  state.nav = nav;
  $$('.app-view').forEach((v) => v.classList.toggle('active', v.id === `view-${nav}`));
  $$('.bnav-btn').forEach((b) => {
    const active = b.dataset.nav === nav;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  positionDockTraveller();

  if (nav !== 'lab') {
    const tray = $('#lab-tray');
    if (tray) tray.hidden = true;
  }
  if (nav === 'home') renderHome();
  if (nav === 'lab') {
    setLabTab(state.labTab);
    renderLabCanvas();
  }
  if (nav === 'calendar') renderCalendar();
  if (nav === 'world') renderWadaLibrary();
  if (nav === 'you') renderYou();
  syncPocketVisibility();
  updateVerticalScrollRuler();
  requestAnimationFrame(() => updateVerticalScrollRuler());
}

function setHomeTab(tab) {
  if (tab === 'lab') {
    setNav('lab');
    return;
  }
  state.homeTab = tab;
  $$('[data-home-tab]').forEach((b) => b.classList.toggle('active', b.dataset.homeTab === tab));
  $('#home-wardrobe').classList.toggle('active', tab === 'wardrobe');
  $('#home-fits').classList.toggle('active', tab === 'fits');
  if (tab === 'fits') renderFits();
  updateVerticalScrollRuler();
}

function setLabTab(tab) {
  state.labTab = tab;
  if (tab !== 'canvas') {
    const tray = $('#lab-tray');
    if (tray) tray.hidden = true;
  }
  $$('[data-lab-tab]').forEach((b) => b.classList.toggle('active', b.dataset.labTab === tab));
  $('#lab-sub-find').classList.toggle('active', tab === 'find');
  $('#lab-sub-canvas').classList.toggle('active', tab === 'canvas');
  $('#lab-sub-explore').classList.toggle('active', tab === 'explore');
  if (tab === 'find') renderLabFind();
  if (tab === 'explore') renderLabExplore();
}

function renderAll() {
  updateGlobalBadges();
  renderHome();
  renderFits();
  renderLabCanvas();
  renderLabFind();
  renderLabExplore();
  renderCalendar();
  renderWadaLibrary();
  renderYou();
}

function updateGlobalBadges() {
  const nItems = state.wardrobe.length;
  const nFits = state.fits.length;
  const nPlanned = Object.keys(state.planner).length;
  const tops = state.wardrobe.filter((g) => g.category === 'top').length;
  const bots = state.wardrobe.filter((g) => g.category === 'bottom').length;
  const shoes = state.wardrobe.filter((g) => g.category === 'footwear').length;
  const outers = state.wardrobe.filter((g) => g.category === 'outerwear').length;
  const combos = tops && bots ? tops * bots * Math.max(1, shoes) * (1 + Math.min(outers, 3)) : 0;

  $('#kpi-items').textContent = String(nItems);
  $('#kpi-outfits').textContent = String(nFits);
  $('#kpi-planned').textContent = String(nPlanned);
  $('#kpi-combos').textContent = String(combos);
  $('#bnav-count-items').textContent = String(nItems);
  $('#bnav-count-fits').textContent = String(nFits);
  $('#you-badge-items').textContent = String(nItems);
  $('#you-badge-planned').textContent = String(nPlanned);
}

/* ==========================================================================
   VIEW 1: HOME (Wardrobe 2-Column Shelves & Fits)
   ========================================================================== */
function renderHome() {
  updateGlobalBadges();
  const grid = $('#shelves-grid');
  grid.innerHTML = SHELVES.map((shelf, idx) => {
    const items = state.wardrobe.filter((g) => (g.shelf || guessShelf(g)) === shelf.id);
    const collapsed = Boolean(state.collapsedShelves[shelf.id]);
    const plusCount = items.length === 0 ? 2 : 1;
    const plusBoxes = Array.from({ length: plusCount }, () => `
      <button type="button" class="shelf-empty-box" data-add-shelf="${shelf.id}" aria-label="Add photo to ${esc(shelf.label)}">+</button>
    `).join('');
    return `
      <div class="shelf" data-shelf-id="${shelf.id}" data-shelf-idx="${idx % 4}">
        <div class="shelf-head">
          <span class="shelf-title">${esc(shelf.label)}</span>
          <button type="button" class="shelf-minus" data-toggle-shelf="${shelf.id}" aria-label="Toggle ${esc(shelf.label)}">${collapsed ? '+' : '−'}</button>
        </div>
        ${collapsed ? '' : `
          <div class="shelf-items">
            ${items.map((item, i) => `
              <button type="button" class="shelf-cutout-btn ${state.justAddedItemId === item.id ? 'is-just-added' : ''}" data-inspect-item="${esc(item.id)}" title="${esc(item.name)}" style="--drop-delay:${Math.min(i * 65, 390)}ms;--sway-delay:-${(i * 1.1).toFixed(1)}s">
                ${renderGarmentSVG(item, 68)}
              </button>`).join('')}
            ${plusBoxes}
          </div>
        `}
      </div>`;
  }).join('');

  grid.querySelectorAll('[data-toggle-shelf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleShelf;
      state.collapsedShelves[id] = !state.collapsedShelves[id];
      renderHome();
    });
  });
  grid.querySelectorAll('[data-add-shelf]').forEach((btn) => {
    btn.addEventListener('click', () => openAddPicker(btn.dataset.addShelf));
  });
  grid.querySelectorAll('[data-inspect-item]').forEach((btn) => {
    btn.addEventListener('click', () => openItemSheet(btn.dataset.inspectItem));
  });
  updateVerticalScrollRuler();
}

function guessShelf(g) {
  if (g.category === 'outerwear') return 'jackets';
  if (g.category === 'top') return 'tops';
  if (g.category === 'bottom') return 'bottoms';
  if (g.category === 'footwear') return 'shoes';
  if (g.shape === 'bag') return 'bags';
  if (g.shape === 'belt') return 'belts';
  if (g.shape === 'scarf') return 'neckwear';
  if (g.shape === 'sunglasses') return 'eyewear';
  return 'bags';
}

function renderFits() {
  const grid = $('#fits-grid');
  if (state.fits.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:48px 16px;color:var(--ink-muted)">No saved fits yet. Open the <strong>Lab</strong>, style a look, and hit Save!</div>`;
    return;
  }
  grid.innerHTML = state.fits.map((fit) => {
    const items = (fit.itemIds || []).map((id) => state.wardrobe.find((g) => g.id === id)).filter(Boolean);
    return `
      <article class="fit-card">
        <div class="fit-mini-collage">${items.slice(0, 4).map((it) => renderGarmentSVG(it, 60)).join('')}</div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <strong style="font-size:0.86rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(fit.title)}</strong>
          <span style="font-family:var(--font-mono);font-size:0.78rem;font-weight:800;color:var(--accent-deep)">${(fit.score || 8).toFixed(1)}</span>
        </div>
        <div class="muted-sm">${fit.createdAt} · ${esc(fit.occasion || 'casual')}</div>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn-glass-pill" style="flex:1;padding:6px 10px" data-load-fit="${fit.id}">Open</button>
          <button type="button" class="btn-glass-pill danger-text" style="padding:6px 10px" data-del-fit="${fit.id}" aria-label="Delete fit">×</button>
        </div>
      </article>`;
  }).join('');

  grid.querySelectorAll('[data-load-fit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = state.fits.find((x) => x.id === btn.dataset.loadFit);
      if (!f) return;
      state.canvasItems = (f.itemIds || []).map((id, idx) => ({
        uid: `ci-${Date.now()}-${idx}`,
        itemId: id,
        x: 50,
        y: 50,
        scale: 1,
        rotate: 0,
        z: 10 + idx,
        pinned: false,
      }));
      autoArrangeCanvas();
      setNav('lab');
      setLabTab('canvas');
      showToast(`Loaded "${f.title}"`);
    });
  });
  grid.querySelectorAll('[data-del-fit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.fits = state.fits.filter((x) => x.id !== btn.dataset.delFit);
      saveState();
      updateGlobalBadges();
      renderFits();
    });
  });
}

/* ==========================================================================
   VIEW 2: LAB — Full-Screen Freeform Drag-and-Drop Outfit Canvas
   ========================================================================== */
function getSlotsFromCanvas() {
  const slots = { outerwear: null, top: null, bottom: null, footwear: null, accessory: null };
  for (const ci of state.canvasItems) {
    const g = state.wardrobe.find((w) => w.id === ci.itemId);
    if (g && !slots[g.category]) {
      slots[g.category] = g;
    }
  }
  return slots;
}

function computeScoreFromCanvas() {
  const slots = getSlotsFromCanvas();
  const hasAny = SLOT_KEYS.some((k) => Boolean(slots[k]));
  if (!hasAny) {
    state.score = null;
    updateHarmonyGauge();
    return;
  }
  state.score = scoreOutfit({
    slots,
    palette: state.palette,
    tempC: state.tempC,
    occasion: state.occasion,
    learnedPrefs: state.learnedPrefs,
    moodKeywords: state.moodKeywords,
  });
  updateHarmonyGauge();
}

function updateHarmonyGauge() {
  const valEl = $('#lab-score-val');
  const arcEl = $('#harmony-arc-progress');
  const swatchBar = $('#lab-swatch-bar');
  if (!valEl || !arcEl) return;

  if (!state.score) {
    valEl.textContent = '--';
    arcEl.style.strokeDashoffset = String(ARC_LEN);
  } else {
    valEl.textContent = state.score.total.toFixed(1);
    arcEl.style.strokeDashoffset = String(ARC_LEN * (1 - state.score.total / 10));
  }

  const swatches = state.palette
    ? state.palette.swatches.map((s) => s.hex)
    : state.canvasItems
        .map((ci) => state.wardrobe.find((w) => w.id === ci.itemId)?.hex)
        .filter(Boolean)
        .slice(0, 4);
  swatchBar.innerHTML = swatches.length
    ? swatches.map((h) => `<span style="background:${h}"></span>`).join('')
    : '<span style="background:rgba(160,156,190,0.22)"></span><span style="background:rgba(160,156,190,0.14)"></span>';
}

function autoArrangeCanvas() {
  const slots = state.canvasItems.map((ci) => ({
    ci,
    item: state.wardrobe.find((w) => w.id === ci.itemId),
  })).filter((x) => x.item);

  const layoutPresets = [
    // 0: Flatlay Grid (magazine balanced)
    {
      outerwear: { x: 34, y: 31, scale: 1.08, rotate: -3 },
      top: { x: 58, y: 29, scale: 1.02, rotate: 2 },
      bottom: { x: 46, y: 60, scale: 1.12, rotate: -1 },
      footwear: { x: 64, y: 78, scale: 0.78, rotate: 4 },
      accessory: { x: 26, y: 70, scale: 0.72, rotate: -5 },
    },
    // 1: Vertical On-Body Stack
    {
      outerwear: { x: 38, y: 34, scale: 1.08, rotate: 0 },
      top: { x: 56, y: 34, scale: 1.02, rotate: 0 },
      bottom: { x: 49, y: 61, scale: 1.1, rotate: 0 },
      footwear: { x: 49, y: 81, scale: 0.82, rotate: 0 },
      accessory: { x: 74, y: 50, scale: 0.72, rotate: 0 },
    },
    // 2: Editorial Collage
    {
      outerwear: { x: 62, y: 32, scale: 1.16, rotate: 6 },
      top: { x: 36, y: 38, scale: 1.0, rotate: -5 },
      bottom: { x: 50, y: 64, scale: 1.14, rotate: 3 },
      footwear: { x: 32, y: 78, scale: 0.82, rotate: -8 },
      accessory: { x: 72, y: 66, scale: 0.78, rotate: 9 },
    },
  ];
  const presets = layoutPresets[state.layoutMode % 3];
  const used = {};
  slots.forEach(({ ci, item }, idx) => {
    const base = presets[item.category] || { x: 50, y: 50, scale: 0.85, rotate: 0 };
    const bump = (used[item.category] || 0) * 10;
    used[item.category] = (used[item.category] || 0) + 1;
    ci.x = clamp(base.x + bump, 18, 82);
    ci.y = clamp(base.y + (state.layoutMode === 1 ? 0 : (idx % 2) * 3), 18, 82);
    ci.scale = base.scale;
    ci.rotate = base.rotate;
  });
}

function shuffleLabOutfit(openTryOnAfter = false) {
  if (state.wardrobe.length === 0) {
    showToast('Add a clothing photo first (+)');
    openAddPicker(null);
    return;
  }
  const locked = {};
  for (const ci of state.canvasItems) {
    if (ci.pinned || state.lockShuffle) {
      const g = state.wardrobe.find((w) => w.id === ci.itemId);
      if (g) locked[g.category] = g;
    }
  }
  const result = generateOutfit({
    wardrobe: state.wardrobe,
    lockedSlots: locked,
    palette: state.palette,
    tempC: state.tempC,
    occasion: state.occasion,
    learnedPrefs: state.learnedPrefs,
    moodKeywords: state.moodKeywords,
  });

  state.canvasItems = SLOT_KEYS
    .map((k, idx) => {
      const g = result.slots[k];
      if (!g) return null;
      return {
        uid: `ci-${Date.now()}-${idx}`,
        itemId: g.id,
        x: 50,
        y: 50,
        scale: 1,
        rotate: 0,
        z: 10 + idx,
        pinned: Boolean(locked[k]),
      };
    })
    .filter(Boolean);

  autoArrangeCanvas();
  state.selectedUid = null;
  state.score = result.score;
  saveState();
  renderLabCanvas();
  showToast(`${result.score.verdict} · ${result.score.total.toFixed(1)}/10`);
  if (openTryOnAfter) {
    setTimeout(() => openTryOnModal(), 240);
  }
}

function renderLabTray() {
  const strip = $('#lab-tray-strip');
  if (!strip) return;
  if (state.wardrobe.length === 0) {
    strip.innerHTML = `<button type="button" id="tray-add-first" title="Add photo" style="width:100%;flex:1;gap:6px;font-weight:700;color:var(--accent-deep)"><span>+</span><span>Add your first photo</span></button>`;
    $('#tray-add-first')?.addEventListener('click', () => {
      const tray = $('#lab-tray');
      if (tray) tray.hidden = true;
      openAddPicker(null);
    });
    return;
  }
  const onCanvasIds = new Set(state.canvasItems.map((ci) => ci.itemId));
  strip.innerHTML = state.wardrobe.map((g) => `
    <button type="button" class="${onCanvasIds.has(g.id) ? 'is-on-canvas' : ''}" data-tray-id="${esc(g.id)}" title="${esc(g.name)}" aria-pressed="${onCanvasIds.has(g.id) ? 'true' : 'false'}">${renderGarmentSVG(g, 62)}</button>`).join('');
  strip.querySelectorAll('[data-tray-id]').forEach((b) => {
    b.addEventListener('click', () => {
      addItemToCanvas(b.dataset.trayId, { toggle: true });
    });
  });
}

function addItemToCanvas(itemId, { toggle = false } = {}) {
  const item = state.wardrobe.find((w) => w.id === itemId);
  if (!item) return;

  // NEVER clone duplicates on the Lab canvas
  const existing = state.canvasItems.find((ci) => ci.itemId === itemId);
  if (existing) {
    if (toggle) {
      state.canvasItems = state.canvasItems.filter((ci) => ci.itemId !== itemId);
      if (state.selectedUid === existing.uid) state.selectedUid = null;
      saveState();
      renderLabCanvas();
      showToast(`Removed ${item.name} from Lab`);
    } else {
      existing.z = ++state.zCounter;
      state.selectedUid = existing.uid;
      saveState();
      renderLabCanvas();
      setLabTab('canvas');
      showToast(`${item.name} is already on Lab`);
    }
    return;
  }

  const uid = `ci-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  const offset = (state.canvasItems.length % 5) * 6;
  state.canvasItems.push({
    uid,
    itemId,
    x: clamp(46 + offset, 22, 76),
    y: clamp(44 + offset, 22, 72),
    scale: item.category === 'bottom' || item.category === 'outerwear' ? 1.05 : 0.92,
    rotate: 0,
    z: ++state.zCounter,
    pinned: false,
  });
  state.selectedUid = uid;
  saveState();
  renderLabCanvas();
  setLabTab('canvas');
  showToast(`Added ${item.name} to Lab`);
}

function swapCanvasItem(uid) {
  const ci = state.canvasItems.find((x) => x.uid === uid);
  if (!ci) return;
  const curItem = state.wardrobe.find((w) => w.id === ci.itemId);
  if (!curItem) return;
  const onCanvasOthers = new Set(
    state.canvasItems.filter((x) => x.uid !== uid).map((x) => x.itemId),
  );
  const sameCat = state.wardrobe.filter((w) => w.category === curItem.category);
  const candidates = sameCat.filter((w) => w.id === curItem.id || !onCanvasOthers.has(w.id));
  if (candidates.length <= 1) {
    showToast(`Add another ${curItem.category} piece to swap`);
    return;
  }
  const idx = candidates.findIndex((w) => w.id === curItem.id);
  const nextItem = candidates[(idx + 1) % candidates.length];
  ci.itemId = nextItem.id;
  ci.z = ++state.zCounter;
  state.selectedUid = uid;
  saveState();
  renderLabCanvas();
  showToast(`Swapped to ${nextItem.name}`);
}

function renderLabCanvas() {
  const layer = $('#lab-items-layer');
  const stage = $('#lab-canvas-stage');
  const anchor = $('#lab-avatar-anchor');
  const pill = $('#lab-mannequin-pill');
  const mode = state.persona?.displayMode || 'mannequin';

  $('#lab-empty-hint').classList.toggle('hidden', state.canvasItems.length > 0);
  anchor.classList.toggle('hidden-model', mode === 'hidden');
  anchor.classList.toggle('has-outfit', state.canvasItems.length > 0);
  if (pill) {
    pill.textContent = mode === 'persona' && state.persona?.fullBodyCutoutUrl
      ? (state.canvasItems.length ? 'Try On Me' : 'My Body')
      : (state.canvasItems.length ? 'Try On ✦' : 'Try On');
  }
  $('#lab-btn-lock').style.background = state.lockShuffle ? 'var(--accent)' : '';
  $('#lab-btn-lock').style.color = state.lockShuffle ? '#fff' : '';
  updateAvatars();

  const stageW = stage.clientWidth || 380;
  const stageH = stage.clientHeight || 560;

  layer.innerHTML = state.canvasItems.map((ci) => {
    const item = state.wardrobe.find((w) => w.id === ci.itemId);
    if (!item) return '';
    const baseSize = Math.round(Math.min(stageW, stageH) * 0.34);
    const pxW = clamp(baseSize, 118, 190);
    const left = (ci.x / 100) * stageW;
    const top = (ci.y / 100) * stageH;
    const selected = state.selectedUid === ci.uid;
    return `
      <div class="canvas-item ${selected ? 'selected' : ''}" data-uid="${ci.uid}"
           style="width:${pxW}px;height:${Math.round(pxW * 1.15)}px;z-index:${ci.z};
                  transform:translate(${left - pxW / 2}px, ${top - (pxW * 1.15) / 2}px) rotate(${ci.rotate}deg) scale(${ci.scale});">
        <div class="item-toolbar" role="toolbar" aria-label="Garment controls">
          <button type="button" data-ci-act="shrink" title="Smaller" aria-label="Smaller"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button>
          <button type="button" data-ci-act="grow" title="Larger" aria-label="Larger"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
          <span class="item-tb-sep" aria-hidden="true"></span>
          <button type="button" data-ci-act="rot" title="Rotate" aria-label="Rotate"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg></button>
          <button type="button" data-ci-act="swap" title="Swap piece" aria-label="Swap piece"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/></svg></button>
          <button type="button" data-ci-act="pin" class="${ci.pinned ? 'pinned' : ''}" title="${ci.pinned ? 'Unpin' : 'Pin on shuffle'}" aria-label="${ci.pinned ? 'Unpin' : 'Pin on shuffle'}" aria-pressed="${ci.pinned ? 'true' : 'false'}"><svg width="13" height="13" viewBox="0 0 24 24" fill="${ci.pinned ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg></button>
          <span class="item-tb-sep" aria-hidden="true"></span>
          <button type="button" data-ci-act="del" title="Delete piece" aria-label="Delete piece"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        </div>
        ${renderGarmentSVG(item, pxW)}
      </div>`;
  }).join('');

  layer.querySelectorAll('.canvas-item').forEach((el) => bindCanvasDrag(el, stage));
  computeScoreFromCanvas();
  const tray = $('#lab-tray');
  if (tray && !tray.hidden) renderLabTray();
}

function bindCanvasDrag(el, stage) {
  const uid = el.dataset.uid;
  el.querySelectorAll('[data-ci-act]').forEach((btn) => {
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ci = state.canvasItems.find((x) => x.uid === uid);
      if (!ci) return;
      const act = btn.dataset.ciAct;
      if (act === 'shrink') ci.scale = clamp(ci.scale - 0.12, 0.5, 1.85);
      if (act === 'grow') ci.scale = clamp(ci.scale + 0.12, 0.5, 1.85);
      if (act === 'rot') ci.rotate = (ci.rotate + 12) % 360;
      if (act === 'swap') { swapCanvasItem(uid); return; }
      if (act === 'pin') {
        ci.pinned = !ci.pinned;
        showToast(ci.pinned ? 'Piece pinned on shuffle' : 'Piece unpinned');
      }
      if (act === 'del') {
        const item = state.wardrobe.find((w) => w.id === ci.itemId);
        state.canvasItems = state.canvasItems.filter((x) => x.uid !== uid);
        state.selectedUid = null;
        showToast(item ? `Removed ${item.name}` : 'Removed from Lab');
      }
      saveState();
      renderLabCanvas();
    });
  });

  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.item-toolbar')) return;
    const ci = state.canvasItems.find((x) => x.uid === uid);
    if (!ci) return;
    state.selectedUid = uid;
    ci.z = ++state.zCounter;
    el.classList.add('selected', 'dragging');
    el.style.zIndex = String(ci.z);
    try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }

    const rect = stage.getBoundingClientRect();
    const trash = $('#lab-trash-zone');
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = ci.x;
    const origY = ci.y;
    let moved = false;

    const cleanup = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.classList.remove('dragging');
      trash.classList.remove('hot');
    };

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.hypot(dx, dy) > 4) moved = true;
      ci.x = clamp(origX + (dx / rect.width) * 100, 6, 94);
      ci.y = clamp(origY + (dy / rect.height) * 100, 8, 92);
      const pxW = el.offsetWidth;
      const pxH = el.offsetHeight;
      el.style.transform = `translate(${(ci.x / 100) * rect.width - pxW / 2}px, ${(ci.y / 100) * rect.height - pxH / 2}px) rotate(${ci.rotate}deg) scale(${ci.scale})`;

      const tRect = trash.getBoundingClientRect();
      const overTrash = ev.clientX >= tRect.left - 14 && ev.clientX <= tRect.right + 14 && ev.clientY >= tRect.top - 14 && ev.clientY <= tRect.bottom + 14;
      trash.classList.toggle('hot', overTrash);
    };

    const onUp = (ev) => {
      try { el.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
      const tRect = trash.getBoundingClientRect();
      const overTrash = ev.type === 'pointerup' && ev.clientX >= tRect.left - 14 && ev.clientX <= tRect.right + 14 && ev.clientY >= tRect.top - 14 && ev.clientY <= tRect.bottom + 14;
      cleanup();
      if (overTrash) {
        state.canvasItems = state.canvasItems.filter((x) => x.uid !== uid);
        state.selectedUid = null;
        showToast('Removed from canvas');
      } else if (!moved) {
        state.selectedUid = uid;
      }
      saveState();
      renderLabCanvas();
    };

    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  });
}

function renderLabFind() {
  const q = state.findQuery.trim().toLowerCase();
  const list = state.wardrobe.filter((g) => {
    if (state.findCat !== 'all' && g.category !== state.findCat) return false;
    if (q && !`${g.name} ${g.wadaName || ''} ${g.category}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const grid = $('#lab-find-grid');
  if (list.length === 0) {
    grid.innerHTML = `
      <div style="grid-column:1/-1;text-align:center;padding:42px 16px;color:var(--ink-muted)">
        <p style="margin:0 0 12px">${state.wardrobe.length === 0 ? 'Your closet is ready — upload your first clothing photo.' : 'No matching pieces found.'}</p>
        <button type="button" class="btn-glass-pill" id="find-add-first">+ Add photo</button>
      </div>`;
    $('#find-add-first')?.addEventListener('click', () => openAddPicker(null));
    return;
  }
  grid.innerHTML = list.map((g) => `
    <button type="button" class="find-card" data-drop-id="${esc(g.id)}">
      <div class="find-card-img">${renderGarmentSVG(g, 74)}</div>
      <strong>${esc(g.name)}</strong>
    </button>`).join('');
  grid.querySelectorAll('[data-drop-id]').forEach((btn) => {
    btn.addEventListener('click', () => addItemToCanvas(btn.dataset.dropId));
  });
}

function renderLabExplore() {
  const grid = $('#lab-explore-palettes');
  grid.innerHTML = wadaIndex.palettes.slice(0, 18).map((p) => `
    <article class="wada-card">
      <div class="wada-swatches">${p.swatches.map((s) => `<span style="background:${s.hex}" title="${esc(s.name)}"></span>`).join('')}</div>
      <strong style="font-size:0.84rem">${esc(p.name)}</strong>
      <span class="muted-sm">${p.size}-colour · ${p.mood}</span>
      <button type="button" class="btn-glass-pill" data-apply-wada="${p.id}">Style in Lab</button>
    </article>`).join('');
  grid.querySelectorAll('[data-apply-wada]').forEach((btn) => {
    btn.addEventListener('click', () => applyPalette(Number(btn.dataset.applyWada)));
  });
}

function applyPalette(id) {
  state.palette = wadaIndex.palettes.find((p) => p.id === id) || null;
  setNav('lab');
  setLabTab('canvas');
  shuffleLabOutfit();
}

function saveCurrentCanvasFit() {
  if (state.canvasItems.length === 0) {
    showToast('Drop items or tap ✦ first');
    return;
  }
  const fit = {
    id: `fit-${Date.now()}`,
    createdAt: new Date().toISOString().slice(0, 10),
    title: state.palette ? state.palette.name : `${state.occasion[0].toUpperCase() + state.occasion.slice(1)} Fit`,
    occasion: state.occasion,
    score: state.score?.total || 8.4,
    itemIds: state.canvasItems.map((ci) => ci.itemId),
  };
  state.fits.unshift(fit);
  saveState();
  updateGlobalBadges();
  showToast('Saved Fit to Lookbook');
}

/* ==========================================================================
   VIEW 3: CALENDAR — Full-Month Sky-Glass Planner
   ========================================================================== */
function renderCalendar() {
  $('#cal-year-btn').textContent = String(state.calYear);
  $('#cal-month-title').textContent = MONTH_NAMES[state.calMonth];

  const first = new Date(state.calYear, state.calMonth, 1);
  const startDay = first.getDay();
  const daysInMonth = new Date(state.calYear, state.calMonth + 1, 0).getDate();
  const prevMonthDays = new Date(state.calYear, state.calMonth, 0).getDate();

  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  const q = state.calQuery.trim().toLowerCase();
  const cells = [];

  // Leading previous-month days
  for (let i = startDay - 1; i >= 0; i--) {
    cells.push(`<div class="cal-cell other-month"><span class="cal-day-num">${prevMonthDays - i}</span></div>`);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${state.calYear}-${String(state.calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const entry = state.planner[key];
    const matchesQuery = !q || (entry && entry.title.toLowerCase().includes(q));
    const shownEntry = matchesQuery ? entry : null;
    const thumbs = shownEntry
      ? (shownEntry.itemIds || []).slice(0, 4).map((id) => {
          const g = state.wardrobe.find((w) => w.id === id);
          return g ? renderGarmentSVG(g, 24) : '';
        }).join('')
      : '';

    const isToday = key === todayKey;
    const dayRot = (((d % 3) - 1) * 1.4).toFixed(1);
    cells.push(`
      <button type="button" class="cal-cell ${isToday ? 'today' : ''} ${shownEntry ? 'has-fit' : ''}" data-cal-day="${key}" style="--day-rot:${dayRot}deg">
        <span class="cal-day-num">${d}</span>
        ${isToday ? '<svg class="cal-chalk-ring" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M52 4 C86 2 98 30 96 54 C94 90 62 99 40 96 C10 92 2 62 5 40 C8 14 32 2 66 7"/></svg>' : ''}
        ${shownEntry ? `<div class="cal-cell-mini">${thumbs}</div><span class="cal-score-dot">${(shownEntry.score || 8).toFixed(1)}</span>` : ''}
      </button>`);
  }

  const grid = $('#cal-grid');
  grid.innerHTML = cells.join('');
  grid.querySelectorAll('[data-cal-day]').forEach((btn) => {
    btn.addEventListener('click', () => openDaySheet(btn.dataset.calDay));
  });
  updateVerticalScrollRuler();
}

function assignLookToDay(dateKey) {
  if (state.canvasItems.length === 0) {
    shuffleLabOutfit();
  }
  if (state.canvasItems.length === 0) return;
  const itemIds = state.canvasItems.map((ci) => ci.itemId);
  state.planner[dateKey] = {
    title: state.palette ? state.palette.name : `${state.occasion[0].toUpperCase() + state.occasion.slice(1)} Look`,
    score: state.score?.total || 8.5,
    itemIds,
  };
  itemIds.forEach((id) => {
    const g = state.wardrobe.find((w) => w.id === id);
    if (g) g.wears = (g.wears || 0) + 1;
  });
  saveState();
  updateGlobalBadges();
  renderCalendar();
  showToast(`Planned look for ${dateKey}`);
}

/* ==========================================================================
   VIEW 4: WORLD (All 348 Sanzo Wada Palettes)
   ========================================================================== */
function renderWadaLibrary() {
  const q = state.wadaQuery.trim().toLowerCase();
  const list = wadaIndex.palettes.filter((p) => {
    if (['2', '3', '4'].includes(state.wadaMood) && p.size !== Number(state.wadaMood)) return false;
    if (!['all', '2', '3', '4'].includes(state.wadaMood) && p.mood !== state.wadaMood) return false;
    if (q) {
      const hay = `${p.name} ${p.swatches.map((s) => `${s.name} ${s.hex}`).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const shown = list.slice(0, state.wadaLimit);
  const el = $('#wada-library');
  el.innerHTML = shown.map((p) => `
    <article class="wada-card">
      <div class="wada-swatches">${p.swatches.map((s) => `<span style="background:${s.hex}" title="${esc(s.name)}"></span>`).join('')}</div>
      <strong style="font-size:0.84rem">${esc(p.name)}</strong>
      <span class="muted-sm">#${p.id} · ${p.size} colours · ${p.mood}</span>
      <button type="button" class="btn-glass-pill" data-world-pal="${p.id}">Style in Lab</button>
    </article>`).join('');
  $('#wada-load-more').hidden = shown.length >= list.length;
  $('#wada-load-more').textContent = `Show more (${list.length - shown.length} left)`;
  el.querySelectorAll('[data-world-pal]').forEach((btn) => {
    btn.addEventListener('click', () => applyPalette(Number(btn.dataset.worldPal)));
  });
  updateVerticalScrollRuler();
}

/* ==========================================================================
   VIEW 5: YOU
   ========================================================================== */
function renderYou() {
  const nItems = state.wardrobe.length;
  const nFits = state.fits.length;
  const totalWears = state.wardrobe.reduce((s, g) => s + (g.wears || 0), 0);
  const totalCost = state.wardrobe.reduce((s, g) => s + (g.cost || 0), 0);
  const cpw = totalWears ? (totalCost / totalWears).toFixed(2) : '0.00';
  const likes = Object.values(state.learnedPrefs.likedIds || {}).reduce((s, n) => s + n, 0);

  $('#you-stat-items').textContent = String(nItems);
  $('#you-stat-fits').textContent = String(nFits);
  $('#you-stat-cpw').textContent = `$${cpw}`;
  $('#you-stat-likes').textContent = String(likes);

  const p = state.persona || DEFAULT_PERSONA;
  const st = p.bodyStats || DEFAULT_PERSONA.bodyStats;
  updateAvatars();
  $$('[data-mannequin-style]').forEach((b) => b.classList.toggle('active', b.dataset.mannequinStyle === p.mannequinStyle));
  if ($('#stat-height')) $('#stat-height').textContent = `${st.heightCm} cm`;
  if ($('#stat-weight')) $('#stat-weight').textContent = `${st.weightMinKg}–${st.weightMaxKg} kg`;
  if ($('#stat-build')) $('#stat-build').textContent = st.buildType || 'Balanced';
  if ($('#stat-swh')) $('#stat-swh').textContent = `${st.shoulderCm}/${st.waistCm}/${st.hipCm}`;
  if ($('#you-scan-status')) {
    const parts = [];
    if (p.faceCutoutUrl) parts.push('Face');
    if (p.leftHandCutoutUrl || p.rightHandCutoutUrl) parts.push('Hands');
    if (p.leftFootCutoutUrl || p.rightFootCutoutUrl) parts.push('Feet');
    if (!parts.length && p.fullBodyCutoutUrl) parts.push('Full-Body Persona');
    $('#you-scan-status').textContent = parts.length
      ? `Saved: ${parts.join(' · ')} (${st.engine === 'mediapipe-pose+ormbg' ? 'AI Pose 33' : 'Calibrated'})`
      : 'Default studio mannequin (tap Scan to add your face, hands & feet)';
  }
  updateVerticalScrollRuler();
}

/* ==========================================================================
   v11 QUICK ADD PICKER, HONEST REAL-TIME ETA & SLOW ONE-BY-ONE RAIL
   ========================================================================== */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INFER_SEC_KEY = 'fitlab_infer_sec';
let flCard = null;
let pocketDoneTimer = null;
let pocketTickTimer = null;
let pocketVisualPct = 0;
let pocketTargetPct = 14;
let pocketStartedAt = 0;
let pocketStage = 'read';
let pocketStageStartedAt = 0;
let pocketInferStartedAt = 0;
let pocketInferStartPct = 48;
let pocketInferBudgetSec = 16.0;
let pocketDlStartedAt = 0;
let pocketDlLoaded = 0;
let pocketDlTotal = 0;
let pocketModelWarm = false;
let pocketRecalibrate = false;
let bannerHideTimer = null;

function readLearnedInferSec() {
  try {
    const v = Number(localStorage.getItem(INFER_SEC_KEY));
    if (Number.isFinite(v) && v >= 5 && v <= 45) return v;
  } catch { /* ignore */ }
  return 16.0; // Conservative mobile default so countdown does not finish early on first run
}

function saveLearnedInferSec(sec) {
  if (!Number.isFinite(sec) || sec < 3 || sec > 60) return;
  try {
    const prev = readLearnedInferSec();
    const blended = clamp(prev * 0.35 + sec * 0.65, 5, 45);
    localStorage.setItem(INFER_SEC_KEY, blended.toFixed(1));
  } catch { /* ignore */ }
}

function getStageCaption(stage) {
  switch (stage) {
    case 'download': return 'Preparing cutout studio…';
    case 'compile': return 'Warming up smart lens…';
    case 'infer': return 'Removing background…';
    case 'refine': return 'Polishing garment edges…';
    case 'save': return 'Reading colour & saving…';
    default: return 'Reading garment photo…';
  }
}

function getAnalyzerCard() {
  if (!flCard) {
    const mountEl = $('#fitlab-analyzer');
    if (mountEl) {
      flCard = mountFitlabAnalyzer(mountEl, { name: 'Fitlab' });
    }
  }
  return flCard;
}

function computeHonestProgressAndEta() {
  const now = Date.now();
  const stageElapsed = Math.max(0, (now - pocketStageStartedAt) / 1000);
  let targetPct = pocketTargetPct;
  let remainingSec = pocketInferBudgetSec;
  let recalibrate = pocketRecalibrate;
  let label = getStageCaption(pocketStage);
  pocketRecalibrate = false;

  if (pocketStage === 'download') {
    if (pocketDlTotal > 0 && pocketDlLoaded > 0 && pocketDlStartedAt > 0) {
      const dlElapsed = Math.max(0.25, (now - pocketDlStartedAt) / 1000);
      const speedBps = pocketDlLoaded / dlElapsed;
      const dlRem = speedBps > 1 ? (pocketDlTotal - pocketDlLoaded) / speedBps : 12;
      remainingSec = clamp(dlRem + 2.0 + pocketInferBudgetSec, 3, 90);
      recalibrate = true; // Allow ETA to reflect true mobile network speed
    } else {
      remainingSec = Math.max(8, 12 + pocketInferBudgetSec - stageElapsed);
    }
    targetPct = Math.max(pocketTargetPct, Math.min(42, 6 + stageElapsed * 1.1));
  } else if (pocketStage === 'compile') {
    targetPct = Math.min(48, 44 + stageElapsed * 1.5);
    remainingSec = Math.max(2, pocketInferBudgetSec + Math.max(0.4, 2.0 - stageElapsed));
  } else if (pocketStage === 'infer') {
    const inferElapsed = Math.max(0, (now - pocketInferStartedAt) / 1000);
    const budget = Math.max(pocketInferBudgetSec, 6);
    const u = inferElapsed / budget;
    if (u <= 1) {
      // Smoothly spans startPct -> 90% in exact proportion to real expected inference duration
      targetPct = pocketInferStartPct + (90 - pocketInferStartPct) * (1 - Math.pow(1 - u, 1.35));
      remainingSec = Math.max(1.2, budget - inferElapsed);
    } else {
      // NEVER hard-stops at 88%! Asymptotically keeps advancing past 90 -> 97.5%
      const extra = u - 1;
      targetPct = 90 + 7.5 * (1 - Math.exp(-extra * 0.65));
      label = 'Finishing cutout…';
      // Smooth asymptotic countdown with no sawtooth bounce or stuck 1.1s stall
      remainingSec = clamp((budget * 0.25 + 1.0) * Math.exp(-extra * 0.55), 0.9, 6.0);
    }
  } else if (pocketStage === 'refine') {
    targetPct = 94;
    remainingSec = Math.max(0.8, 1.8 - stageElapsed);
  } else if (pocketStage === 'save') {
    targetPct = 97;
    remainingSec = 0.6;
  } else {
    targetPct = 14;
    remainingSec = pocketModelWarm ? pocketInferBudgetSec : pocketInferBudgetSec + 10;
  }

  return { targetPct: clamp(targetPct, 0, 97.5), remainingSec, recalibrate, label };
}

function startPocketProgress(photoUrl = null) {
  stopPocketProgress();
  const now = Date.now();
  pocketStartedAt = now;
  pocketStage = 'read';
  pocketStageStartedAt = now;
  pocketInferStartedAt = 0;
  pocketInferBudgetSec = readLearnedInferSec();
  pocketInferStartPct = pocketModelWarm ? 24 : 48;
  pocketDlStartedAt = 0;
  pocketDlLoaded = 0;
  pocketDlTotal = 0;
  pocketVisualPct = 0;
  pocketTargetPct = 14;
  pocketRecalibrate = true;

  const initialEta = pocketModelWarm ? pocketInferBudgetSec : pocketInferBudgetSec + 8;
  const card = getAnalyzerCard();
  if (card) card.start(photoUrl, { expectedSec: initialEta });

  // Rate-limited 60ms ticker: keeps bar, garments & countdown continuously alive — NEVER freezes!
  pocketTickTimer = setInterval(() => {
    const c = getAnalyzerCard();
    if (!c || c.isDone()) return;
    const { targetPct, remainingSec, recalibrate, label } = computeHonestProgressAndEta();
    if (pocketVisualPct < targetPct) {
      const gap = targetPct - pocketVisualPct;
      // Calm human pace: guarantees each dress hangs cleanly one after another (~1.1s+ spacing)
      const step = clamp(gap * 0.085, 0.08, 0.85);
      pocketVisualPct = Math.min(targetPct, pocketVisualPct + step);
    } else if (pocketVisualPct < 97.5 && pocketStage === 'infer') {
      pocketVisualPct = Math.min(97.5, pocketVisualPct + 0.05);
    }
    c.setProgress(pocketVisualPct, {
      label,
      remainingSec,
      recalibrate,
    });
  }, 60);
}

function stopPocketProgress() {
  clearInterval(pocketTickTimer);
  pocketTickTimer = null;
}

async function glidePocketToFinish(card, finalLabel) {
  stopPocketProgress();
  pocketStage = 'save';
  while (pocketVisualPct < 99.4) {
    const rem = 100 - pocketVisualPct;
    const step = clamp(rem * 0.14, 0.8, 1.3);
    pocketVisualPct = Math.min(99.6, pocketVisualPct + step);
    const remSec = Math.max(0.1, ((100 - pocketVisualPct) / 100) * 3.5);
    if (card) card.setProgress(pocketVisualPct, { label: finalLabel, remainingSec: remSec });
    await sleep(45);
  }
  pocketVisualPct = 100;
}

function openAddPicker(defaultShelf = null) {
  state.pickerShelf = defaultShelf;
  const shelfObj = defaultShelf ? SHELVES.find((s) => s.id === defaultShelf) : null;
  $('#picker-title').textContent = shelfObj ? `Add to ${shelfObj.label}` : 'Add to closet';
  $('#add-picker-modal').hidden = false;
}

function closeAddPicker() {
  $('#add-picker-modal').hidden = true;
}

function applyPocketTransform(x, y, dragging = false) {
  const pocket = $('#ai-pocket');
  if (!pocket) return;
  const scale = dragging ? ' scale(1.035)' : '';
  pocket.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)${scale}`;
}

function getDefaultPocketPos() {
  const w = 216;
  return { x: Math.max(8, window.innerWidth - w - 12), y: 110 };
}

function clampAndApplyPocketPos(x, y, dragging = false) {
  const pocket = $('#ai-pocket');
  if (!pocket) return;
  const w = pocket.offsetWidth || 216;
  const h = pocket.offsetHeight || 280;
  const maxX = Math.max(8, window.innerWidth - w - 8);
  const maxY = Math.max(8, window.innerHeight - h - 84);
  const cx = clamp(x, 8, maxX);
  const cy = clamp(y, 8, maxY);
  applyPocketTransform(cx, cy, dragging);
  state.pocketPos = { x: Math.round(cx), y: Math.round(cy) };
}

function syncPocketVisibility() {
  const pocket = $('#ai-pocket');
  if (!pocket) return;
  const isShowingDone = Boolean(flCard && flCard.isDone()) && pocket.dataset.showingDone === '1';
  const shouldShow = (state.analyzerRunning || isShowingDone) && !state.pocketDismissed;
  pocket.hidden = !shouldShow;
  pocket.classList.toggle('is-hidden-tab', state.nav !== 'home');
  if (shouldShow && state.nav === 'home') {
    const pos = state.pocketPos && typeof state.pocketPos.x === 'number'
      ? state.pocketPos
      : getDefaultPocketPos();
    clampAndApplyPocketPos(pos.x, pos.y, false);
  }
}

function updatePocketQueueBadge() {
  const badge = $('#pocket-queue-badge');
  if (!badge) return;
  if (state.analyzerTotalInBatch > 1) {
    const idx = Math.min(state.analyzerDoneInBatch + 1, state.analyzerTotalInBatch);
    badge.textContent = `${idx}/${state.analyzerTotalInBatch}`;
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

function showDoneBanner(item, shelf) {
  const banner = $('#ai-done-banner');
  if (!banner) return;
  clearTimeout(bannerHideTimer);
  $('#done-banner-img').src = item.imageDataUrl || '';
  $('#done-banner-title').textContent = `Added to ${shelf.label}`;
  $('#done-banner-dot').style.background = item.hex;
  $('#done-banner-meta').textContent = item.name;
  state.lastAddedItemId = item.id;
  banner.hidden = false;
  void banner.offsetWidth;
  banner.classList.add('show');
  bannerHideTimer = setTimeout(() => hideDoneBanner(), 5200);
}

function hideDoneBanner() {
  const banner = $('#ai-done-banner');
  if (!banner) return;
  clearTimeout(bannerHideTimer);
  banner.classList.remove('show');
  setTimeout(() => {
    if (!banner.classList.contains('show')) banner.hidden = true;
  }, 420);
}

function enqueueAnalysisJob(img, dataUrl, preferredShelf = null, sourceLabel = 'Gallery') {
  state.pocketDismissed = false;
  clearTimeout(pocketDoneTimer);
  state.analyzerQueue.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    img,
    dataUrl,
    preferredShelf,
    sourceLabel,
  });
  if (!state.analyzerRunning) {
    state.analyzerTotalInBatch = state.analyzerQueue.length;
    state.analyzerDoneInBatch = 0;
  } else {
    state.analyzerTotalInBatch += 1;
  }
  updatePocketQueueBadge();
  processAnalyzerQueue();
}

function enqueueAnalysisFiles(fileList, sourceLabel = 'Gallery') {
  const files = [...(fileList || [])].filter((f) => f && f.type.startsWith('image/'));
  if (!files.length) return;
  const preferredShelf = state.pickerShelf;
  closeAddPicker();
  files.forEach((file) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const img = new Image();
      img.onload = () => enqueueAnalysisJob(img, dataUrl, preferredShelf, sourceLabel);
      img.onerror = () => showToast('Could not read that photo');
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function enqueueAnalysisUrl(url, preferredShelf = null, sourceLabel = 'Sample') {
  closeAddPicker();
  const img = new Image();
  img.onload = () => enqueueAnalysisJob(img, url, preferredShelf, sourceLabel);
  img.onerror = () => showToast('Could not load sample shirt photo');
  img.src = url;
}

async function processAnalyzerQueue() {
  if (state.analyzerRunning) return;
  const job = state.analyzerQueue.shift();
  if (!job) {
    state.analyzerTotalInBatch = 0;
    state.analyzerDoneInBatch = 0;
    updatePocketQueueBadge();
    syncPocketVisibility();
    return;
  }

  state.analyzerRunning = true;
  clearTimeout(pocketDoneTimer);
  const pocket = $('#ai-pocket');
  if (pocket) pocket.dataset.showingDone = '0';

  const card = getAnalyzerCard();
  updatePocketQueueBadge();
  startPocketProgress(job.dataUrl);
  syncPocketVisibility();

  const originalThumbUrl = createOriginalThumb(job.img, 240)
    || createOriginalThumb(job.img, 160)
    || (typeof job.dataUrl === 'string' && job.dataUrl.startsWith('data:image/') && job.dataUrl.length < 250_000
      ? job.dataUrl
      : null);

  let cutoutResult = null;
  try {
    cutoutResult = await removeBackgroundNeural(job.img, (_stageMsg, pct, meta) => {
      const now = Date.now();
      const stage = meta?.stage;
      if (stage === 'download') {
        if (pocketStage !== 'download') {
          pocketStage = 'download';
          pocketStageStartedAt = now;
        }
        if (!pocketDlStartedAt) pocketDlStartedAt = now;
        if (Number(meta.loaded) > 0) pocketDlLoaded = Number(meta.loaded);
        if (Number(meta.total) > 0) pocketDlTotal = Number(meta.total);
        pocketTargetPct = Math.max(pocketTargetPct, clamp((Number(pct) || 0.06) * 100, 6, 42));
        pocketRecalibrate = true;
      } else if (stage === 'compile') {
        if (pocketStage !== 'compile') {
          pocketStage = 'compile';
          pocketStageStartedAt = now;
        }
        pocketTargetPct = Math.max(pocketTargetPct, 46);
      } else if (stage === 'infer') {
        if (pocketStage !== 'infer') {
          pocketStage = 'infer';
          pocketStageStartedAt = now;
          pocketInferStartedAt = now;
          pocketModelWarm = Boolean(meta.warm);
          pocketInferStartPct = Math.max(pocketVisualPct, pocketModelWarm ? 24 : 48);
          pocketRecalibrate = true;
        }
      } else if (stage === 'refine') {
        if (pocketStage !== 'refine') {
          pocketStage = 'refine';
          pocketStageStartedAt = now;
        }
        pocketTargetPct = Math.max(pocketTargetPct, 90);
      } else if (typeof pct === 'number') {
        // Main-thread fallback progress mapping (no byte telemetry)
        if (pct < 0.8) {
          if (pocketStage !== 'download') {
            pocketStage = 'download';
            pocketStageStartedAt = now;
          }
          pocketTargetPct = Math.max(pocketTargetPct, clamp(6 + pct * 45, 6, 42));
        } else if (pct < 0.88) {
          if (pocketStage !== 'compile') {
            pocketStage = 'compile';
            pocketStageStartedAt = now;
          }
          pocketTargetPct = Math.max(pocketTargetPct, 46);
        } else if (pocketStage !== 'infer') {
          pocketStage = 'infer';
          pocketStageStartedAt = now;
          pocketInferStartedAt = now;
          pocketInferStartPct = Math.max(pocketVisualPct, 48);
        }
      }
    });
    if (cutoutResult && cutoutResult.engine === 'ai-ormbg') {
      pocketModelWarm = Boolean(cutoutResult.warm);
      if (pocketInferStartedAt > 0) {
        saveLearnedInferSec((Date.now() - pocketInferStartedAt) / 1000);
      }
    }
  } catch (err) {
    console.warn('Primary cutout unavailable, switching to local cutout:', err);
    pocketStage = 'refine';
    pocketStageStartedAt = Date.now();
    pocketTargetPct = Math.max(pocketTargetPct, 90);
    cutoutResult = removeBackgroundLocal(job.img, { tolerance: 14, feather: 1 });
  }

  // On-device AI garment recognition (type -> Home shelf, plus material, pattern, fit)
  pocketStage = 'save';
  pocketStageStartedAt = Date.now();
  pocketTargetPct = Math.max(pocketTargetPct, 93);

  let aiTypeScores = null;
  let aiMaterial = 'Cotton';
  let aiPattern = null;
  let aiFit = 'Regular';
  try {
    const clfRes = await classifyGarmentCanvas(cutoutResult.workCanvas, {
      type: GARMENT_CLASS_PROMPTS.map((p) => p.label),
      material: MATERIAL_PROMPTS.map((p) => p.label),
      pattern: PATTERN_PROMPTS.map((p) => p.label),
      fit: FIT_PROMPTS.map((p) => p.label),
    });
    const groups = clfRes?.groups;
    if (groups) {
      if (!job.preferredShelf && Array.isArray(groups.type)) {
        aiTypeScores = groups.type;
      }
      aiMaterial = mapAttributeScores(groups.material, MATERIAL_PROMPTS, 'Cotton', 0.16);
      aiPattern = mapAttributeScores(groups.pattern, PATTERN_PROMPTS, null, 0.24);
      aiFit = mapAttributeScores(groups.fit, FIT_PROMPTS, 'Regular', 0.22);
    }
  } catch {
    // Graceful fallback to silhouette + luminance analysis below
  }

  const analysis = analyzeCutoutCanvas(cutoutResult.workCanvas, {
    preferredShelf: job.preferredShelf,
    aiTypeScores,
    dominantHex: cutoutResult.dominantHex,
    wadaColors: wadaIndex.colors,
  });

  const finalPattern = aiPattern || analysis.pattern || 'Solid';
  const shelf = SHELVES.find((s) => s.id === analysis.shelf) || SHELVES[1];
  const labelWord = analysis.labelWord || analysis.name.split(/\s+/).slice(-1)[0] || shelf.label;
  const description = buildGarmentDescription({
    wadaName: analysis.wadaName,
    material: aiMaterial,
    fit: aiFit,
    pattern: finalPattern,
    labelWord,
  });

  const item = {
    id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: analysis.name,
    category: analysis.category,
    shelf: shelf.id,
    shape: analysis.shape,
    hex: analysis.hex,
    wadaName: analysis.wadaName,
    pattern: finalPattern,
    material: aiMaterial,
    fit: aiFit,
    size: '',
    description,
    owned: true,
    source: job.sourceLabel || 'Gallery',
    warmth: analysis.warmth,
    cost: 0,
    wears: 0,
    occasions: analysis.occasions,
    seasons: analysis.seasons,
    brand: 'My Closet',
    imageDataUrl: cutoutResult.dataUrl,
    originalThumbUrl: originalThumbUrl || null,
  };

  // Finish hanging any remaining garments smoothly one-by-one while counting down to 0.0s
  await glidePocketToFinish(card, `Added to ${shelf.label}`);

  // Always expand the destination Home shelf and pulse the newly landed garment
  state.collapsedShelves[shelf.id] = false;
  state.justAddedItemId = item.id;
  state.wardrobe.unshift(item);
  state.analyzerDoneInBatch += 1;
  saveState();
  updateGlobalBadges();
  renderHome();
  if (state.nav === 'lab' && state.labTab === 'find') renderLabFind();
  if (state.nav === 'you') renderYou();
  setTimeout(() => {
    if (state.justAddedItemId === item.id) {
      state.justAddedItemId = null;
      const el = document.querySelector(`.shelf-cutout-btn[data-inspect-item="${item.id}"]`);
      if (el) el.classList.remove('is-just-added');
    }
  }, 3200);

  // Reveal transparent cutout + 5th hanging Bag + 0.0s Ready!
  if (pocket) pocket.dataset.showingDone = '1';
  if (card) card.finish(cutoutResult.dataUrl, `Added to ${shelf.label}`);
  state.analyzerRunning = false;
  syncPocketVisibility();

  // Notify across ALL tabs with top in-app banner
  showDoneBanner(item, shelf);

  const hasMore = state.analyzerQueue.length > 0;
  pocketDoneTimer = setTimeout(() => {
    if (pocket && !state.analyzerRunning) pocket.dataset.showingDone = '0';
    if (hasMore) {
      processAnalyzerQueue();
    } else {
      state.analyzerTotalInBatch = 0;
      state.analyzerDoneInBatch = 0;
      updatePocketQueueBadge();
      syncPocketVisibility();
    }
  }, state.nav === 'home' && !state.pocketDismissed ? (hasMore ? 1100 : 1900) : 120);
}

/* ==========================================================================
   INFO SHEETS (Score Breakdown, Prompt, Palettes, Day Sheet, Item Sheet)
   ========================================================================== */
let infoCloseTimer = 0;

function closeInfoModal(onClosed = null) {
  const modal = $('#info-modal');
  const card = $('#info-modal-card');
  if (!modal) { if (onClosed) onClosed(); return; }
  clearTimeout(infoCloseTimer);
  modal.hidden = true;
  modal.dataset.mode = '';
  modal.dataset.state = '';
  if (card) card.dataset.state = '';
  if (onClosed) onClosed();
}

function openInfoModal(title, html) {
  clearTimeout(infoCloseTimer);
  const modal = $('#info-modal');
  const card = $('#info-modal-card');
  if (modal) {
    modal.dataset.mode = '';
    modal.dataset.state = '';
  }
  if (card) {
    card.classList.remove('is-item-detail');
    card.dataset.state = '';
  }
  $('#info-modal-title').textContent = title;
  $('#info-modal-body').innerHTML = html;
  modal.hidden = false;
}

function openScoreSheet() {
  if (!state.score) {
    openInfoModal('Harmony Score', `<p class="muted-sm">Add items to your Lab canvas or tap <strong>✦</strong> to generate an outfit and inspect its transparent score.</p><button type="button" class="btn-primary-pill" id="sheet-gen-btn" style="margin-top:10px;width:100%">Style an Outfit Now</button>`);
    $('#sheet-gen-btn').addEventListener('click', () => { $('#info-modal').hidden = true; shuffleLabOutfit(); });
    return;
  }
  const s = state.score;
  const rows = [
    ['Colour Harmony', s.breakdown.colour, s.notes.colour],
    ['Coverage', s.breakdown.coverage, s.notes.coverage],
    ['Outer Layer & Temp', s.breakdown.weather, s.notes.weather],
    ['Occasion Fit', s.breakdown.occasion, s.notes.occasion],
    ['Taste Learning', s.breakdown.taste, s.notes.taste],
  ];
  openInfoModal(`${s.total.toFixed(1)} / 10 · ${s.verdict}`, `
    ${rows.map(([l, v, n]) => `
      <div class="bd-row">
        <div class="bd-top"><span>${l}</span><span style="font-family:var(--font-mono)">${v.toFixed(1)}</span></div>
        <div class="bd-track"><div class="bd-fill" style="width:${v * 10}%"></div></div>
        <div class="bd-note">${esc(n)}</div>
      </div>`).join('')}
    <div style="display:flex;gap:8px;margin-top:14px">
      <button type="button" class="btn-glass-pill" style="flex:1" id="sheet-like">👍 Love this</button>
      <button type="button" class="btn-glass-pill" style="flex:1" id="sheet-skip">👎 Skip vibe</button>
    </div>`);

  $('#sheet-like').addEventListener('click', () => {
    state.learnedPrefs = recordFeedback(state.learnedPrefs, getSlotsFromCanvas(), 1);
    saveState();
    computeScoreFromCanvas();
    openScoreSheet();
    showToast('FITLAB boosted this pairing!');
  });
  $('#sheet-skip').addEventListener('click', () => {
    state.learnedPrefs = recordFeedback(state.learnedPrefs, getSlotsFromCanvas(), -1);
    saveState();
    $('#info-modal').hidden = true;
    shuffleLabOutfit();
  });
}

function openPromptSheet() {
  const occasions = ['casual', 'office', 'date', 'evening', 'weekend', 'travel'];
  openInfoModal('Ask AI Stylist', `
    <div class="sheet-form">
      <label class="field-label">Mood / Vibe
        <input type="text" id="sheet-mood" placeholder="e.g. rainy coffee walk, smart office dinner…" />
      </label>
      <div class="field-label">Occasion
        <input type="hidden" id="sheet-occ" value="${esc(state.occasion)}" />
        <div class="id-edit-chips" role="group" aria-label="Occasion">
          ${occasions.map((o) => `<button type="button" class="id-edit-chip${o === state.occasion ? ' is-active' : ''}" data-sheet-occ="${o}" aria-pressed="${o === state.occasion ? 'true' : 'false'}">${o[0].toUpperCase() + o.slice(1)}</button>`).join('')}
        </div>
      </div>
      <label class="field-label">Weather Temperature (<span id="sheet-temp-lbl">${state.tempC}°C</span>)
        <input type="range" id="sheet-temp" min="-5" max="35" value="${state.tempC}" style="accent-color:var(--accent)" />
      </label>
      <button type="button" class="btn-primary-pill" id="sheet-style-go">✦ Style Outfit on Canvas</button>
    </div>`);

  $('#info-modal-body').querySelectorAll('[data-sheet-occ]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hiddenInput = $('#sheet-occ');
      if (hiddenInput) hiddenInput.value = btn.dataset.sheetOcc;
      $('#info-modal-body').querySelectorAll('[data-sheet-occ]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });
  $('#sheet-temp').addEventListener('input', (e) => {
    $('#sheet-temp-lbl').textContent = `${e.target.value}°C`;
  });
  $('#sheet-style-go').addEventListener('click', () => {
    const mood = $('#sheet-mood').value.trim();
    const parsed = parseMoodPrompt(mood);
    state.moodKeywords = parsed.keywords;
    state.occasion = parsed.occasion || $('#sheet-occ').value;
    state.tempC = parsed.tempC != null ? parsed.tempC : Number($('#sheet-temp').value);
    $('#info-modal').hidden = true;
    shuffleLabOutfit();
  });
}

function openQuickPaletteSheet() {
  openInfoModal('Pick a Sanzo Wada Palette', `
    <div class="palette-grid" style="max-height:58dvh;overflow-y:auto">
      ${wadaIndex.palettes.slice(0, 36).map((p) => `
        <button type="button" class="wada-card" style="text-align:left;cursor:pointer" data-sheet-pal="${p.id}">
          <div class="wada-swatches">${p.swatches.map((s) => `<span style="background:${s.hex}"></span>`).join('')}</div>
          <strong style="font-size:0.8rem">${esc(p.name)}</strong>
        </button>`).join('')}
    </div>
    <button type="button" class="btn-glass-pill" style="width:100%;margin-top:10px" id="sheet-auto-pal">Use Auto Wada Harmony</button>`);
  $('#info-modal-body').querySelectorAll('[data-sheet-pal]').forEach((b) => {
    b.addEventListener('click', () => {
      $('#info-modal').hidden = true;
      applyPalette(Number(b.dataset.sheetPal));
    });
  });
  $('#sheet-auto-pal').addEventListener('click', () => {
    state.palette = null;
    $('#info-modal').hidden = true;
    shuffleLabOutfit();
  });
}

function openDaySheet(dateKey) {
  const entry = state.planner[dateKey];
  openInfoModal(`Plan · ${dateKey}`, `
    ${entry ? `
      <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;padding:12px;border-radius:16px;background:var(--surface-tile);margin-bottom:12px">
        ${(entry.itemIds || []).map((id) => {
          const g = state.wardrobe.find((w) => w.id === id);
          return g ? `<div style="width:64px;height:78px">${renderGarmentSVG(g, 64)}</div>` : '';
        }).join('')}
      </div>
      <div style="text-align:center;margin-bottom:12px"><strong>${esc(entry.title)}</strong> · ${entry.score.toFixed(1)}/10</div>
      <div style="display:flex;gap:8px">
        <button type="button" class="btn-primary-pill" style="flex:1" id="day-open-lab">Open in Lab</button>
        <button type="button" class="btn-glass-pill danger-text" id="day-clear">Clear Day</button>
      </div>
    ` : `
      <p class="muted-sm" style="margin-bottom:14px">Nothing planned yet for ${dateKey}.</p>
      <button type="button" class="btn-primary-pill" style="width:100%;margin-bottom:8px" id="day-assign-lab">Assign Current Lab Look</button>
    `}
    ${state.fits.length ? `
      <div style="margin-top:14px"><strong style="font-size:0.8rem">Or pick a saved Fit:</strong>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px">
          ${state.fits.slice(0, 4).map((f) => `<button type="button" class="btn-glass-pill" style="text-align:left" data-day-fit="${f.id}">${esc(f.title)} (${f.score.toFixed(1)})</button>`).join('')}
        </div>
      </div>` : ''}
  `);
  if ($('#day-assign-lab')) {
    $('#day-assign-lab').addEventListener('click', () => {
      assignLookToDay(dateKey);
      $('#info-modal').hidden = true;
    });
  }
  if ($('#day-clear')) {
    $('#day-clear').addEventListener('click', () => {
      delete state.planner[dateKey];
      saveState();
      updateGlobalBadges();
      renderCalendar();
      $('#info-modal').hidden = true;
    });
  }
  if ($('#day-open-lab')) {
    $('#day-open-lab').addEventListener('click', () => {
      state.canvasItems = (entry.itemIds || []).map((id, idx) => ({
        uid: `ci-${Date.now()}-${idx}`, itemId: id, x: 50, y: 50, scale: 1, rotate: 0, z: 10 + idx, pinned: false,
      }));
      autoArrangeCanvas();
      $('#info-modal').hidden = true;
      setNav('lab');
      setLabTab('canvas');
    });
  }
  $('#info-modal-body').querySelectorAll('[data-day-fit]').forEach((b) => {
    b.addEventListener('click', () => {
      const f = state.fits.find((x) => x.id === b.dataset.dayFit);
      if (!f) return;
      state.planner[dateKey] = { title: f.title, score: f.score, itemIds: f.itemIds };
      saveState();
      updateGlobalBadges();
      renderCalendar();
      $('#info-modal').hidden = true;
      showToast(`Scheduled "${f.title}"`);
    });
  });
}

function toDisplayTitle(str) {
  return String(str || '').replace(/(^|[\s\-/(])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
}

function openItemSheet(itemId) {
  const item = state.wardrobe.find((w) => w.id === itemId);
  if (!item) return;
  clearTimeout(infoCloseTimer);
  const currentShelf = SHELVES.find((s) => s.id === (item.shelf || guessShelf(item))) || SHELVES[1];
  const material = item.material || 'Cotton';
  const fit = item.fit || 'Regular';
  const pattern = item.pattern || 'Solid';
  const size = item.size || '';
  const owned = item.owned !== false;
  const source = item.source || 'Gallery';
  const displayName = toDisplayTitle(item.name);
  const displayColorName = toDisplayTitle(item.wadaName || item.hex);
  const baseWord = item.name.split(/\s+/).slice(-1)[0] || currentShelf.label;
  const description = item.description || buildGarmentDescription({
    wadaName: item.wadaName || 'classic',
    material,
    fit,
    pattern,
    labelWord: baseWord,
  });
  const matchedPalettes = findMatchingWadaPalettes(item.hex, wadaIndex.palettes, 4);
  const vScore = computeVersatilityScore(item, state.wardrobe);
  const gaugeOffset = (125.66 * (1 - clamp(vScore, 0, 10) / 10)).toFixed(2);
  const hasBefore = Boolean(item.originalThumbUrl);
  let showingBefore = false;
  let selectedPalId = null;
  let confirmDelete = false;
  let deleteTimer = 0;

  const cutoutMarkup = item.imageDataUrl
    ? `<img id="item-hero-img" src="${item.imageDataUrl}" alt="${esc(displayName)}" class="id-hero-img" />`
    : `<div id="item-hero-img" class="id-hero-svg">${renderGarmentSVG(item, 150)}</div>`;

  const pairColorOf = (pal) => {
    const swatches = pal.swatches || [];
    const targetLab = hexToLab(item.hex || '#18181b');
    let best = swatches[0] || { hex: '#a3a597', name: pal.name || 'pair' };
    let maxD = -1;
    for (const sw of swatches) {
      if (!sw?.hex) continue;
      const d = deltaE(targetLab, hexToLab(sw.hex));
      if (d > maxD) {
        maxD = d;
        best = sw;
      }
    }
    return best;
  };

  const checkMiniSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const chevronSvg = '<svg class="id-select-chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

  const modal = $('#info-modal');
  const card = $('#info-modal-card');
  if (modal) {
    modal.dataset.mode = 'item-detail';
    modal.dataset.state = '';
  }
  if (card) {
    card.classList.add('is-item-detail');
    card.dataset.state = '';
  }
  $('#info-modal-title').textContent = displayName;
  $('#info-modal-body').innerHTML = `
    <div class="id-content">
      <div class="id-card-head">
        <h2 class="id-title">${esc(displayName)}</h2>
        <div class="id-head-actions">
          <button type="button" class="id-icon-btn id-glass-chip id-press" id="item-edit-toggle" aria-label="Edit item" title="Edit details">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
          <button type="button" class="id-icon-btn id-close-btn id-glass-chip id-press" id="item-detail-close" aria-label="Close">
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
        </div>
      </div>

      <div class="id-main-grid">
        <div class="id-hero-col">
          <div class="id-halo-soft" aria-hidden="true"></div>
          <button type="button" class="id-hero-stage" id="item-hero-toggle" aria-label="${hasBefore ? 'Tap to compare original photo' : esc(displayName)}" title="${hasBefore ? 'Tap to toggle original photo' : ''}">
            ${cutoutMarkup}
            ${hasBefore ? `<span class="id-compare-pill" id="item-compare-pill" hidden>Original</span>` : ''}
          </button>
        </div>

        <div class="id-meta-col">
          <div class="id-meta-row id-cat-row">
            <span class="id-meta-k">Category:</span>
            <div class="id-glass-select-wrap">
              <button type="button" id="item-inline-shelf" class="id-inline-select id-glass-chip" aria-haspopup="listbox" aria-expanded="false" aria-controls="item-shelf-menu">
                <span class="id-select-label">${esc(currentShelf.label)}</span>
                ${chevronSvg}
              </button>
              <div id="item-shelf-menu" class="id-glass-menu" role="listbox" aria-label="Choose category" hidden>
                ${SHELVES.map((s) => {
                  const active = s.id === currentShelf.id;
                  return `<button type="button" role="option" aria-selected="${active ? 'true' : 'false'}" class="id-glass-option${active ? ' is-selected' : ''}" data-pick-shelf="${s.id}">
                    <span>${esc(s.label)}</span>
                    ${active ? `<span class="id-opt-check">${checkMiniSvg}</span>` : ''}
                  </button>`;
                }).join('')}
              </div>
            </div>
          </div>

          <div class="id-color-row">
            <span class="id-color-pill" style="background:${item.hex}"></span>
            <span class="id-color-name">${esc(displayColorName)}</span>
          </div>

          ${matchedPalettes.length ? `
            <div>
              <div class="id-pal-row">
                ${matchedPalettes.map((pal) => {
                  const pair = pairColorOf(pal);
                  const pairName = pair.name || pal.name || 'this shade';
                  return `
                    <button type="button" class="id-pal-chip" data-item-pal="${pal.id}" data-pair-name="${esc(pairName)}" aria-pressed="false" title="Pair with ${esc(pairName)}" aria-label="Pair with ${esc(pairName)}">
                      <span style="background:${pair.hex}"></span>
                      <span style="background:${item.hex}"></span>
                    </button>`;
                }).join('')}
              </div>
              <p class="id-pal-hint" id="item-pal-hint" aria-live="polite">Tap a pair to preview</p>
            </div>` : ''}

          <div class="id-meta-row"><span class="id-meta-k">Material:</span><span class="id-meta-v">${esc(material)}</span></div>
          <div class="id-meta-row"><span class="id-meta-k">Fit:</span><span class="id-meta-v">${esc(fit)}</span></div>
          <div class="id-meta-row"><span class="id-meta-k">Pattern:</span><span class="id-meta-v">${esc(pattern)}</span></div>
          ${size ? `<div class="id-meta-row"><span class="id-meta-k">Size:</span><span class="id-meta-v">${esc(size)}</span></div>` : ''}
          <div class="id-desc-block">
            <span class="id-meta-k">Description:</span>
            <p class="id-desc-text">${esc(description)}</p>
          </div>
          <div class="id-meta-row">
            <span class="id-meta-k">Owned:</span>
            <button type="button" class="id-owned-btn id-press" id="item-owned-toggle" aria-pressed="${owned ? 'true' : 'false'}" aria-label="Owned: ${owned ? 'Yes' : 'No'}">${owned ? 'Yes' : 'No'}</button>
          </div>
          <div class="id-meta-row"><span class="id-meta-k">Source:</span><span class="id-meta-v">${esc(source)}</span></div>
        </div>
      </div>

      <form id="item-edit-form" class="id-edit-form" hidden>
        <input type="text" id="item-edit-name" value="${esc(item.name)}" placeholder="Item name" />
        <div class="id-edit-group">
          <span class="id-edit-label">Category</span>
          <input type="hidden" id="item-edit-shelf" value="${esc(currentShelf.id)}" />
          <div class="id-edit-chips" role="group" aria-label="Category">
            ${SHELVES.map((s) => `<button type="button" class="id-edit-chip${s.id === currentShelf.id ? ' is-active' : ''}" data-edit-shelf="${s.id}" aria-pressed="${s.id === currentShelf.id ? 'true' : 'false'}">${esc(s.label)}</button>`).join('')}
          </div>
        </div>
        <div class="id-edit-group">
          <span class="id-edit-label">Fit</span>
          <input type="hidden" id="item-edit-fit" value="${esc(fit)}" />
          <div class="id-edit-chips" role="group" aria-label="Fit">
            ${['Slim', 'Regular', 'Relaxed', 'Oversized', 'Tailored'].map((f) => `<button type="button" class="id-edit-chip${f === fit ? ' is-active' : ''}" data-edit-fit="${f}" aria-pressed="${f === fit ? 'true' : 'false'}">${f}</button>`).join('')}
          </div>
        </div>
        <div class="id-edit-2col">
          <input type="text" id="item-edit-material" value="${esc(material)}" placeholder="Material (Cotton…)" />
          <input type="text" id="item-edit-size" value="${esc(size)}" placeholder="Size (M, 32…)" />
        </div>
        <div class="id-edit-2col">
          <input type="text" id="item-edit-pattern" value="${esc(pattern)}" placeholder="Pattern (Solid…)" />
          <input type="number" id="item-edit-cost" min="0" step="1" value="${item.cost || ''}" placeholder="$ Price" />
        </div>
        <input type="text" id="item-edit-desc" value="${esc(description)}" placeholder="Short description" />
        <button type="submit" class="btn-primary-pill" style="width:100%">Save Changes</button>
      </form>

      <div class="id-footer">
        <div class="id-before-slot">
          ${hasBefore
            ? `<button type="button" class="id-before-thumb id-press" id="item-before-thumb" title="Tap to view original photo" aria-label="Toggle original uploaded photo">
                 <img src="${item.originalThumbUrl}" alt="Original upload" />
               </button>`
            : `<button type="button" class="id-before-empty id-glass-chip id-press" id="item-attach-original" title="Tap to attach original uploaded photo" aria-label="Add original photo">
                 <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="1.5"/><path d="m21 15-4.5-4.5L6 21"/></svg>
                 <span>Add<br/>original</span>
               </button>
               <input type="file" accept="image/*" id="item-original-input" hidden />`}
        </div>

        <div class="id-gauge-slot">
          <div class="id-gauge-wrap">
            <svg class="id-gauge-svg" viewBox="0 0 100 58" aria-hidden="true">
              <defs>
                <linearGradient id="id-score-grad" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stop-color="var(--accent, #4353d9)" />
                  <stop offset="55%" stop-color="#6b7bff" />
                  <stop offset="100%" stop-color="#2ea8c6" />
                </linearGradient>
              </defs>
              <path class="id-gauge-track" d="M 10 50 A 40 40 0 0 1 90 50" fill="none" stroke="currentColor" stroke-opacity="0.14" stroke-width="5.5" stroke-linecap="round" />
              <path class="id-gauge-arc" id="item-gauge-arc" d="M 10 50 A 40 40 0 0 1 90 50" fill="none" stroke="url(#id-score-grad)" stroke-width="5.5" stroke-linecap="round" stroke-dasharray="125.66" stroke-dashoffset="${gaugeOffset}" />
            </svg>
            <div class="id-gauge-readout">
              <span class="id-gauge-val" id="item-gauge-val">${vScore.toFixed(1)}</span>
              <span class="id-gauge-lbl">Score</span>
            </div>
            <button type="button" class="id-gauge-help id-glass-chip id-press" id="item-gauge-help" aria-label="About versatility score">?</button>
          </div>
          <div class="id-gauge-note" id="item-gauge-note" hidden>How well this piece works with the rest of your wardrobe, out of 10.</div>
        </div>

        <div class="id-foot-actions">
          <button type="button" class="id-style-btn id-press" id="item-to-lab">
            Style
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4M22 5h-4"/></svg>
          </button>
          <div class="id-del-row">
            <button type="button" class="id-del-btn" id="item-delete">
              <span id="item-del-label">Delete</span>
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
            </button>
          </div>
        </div>
      </div>
    </div>`;
  if (modal) modal.hidden = false;

  const toggleOriginal = () => {
    if (!hasBefore || !item.imageDataUrl) return;
    showingBefore = !showingBefore;
    const heroImg = $('#item-hero-img');
    const pill = $('#item-compare-pill');
    const thumb = $('#item-before-thumb');
    if (heroImg && heroImg.tagName === 'IMG') {
      heroImg.src = showingBefore ? item.originalThumbUrl : item.imageDataUrl;
    }
    if (pill) pill.hidden = !showingBefore;
    if (thumb) thumb.classList.toggle('is-active', showingBefore);
  };

  $('#item-detail-close')?.addEventListener('click', () => {
    clearTimeout(deleteTimer);
    closeInfoModal();
  });
  $('#item-hero-toggle')?.addEventListener('click', toggleOriginal);
  $('#item-before-thumb')?.addEventListener('click', toggleOriginal);

  // Allow attaching the original pre-analysis photo on earlier saved items
  $('#item-attach-original')?.addEventListener('click', () => {
    $('#item-original-input')?.click();
  });
  $('#item-original-input')?.addEventListener('change', (e) => {
    const file = e.target?.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const im = new Image();
      im.onload = () => {
        const thumb = createOriginalThumb(im, 240)
          || createOriginalThumb(im, 160)
          || (dataUrl.length < 250_000 ? dataUrl : null);
        if (!thumb) {
          showToast('Could not save photo');
          return;
        }
        item.originalThumbUrl = thumb;
        saveState();
        openItemSheet(item.id);
        showToast('Original photo saved');
      };
      im.onerror = () => showToast('Could not read that photo');
      im.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });

  $('#item-gauge-help')?.addEventListener('click', () => {
    const note = $('#item-gauge-note');
    if (note) note.hidden = !note.hidden;
  });

  // Custom Liquid Glass Category popover menu (replaces ugly native white Android dialog)
  const shelfBtn = $('#item-inline-shelf');
  const shelfMenu = $('#item-shelf-menu');
  const closeShelfMenu = () => {
    if (!shelfMenu || !shelfBtn) return;
    shelfMenu.hidden = true;
    shelfBtn.setAttribute('aria-expanded', 'false');
    shelfBtn.classList.remove('is-open');
  };
  shelfBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!shelfMenu) return;
    const nextOpen = shelfMenu.hidden;
    shelfMenu.hidden = !nextOpen;
    shelfBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    shelfBtn.classList.toggle('is-open', nextOpen);
  });
  shelfMenu?.querySelectorAll('[data-pick-shelf]').forEach((opt) => {
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextShelf = SHELVES.find((s) => s.id === opt.dataset.pickShelf);
      closeShelfMenu();
      if (!nextShelf || nextShelf.id === item.shelf) return;
      item.shelf = nextShelf.id;
      item.category = nextShelf.category;
      item.shape = nextShelf.defaultShape;
      item.name = syncGarmentNameWithShelf(item.name, nextShelf.id);
      if (item.description) {
        item.description = syncGarmentNameWithShelf(item.description, nextShelf.id).toLowerCase();
      }
      tryOnCache.clear();
      saveState();
      renderAll();
      openItemSheet(item.id);
      showToast(`Moved to ${nextShelf.label} · ${item.name}`);
    });
  });
  $('#info-modal-body')?.querySelector('.id-content')?.addEventListener('click', (e) => {
    if (shelfMenu && !shelfMenu.hidden && !e.target.closest('.id-glass-select-wrap')) {
      closeShelfMenu();
    }
  });

  $('#item-owned-toggle')?.addEventListener('click', () => {
    item.owned = item.owned === false;
    saveState();
    const btn = $('#item-owned-toggle');
    if (btn) {
      btn.textContent = item.owned ? 'Yes' : 'No';
      btn.setAttribute('aria-pressed', item.owned ? 'true' : 'false');
      btn.setAttribute('aria-label', `Owned: ${item.owned ? 'Yes' : 'No'}`);
    }
  });

  // Split-pill palette preview: 1st tap lifts & previews, 2nd tap opens Lab styled with that palette
  $('#info-modal-body').querySelectorAll('[data-item-pal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const palId = Number(btn.dataset.itemPal);
      const pairName = btn.dataset.pairName || 'this shade';
      const hintEl = $('#item-pal-hint');
      if (selectedPalId === palId) {
        clearTimeout(deleteTimer);
        closeInfoModal(() => {
          addItemToCanvas(item.id);
          setNav('lab');
          applyPalette(palId);
        });
        return;
      }
      selectedPalId = palId;
      $('#info-modal-body').querySelectorAll('[data-item-pal]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-selected', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      if (hintEl) hintEl.textContent = `Pairs nicely with ${pairName.toLowerCase()} · tap again to style`;
    });
  });

  // Edit form Liquid Glass chip groups (no native white select popups)
  $('#info-modal-body').querySelectorAll('[data-edit-shelf]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.editShelf;
      const hiddenInput = $('#item-edit-shelf');
      if (hiddenInput) hiddenInput.value = val;
      $('#info-modal-body').querySelectorAll('[data-edit-shelf]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });
  $('#info-modal-body').querySelectorAll('[data-edit-fit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.editFit;
      const hiddenInput = $('#item-edit-fit');
      if (hiddenInput) hiddenInput.value = val;
      $('#info-modal-body').querySelectorAll('[data-edit-fit]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });

  const pencilSvg = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  const checkSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

  $('#item-edit-toggle')?.addEventListener('click', () => {
    closeShelfMenu();
    const form = $('#item-edit-form');
    const toggleBtn = $('#item-edit-toggle');
    if (!form) return;
    form.hidden = !form.hidden;
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-active', !form.hidden);
      toggleBtn.innerHTML = form.hidden ? pencilSvg : checkSvg;
      toggleBtn.setAttribute('aria-label', form.hidden ? 'Edit item' : 'Close editor');
    }
    if (!form.hidden) $('#item-edit-name')?.focus();
  });

  $('#item-edit-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const typedName = $('#item-edit-name').value.trim();
    const nextShelfId = $('#item-edit-shelf').value;
    const nextShelf = SHELVES.find((s) => s.id === nextShelfId) || currentShelf;
    const nameUnchanged = typedName === item.name;
    item.shelf = nextShelf.id;
    item.category = nextShelf.category;
    item.shape = nextShelf.defaultShape;
    item.name = typedName
      ? (nameUnchanged ? syncGarmentNameWithShelf(typedName, nextShelf.id) : typedName)
      : syncGarmentNameWithShelf(item.name, nextShelf.id);
    item.material = $('#item-edit-material').value.trim() || item.material || 'Cotton';
    item.fit = $('#item-edit-fit').value || item.fit || 'Regular';
    item.pattern = $('#item-edit-pattern').value.trim() || item.pattern || 'Solid';
    item.size = $('#item-edit-size').value.trim();
    const rawDesc = $('#item-edit-desc').value.trim();
    const descSynced = rawDesc ? syncGarmentNameWithShelf(rawDesc, nextShelf.id).toLowerCase() : '';
    item.description = descSynced || buildGarmentDescription({
      wadaName: item.wadaName || 'classic',
      material: item.material,
      fit: item.fit,
      pattern: item.pattern,
      labelWord: item.name.split(/\s+/).slice(-1)[0] || nextShelf.label,
    });
    item.cost = Math.max(0, Number($('#item-edit-cost').value || 0));
    tryOnCache.clear();
    saveState();
    renderAll();
    openItemSheet(item.id);
    showToast(`Saved "${item.name}"`);
  });

  $('#item-to-lab')?.addEventListener('click', () => {
    clearTimeout(deleteTimer);
    closeInfoModal(() => {
      addItemToCanvas(item.id);
      setNav('lab');
    });
  });

  // 2-tap inline Delete confirmation ("Delete" -> "Sure?")
  $('#item-delete')?.addEventListener('click', () => {
    const delBtn = $('#item-delete');
    const delLabel = $('#item-del-label');
    if (!confirmDelete) {
      confirmDelete = true;
      if (delLabel) delLabel.textContent = 'Sure?';
      if (delBtn) delBtn.classList.add('is-confirming');
      clearTimeout(deleteTimer);
      deleteTimer = setTimeout(() => {
        confirmDelete = false;
        if (delLabel) delLabel.textContent = 'Delete';
        if (delBtn) delBtn.classList.remove('is-confirming');
      }, 3200);
      return;
    }
    clearTimeout(deleteTimer);
    state.wardrobe = state.wardrobe.filter((w) => w.id !== item.id);
    state.canvasItems = state.canvasItems.filter((ci) => ci.itemId !== item.id);
    tryOnCache.clear();
    saveState();
    closeInfoModal(() => {
      renderAll();
      showToast('Removed garment');
    });
  });
}

/* ==========================================================================
   Export Lookbook PNG with real garment cutouts
   ========================================================================== */
async function exportCanvasPng(returnData = false) {
  if (state.canvasItems.length === 0) {
    showToast('Add or style items first');
    return null;
  }
  const c = document.createElement('canvas');
  c.width = 900;
  c.height = 1140;
  const ctx = c.getContext('2d');

  const g = ctx.createLinearGradient(0, 0, 900, 1140);
  g.addColorStop(0, state.theme === 'dark' ? '#121324' : '#f7f5fd');
  g.addColorStop(1, state.theme === 'dark' ? '#1c1b33' : '#e9e4fa');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 900, 1140);

  ctx.fillStyle = state.theme === 'dark' ? '#f4f5fc' : '#1b1929';
  ctx.font = '800 36px system-ui, -apple-system, sans-serif';
  ctx.fillText('FITLAB', 56, 78);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#635be8';
  ctx.font = '800 26px ui-monospace, monospace';
  ctx.fillText(state.score ? `${state.score.total.toFixed(1)} / 10` : 'LOOKBOOK', 844, 78);
  ctx.textAlign = 'left';

  for (const ci of state.canvasItems) {
    const item = state.wardrobe.find((w) => w.id === ci.itemId);
    if (!item) continue;
    const src = item.imageDataUrl || item.imageUrl;
    if (src) {
      await new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => {
          const w = 240 * ci.scale;
          const h = (im.height / im.width) * w;
          ctx.save();
          ctx.translate((ci.x / 100) * 900, 110 + (ci.y / 100) * 860);
          ctx.rotate((ci.rotate * Math.PI) / 180);
          ctx.shadowColor = 'rgba(27,25,41,0.18)';
          ctx.shadowBlur = 24;
          ctx.shadowOffsetY = 10;
          ctx.drawImage(im, -w / 2, -h / 2, w, h);
          ctx.restore();
          resolve();
        };
        im.onerror = resolve;
        im.src = src;
      });
    }
  }

  const swatches = state.canvasItems
    .map((ci) => state.wardrobe.find((w) => w.id === ci.itemId)?.hex)
    .filter(Boolean)
    .slice(0, 5);
  const swW = 788 / Math.max(1, swatches.length);
  swatches.forEach((hex, idx) => {
    ctx.fillStyle = hex;
    ctx.fillRect(56 + idx * swW, 1020, swW - 6, 36);
  });

  ctx.fillStyle = state.theme === 'dark' ? '#aaa8c4' : '#5c5772';
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.fillText('Styled privately with FITLAB · Sanzo Wada (1933)', 56, 1094);

  const dataUrl = c.toDataURL('image/png');
  if (returnData) {
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    return { dataUrl, blob };
  }
  const link = document.createElement('a');
  link.download = `fitlab-look-${Date.now()}.png`;
  link.href = dataUrl;
  link.click();
  showToast('Downloaded Lookbook PNG');
  return { dataUrl, blob: null };
}

async function shareLookbook() {
  if (state.canvasItems.length === 0) {
    showToast('Add or style items first');
    return;
  }
  const res = await exportCanvasPng(true);
  if (res?.blob && navigator.canShare) {
    const file = new File([res.blob], 'fitlab-lookbook.png', { type: 'image/png' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'FITLAB Lookbook', text: 'Styled with FITLAB' });
        return;
      } catch { /* user cancelled share */ }
    }
  }
  if (res?.dataUrl) {
    const link = document.createElement('a');
    link.download = `fitlab-look-${Date.now()}.png`;
    link.href = res.dataUrl;
    link.click();
    showToast('Lookbook saved — ready to share!');
  }
}

/* ==========================================================================
   Color Matcher Sheet (distinct from Sanzo Wada 348 palette picker)
   ========================================================================== */
function openColorMatcherSheet() {
  const closetHexes = [...new Set(state.wardrobe.map((g) => g.hex).filter(Boolean))];
  const swatchPool = closetHexes.length
    ? closetHexes.slice(0, 12)
    : ['#1f2229', '#efe9dc', '#586a86', '#6c7050', '#5e232e', '#be915e', '#c8b393', '#8fa08b'];
  const activeHex = swatchPool[0];

  const renderMatches = (hex) => {
    const targetLab = hexToLab(hex);
    const matches = state.wardrobe.filter((g) => {
      if (!g.hex) return false;
      return isNeutralColour(g.hex) || deltaE(targetLab, hexToLab(g.hex)) <= 32;
    });
    const listEl = $('#cm-results');
    if (!listEl) return;
    if (matches.length === 0) {
      listEl.innerHTML = `<p class="muted-sm" style="text-align:center;padding:18px 0">${state.wardrobe.length ? 'No matching colours yet — try another swatch.' : 'Upload clothing photos first to match colours.'}</p>`;
      return;
    }
    listEl.innerHTML = `<div class="find-grid" style="max-height:42dvh;overflow-y:auto">
      ${matches.map((g) => `
        <button type="button" class="find-card" data-cm-drop="${esc(g.id)}">
          <div class="find-card-img">${renderGarmentSVG(g, 64)}</div>
          <strong>${esc(g.name)}</strong>
        </button>`).join('')}
    </div>`;
    listEl.querySelectorAll('[data-cm-drop]').forEach((b) => {
      b.addEventListener('click', () => {
        $('#info-modal').hidden = true;
        addItemToCanvas(b.dataset.cmDrop);
        setNav('lab');
      });
    });
  };

  openInfoModal('Match Closet by Colour', `
    <p class="muted-sm" style="margin:0 0 10px">Pick an anchor colour — shows matching tones + wildcard neutrals from your closet.</p>
    <div class="color-match-row">
      ${swatchPool.map((h, i) => `<button type="button" class="color-dot-btn ${i === 0 ? 'active' : ''}" data-cm-hex="${h}" style="background:${h}" aria-label="${h}"></button>`).join('')}
      <input type="color" id="cm-picker" value="${activeHex}" aria-label="Custom colour" style="width:32px;height:32px;border:0;background:transparent;cursor:pointer" />
    </div>
    <div id="cm-results"></div>`);
  renderMatches(activeHex);

  $$('[data-cm-hex]').forEach((dot) => dot.addEventListener('click', () => {
    $$('[data-cm-hex]').forEach((x) => x.classList.toggle('active', x === dot));
    $('#cm-picker').value = dot.dataset.cmHex;
    renderMatches(dot.dataset.cmHex);
  }));
  $('#cm-picker')?.addEventListener('input', (e) => {
    $$('[data-cm-hex]').forEach((x) => x.classList.remove('active'));
    renderMatches(e.target.value);
  });
}

/* ==========================================================================
   Edit Body Measurements Sheet
   ========================================================================== */
function openEditStatsSheet() {
  const st = state.persona.bodyStats || DEFAULT_PERSONA.bodyStats;
  const builds = ['Lean', 'Balanced', 'Athletic', 'Broad', 'Pear'];
  openInfoModal('Edit Body Estimates', `
    <p class="muted-sm" style="margin:0 0 10px">Adjust your height, weight range, or measurements anytime. Stored privately on your device.</p>
    <div class="sheet-form">
      <div class="form-2col">
        <label class="field-label">Height (cm)<input type="number" id="ed-height" min="120" max="230" value="${st.heightCm}" /></label>
        <label class="field-label">Est. Weight (kg)<input type="number" id="ed-weight" min="30" max="220" value="${st.estWeightKg}" /></label>
      </div>
      <div class="form-2col">
        <label class="field-label">Shoulders (cm)<input type="number" id="ed-sh" min="30" max="65" value="${st.shoulderCm}" /></label>
        <label class="field-label">Waist (cm)<input type="number" id="ed-wa" min="50" max="140" value="${st.waistCm}" /></label>
      </div>
      <label class="field-label">Hips (cm)<input type="number" id="ed-hi" min="70" max="150" value="${st.hipCm}" /></label>
      <div class="field-label">Build
        <input type="hidden" id="ed-build" value="${esc(st.buildType)}" />
        <div class="id-edit-chips" role="group" aria-label="Build">
          ${builds.map((b) => `<button type="button" class="id-edit-chip${b === st.buildType ? ' is-active' : ''}" data-ed-build="${b}" aria-pressed="${b === st.buildType ? 'true' : 'false'}">${b}</button>`).join('')}
        </div>
      </div>
      <button type="button" class="btn-primary-pill" id="ed-stats-save">Save Measurements</button>
    </div>`);

  $('#info-modal-body').querySelectorAll('[data-ed-build]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hiddenInput = $('#ed-build');
      if (hiddenInput) hiddenInput.value = btn.dataset.edBuild;
      $('#info-modal-body').querySelectorAll('[data-ed-build]').forEach((el) => {
        const active = el === btn;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    });
  });

  $('#ed-stats-save')?.addEventListener('click', async () => {
    const h = clamp(Number($('#ed-height').value) || 170, 120, 230);
    const w = clamp(Number($('#ed-weight').value) || 66, 30, 220);
    const sh = clamp(Number($('#ed-sh').value) || 43, 30, 65);
    const wa = clamp(Number($('#ed-wa').value) || 77, 50, 140);
    const hi = clamp(Number($('#ed-hi').value) || 94, 70, 150);
    state.persona.bodyStats = {
      ...st,
      heightCm: Math.round(h),
      estWeightKg: Math.round(w),
      weightMinKg: Math.max(30, Math.round(w) - 3),
      weightMaxKg: Math.min(220, Math.round(w) + 3),
      shoulderCm: Math.round(sh),
      waistCm: Math.round(wa),
      hipCm: Math.round(hi),
      buildType: $('#ed-build').value,
      shoulderHipRatio: Number(clamp(sh / Math.max(1, hi * 0.44), 0.75, 1.55).toFixed(2)),
    };
    const composed = await composePersonalizedMannequin(state.persona);
    state.persona.composedMannequinUrl = composed.dataUrl;
    await savePersona(state.persona);
    $('#info-modal').hidden = true;
    renderYou();
    renderLabCanvas();
    showToast('Updated mannequin proportions');
  });
}

/* ==========================================================================
   AI Face & Full-Body Scan Modal (MediaPipe Pose 33 + Face 478 + ORMBG)
   ========================================================================== */
function setScanMode(mode) {
  state.scanMode = mode;
  state.scanPending = null;
  $('#scan-tab-face').classList.toggle('active', mode === 'face');
  $('#scan-tab-body').classList.toggle('active', mode === 'body');
  $('#scan-height-row').hidden = mode !== 'body';
  $('#scan-prompt-title').textContent = mode === 'face'
    ? 'Take or upload a clear front-facing face photo'
    : 'Take or upload a straight full-body photo (head to feet)';
  $('#scan-prompt-hint').textContent = mode === 'face'
    ? 'Clean portrait cutout processed privately right on your device.'
    : 'Maps your shoulders, waist, hips, hands & feet privately on-device.';
  const camInput = $('#scan-camera-input');
  camInput.setAttribute('capture', mode === 'face' ? 'user' : 'environment');
  $('#scan-prompt').hidden = false;
  $('#scan-preview-img').hidden = true;
  $('#scan-results-card').hidden = true;
  $('#scan-laser').hidden = true;
  $('#scan-progress-wrap').hidden = true;
  $('#scan-apply-btn').disabled = true;
  $('#scan-retake-btn').hidden = true;
}

function openScanModal(mode = 'face') {
  state.scanToken += 1;
  state.scanBusy = false;
  state.scanHeightCm = state.persona.bodyStats?.heightCm || 170;
  $('#scan-height-slider').value = String(state.scanHeightCm);
  $('#scan-height-val').textContent = `${state.scanHeightCm} cm`;
  setScanMode(mode);
  $('#scan-modal').hidden = false;
}

function closeScanModal() {
  state.scanToken += 1;
  state.scanBusy = false;
  $('#scan-laser').hidden = true;
  $('#scan-modal').hidden = true;
}

function setScanProgress(msg, ratio, visible = true) {
  const wrap = $('#scan-progress-wrap');
  wrap.hidden = !visible;
  if (!visible) return;
  $('#scan-status-text').textContent = msg;
  $('#scan-progress-fill').style.width = `${Math.round(clamp(ratio, 0, 1) * 100)}%`;
}

function renderScanResultsPreview(result) {
  const partsEl = $('#scan-parts-row');
  const metricsEl = $('#scan-metrics-grid');
  const noteEl = $('#scan-engine-note');
  const thumbs = [];
  if (result.faceCutoutUrl) thumbs.push(['Face', result.faceCutoutUrl]);
  if (result.leftHandCutoutUrl) thumbs.push(['L Hand', result.leftHandCutoutUrl]);
  if (result.rightHandCutoutUrl) thumbs.push(['R Hand', result.rightHandCutoutUrl]);
  if (result.leftFootCutoutUrl) thumbs.push(['L Foot', result.leftFootCutoutUrl]);
  if (result.rightFootCutoutUrl) thumbs.push(['R Foot', result.rightFootCutoutUrl]);

  partsEl.innerHTML = thumbs.map(([label, src]) => `
    <div class="scan-part-thumb"><img src="${src}" alt="${label}" /><span>${label}</span></div>`).join('');

  const st = result.bodyStats || state.persona.bodyStats;
  metricsEl.innerHTML = `
    <div class="metric-chip"><small>Height</small><strong>${st.heightCm} cm</strong></div>
    <div class="metric-chip"><small>Est. Weight</small><strong>${st.weightMinKg}–${st.weightMaxKg} kg</strong></div>
    <div class="metric-chip"><small>Build</small><strong>${esc(st.buildType)}</strong></div>
    <div class="metric-chip"><small>S / W / H</small><strong>${st.shoulderCm}/${st.waistCm}/${st.hipCm}</strong></div>`;

  noteEl.textContent = result.engine === 'mediapipe-pose+ormbg' || st.engine === 'mediapipe-pose+ormbg'
    ? 'AI Body Scan complete. Weight & cm are calibrated estimates from your height — editable anytime.'
    : 'Body proportions calibrated privately on your device. You can fine-tune cm/kg anytime.';
  $('#scan-results-card').hidden = false;
}

async function runScanFromImage(img) {
  const token = ++state.scanToken;
  state.scanBusy = true;
  $('#scan-prompt').hidden = true;
  $('#scan-results-card').hidden = true;
  $('#scan-preview-img').src = img.src;
  $('#scan-preview-img').hidden = false;
  $('#scan-laser').hidden = false;
  $('#scan-apply-btn').disabled = true;
  $('#scan-retake-btn').hidden = true;
  setScanProgress('Starting on-device AI scan…', 0.08, true);

  try {
    if (state.scanMode === 'face') {
      const res = await scanFacePhoto(img, (msg, pct) => {
        if (token === state.scanToken) setScanProgress(msg, pct, true);
      });
      if (token !== state.scanToken) return;
      state.scanPending = {
        mode: 'face',
        faceCutoutUrl: res.faceCutoutUrl,
        skinToneHex: res.skinToneHex,
        engine: res.engine,
      };
      $('#scan-preview-img').src = res.faceCutoutUrl;
      renderScanResultsPreview({
        faceCutoutUrl: res.faceCutoutUrl,
        bodyStats: state.persona.bodyStats,
        engine: res.engine,
      });
    } else {
      const res = await scanFullBodyPhoto(
        img,
        { heightCm: state.scanHeightCm, mannequinStyle: state.persona.mannequinStyle },
        (msg, pct) => {
          if (token === state.scanToken) setScanProgress(msg, pct, true);
        },
      );
      if (token !== state.scanToken) return;
      state.scanPending = { mode: 'body', ...res };
      $('#scan-preview-img').src = res.skeletonPreviewUrl || res.fullBodyCutoutUrl;
      renderScanResultsPreview(res);
    }

    state.scanBusy = false;
    $('#scan-laser').hidden = true;
    $('#scan-apply-btn').disabled = false;
    $('#scan-retake-btn').hidden = false;
    setTimeout(() => {
      if (token === state.scanToken) setScanProgress('', 0, false);
    }, 1200);
  } catch (err) {
    if (token !== state.scanToken) return;
    console.warn('Scan error:', err);
    state.scanBusy = false;
    $('#scan-laser').hidden = true;
    setScanProgress('Could not finish scan — try a brighter photo', 0, true);
    $('#scan-retake-btn').hidden = false;
  }
}

function handleScanFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = () => {
    const im = new Image();
    im.onload = () => runScanFromImage(im);
    im.onerror = () => showToast('Could not read that photo');
    im.src = String(reader.result);
  };
  reader.readAsDataURL(file);
}

async function applyScanToPersona() {
  if (!state.scanPending) return;
  const pending = state.scanPending;
  if (pending.mode === 'face') {
    state.persona.faceCutoutUrl = pending.faceCutoutUrl;
    state.persona.skinToneHex = pending.skinToneHex || state.persona.skinToneHex;
  } else {
    state.persona.fullBodyCutoutUrl = pending.fullBodyCutoutUrl || state.persona.fullBodyCutoutUrl;
    if (pending.faceCutoutUrl) state.persona.faceCutoutUrl = pending.faceCutoutUrl;
    if (pending.leftHandCutoutUrl) state.persona.leftHandCutoutUrl = pending.leftHandCutoutUrl;
    if (pending.rightHandCutoutUrl) state.persona.rightHandCutoutUrl = pending.rightHandCutoutUrl;
    if (pending.leftFootCutoutUrl) state.persona.leftFootCutoutUrl = pending.leftFootCutoutUrl;
    if (pending.rightFootCutoutUrl) state.persona.rightFootCutoutUrl = pending.rightFootCutoutUrl;
    if (pending.skinToneHex) state.persona.skinToneHex = pending.skinToneHex;
    if (pending.landmarks) state.persona.landmarks = pending.landmarks;
    if (pending.bodyStats) state.persona.bodyStats = pending.bodyStats;
  }

  state.persona.displayMode = 'mannequin';
  const composed = await composePersonalizedMannequin(state.persona);
  state.persona.composedMannequinUrl = composed.dataUrl;
  await savePersona(state.persona);
  closeScanModal();
  renderYou();
  renderLabCanvas();
  showToast('Lab mannequin updated! Tap it to Try On ✦');
}

/* ==========================================================================
   Full-Screen In-Lab Try-On (Zero Modal, Zero Model-Name Jargon)
   ========================================================================== */
let tryOnAbortCtrl = null;
let tryOnElapsedTimer = null;
const tryOnCache = new Map();

function stopTryOnBusyUi() {
  clearInterval(tryOnElapsedTimer);
  tryOnElapsedTimer = null;
  $('#lab-tryon-stage')?.classList.remove('is-busy');
  const beam = $('#lab-tryon-beam');
  if (beam) beam.hidden = true;
  const status = $('#lab-tryon-status');
  if (status) status.hidden = true;
  $('#lab-tryon-img')?.classList.remove('is-analyzing');
}

function cancelActiveTryOn() {
  if (tryOnAbortCtrl) {
    tryOnAbortCtrl.abort();
    tryOnAbortCtrl = null;
  }
  stopTryOnBusyUi();
}

function closeLabTryOn() {
  cancelActiveTryOn();
  const stage = $('#lab-tryon-stage');
  const canvasStage = $('#lab-canvas-stage');
  if (stage) stage.hidden = true;
  if (canvasStage) canvasStage.classList.remove('is-tryon-active');
  const errEl = $('#lab-tryon-error');
  if (errEl) errEl.hidden = true;
  const dock = $('#lab-tryon-dock');
  if (dock) dock.hidden = true;
}

function syncLabTryOnDock(mode) {
  const beforeBtn = $('#lab-tryon-toggle-before');
  if (beforeBtn) {
    beforeBtn.classList.toggle('active', !state.tryOnViewAfter);
    beforeBtn.textContent = state.tryOnViewAfter ? 'Before' : 'After';
  }
  const modeBtn = $('#lab-tryon-toggle-mode');
  if (modeBtn) {
    const hasBody = Boolean(state.persona?.fullBodyCutoutUrl);
    modeBtn.hidden = !hasBody;
    modeBtn.textContent = mode === 'persona' ? 'Mannequin' : 'My Body';
  }
}

function applyTryOnResult(res) {
  state.tryOnResult = res;
  const img = $('#lab-tryon-img');
  if (img) img.src = state.tryOnViewAfter ? res.afterUrl : res.beforeUrl;
  const dock = $('#lab-tryon-dock');
  if (dock) dock.hidden = false;
  syncLabTryOnDock(res.mode);
}

async function renderQuickLayeredPreview() {
  cancelActiveTryOn();
  $('#lab-tryon-error').hidden = true;
  const items = state.canvasItems.map((ci) => state.wardrobe.find((w) => w.id === ci.itemId)).filter(Boolean);
  try {
    const res = await renderTryOnPreview({
      persona: state.persona,
      items,
      mode: state.tryOnMode,
      theme: state.theme,
    });
    state.tryOnViewAfter = true;
    applyTryOnResult({ ...res, engine: 'offline-preview' });
  } catch (err) {
    console.warn('Preview failed:', err);
    showToast('Could not show preview');
  }
}

async function renderCurrentTryOn(opts = {}) {
  const force = Boolean(opts.force);
  const stage = $('#lab-tryon-stage');
  const img = $('#lab-tryon-img');
  const beam = $('#lab-tryon-beam');
  const statusEl = $('#lab-tryon-status');
  const statusText = $('#lab-tryon-status-text');
  const timerEl = $('#lab-tryon-timer');
  const barFill = $('#lab-tryon-bar-fill');
  const errEl = $('#lab-tryon-error');
  const dock = $('#lab-tryon-dock');
  const items = state.canvasItems.map((ci) => state.wardrobe.find((w) => w.id === ci.itemId)).filter(Boolean);

  cancelActiveTryOn();
  errEl.hidden = true;

  const usePersona = state.tryOnMode === 'persona' && Boolean(state.persona?.fullBodyCutoutUrl);
  const mode = usePersona ? 'persona' : 'mannequin';
  const personSrc = usePersona
    ? state.persona.fullBodyCutoutUrl
    : (state.persona?.composedMannequinUrl || getMannequinAssetUrl(state.persona?.mannequinStyle || 'neutral'));

  const cacheKey = `v18:${mode}:${items.map((x) => `${x.id}:${x.category || ''}:${x.shelf || ''}`).join(',')}`;
  if (!force && tryOnCache.has(cacheKey)) {
    state.tryOnViewAfter = true;
    applyTryOnResult(tryOnCache.get(cacheKey));
    return;
  }

  // Full-screen mannequin inside Lab with clean analyzing scan animation
  img.src = personSrc;
  img.classList.add('is-analyzing');
  dock.hidden = true;
  stage.classList.add('is-busy');
  beam.hidden = false;
  statusEl.hidden = false;
  statusText.textContent = 'Preparing your look…';
  barFill.style.width = '10%';
  const startedAt = Date.now();
  timerEl.textContent = '0s';
  tryOnElapsedTimer = setInterval(() => {
    timerEl.textContent = `${Math.floor((Date.now() - startedAt) / 1000)}s`;
  }, 500);

  const ctrl = new AbortController();
  tryOnAbortCtrl = ctrl;

  try {
    const res = await runAiVirtualTryOn({
      personSrc,
      items,
      hfToken: readHfToken(),
      signal: ctrl.signal,
      onStatus: (ev) => {
        if (ctrl.signal.aborted) return;
        statusText.textContent = ev.message || 'Dressing your mannequin…';
        if (typeof ev.pct === 'number') {
          barFill.style.width = `${Math.round(clamp(ev.pct, 0.08, 0.96) * 100)}%`;
        }
      },
    });
    if (ctrl.signal.aborted) return;
    tryOnAbortCtrl = null;
    const fullRes = { ...res, mode };
    tryOnCache.set(cacheKey, fullRes);
    barFill.style.width = '100%';
    state.tryOnViewAfter = true;
    applyTryOnResult(fullRes);
    setTimeout(() => stopTryOnBusyUi(), 220);
  } catch (err) {
    stopTryOnBusyUi();
    tryOnAbortCtrl = null;
    if (err?.name === 'AbortError' || ctrl.signal.aborted) return;
    console.warn('Try-on unavailable:', err);
    $('#lab-tryon-error-text').textContent = err?.code === 'NO_WEARABLE'
      ? err.message
      : err?.quotaExceeded
        ? 'Try-on limit reached for today'
        : "Couldn't create look right now";
    errEl.hidden = false;
  }
}

function openTryOnModal() {
  if (state.canvasItems.length === 0) {
    if (state.wardrobe.length > 0) {
      shuffleLabOutfit(false);
    } else {
      showToast('Add a clothing photo first (+)');
      openAddPicker(null);
      return;
    }
  }
  const tray = $('#lab-tray');
  if (tray) tray.hidden = true;
  if (state.nav !== 'lab') setNav('lab');
  if (state.labTab !== 'canvas') setLabTab('canvas');
  state.tryOnViewAfter = true;
  state.tryOnMode = state.persona.displayMode === 'persona' && state.persona.fullBodyCutoutUrl
    ? 'persona'
    : 'mannequin';
  $('#lab-canvas-stage').classList.add('is-tryon-active');
  $('#lab-tryon-stage').hidden = false;
  renderCurrentTryOn({ force: false });
}

/* ==========================================================================
   Events Wiring
   ========================================================================== */
function bindEvents() {
  // Bottom Nav + jumps
  $$('[data-nav]').forEach((b) => b.addEventListener('click', () => {
    setNav(b.dataset.nav);
    if (b.dataset.nav === 'home') setHomeTab('wardrobe');
  }));
  $$('[data-home-tab]').forEach((b) => b.addEventListener('click', () => setHomeTab(b.dataset.homeTab)));
  $$('[data-home-jump]').forEach((b) => b.addEventListener('click', () => setHomeTab(b.dataset.homeJump)));
  $$('[data-lab-tab]').forEach((b) => b.addEventListener('click', () => setLabTab(b.dataset.labTab)));
  $$('[data-action-open="add"]').forEach((b) => b.addEventListener('click', () => openAddPicker(null)));

  // Home FABs
  $('#home-fab-add').addEventListener('click', () => openAddPicker(null));
  $('#home-fab-scan').addEventListener('click', () => openScanModal('body'));
  $('#home-fab-ai').addEventListener('click', () => { setNav('lab'); setLabTab('canvas'); shuffleLabOutfit(false); });

  // Lab Controls — every single button has a unique real action
  $('#lab-btn-ai').addEventListener('click', () => shuffleLabOutfit(true));
  $('#lab-btn-shuffle').addEventListener('click', () => shuffleLabOutfit(false));
  $('#lab-btn-arrange').addEventListener('click', () => {
    state.layoutMode = (state.layoutMode + 1) % 3;
    autoArrangeCanvas();
    saveState();
    renderLabCanvas();
    const names = ['Flatlay Grid', 'Vertical Stack', 'Editorial Collage'];
    showToast(`Layout: ${names[state.layoutMode]}`);
  });
  $('#lab-btn-lock').addEventListener('click', () => {
    state.lockShuffle = !state.lockShuffle;
    renderLabCanvas();
    showToast(state.lockShuffle ? 'Locked pieces on shuffle' : 'Unlocked shuffle');
  });
  $('#lab-btn-model').addEventListener('click', async () => {
    const hasBody = Boolean(state.persona.fullBodyCutoutUrl);
    const cur = state.persona.displayMode || 'mannequin';
    let next = 'mannequin';
    if (cur === 'mannequin') next = hasBody ? 'persona' : 'hidden';
    else if (cur === 'persona') next = 'hidden';
    else next = 'mannequin';
    state.persona.displayMode = next;
    await savePersona(state.persona);
    renderLabCanvas();
    showToast(next === 'mannequin' ? 'Showing Studio Mannequin' : next === 'persona' ? 'Showing Your Full Body' : 'Figure hidden');
  });
  $('#lab-avatar-anchor').addEventListener('click', openTryOnModal);
  $('#lab-swatch-bar').addEventListener('click', openScoreSheet);
  $('#lab-btn-save').addEventListener('click', saveCurrentCanvasFit);
  $('#lab-btn-schedule').addEventListener('click', () => {
    const today = new Date();
    const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if (state.wardrobe.length === 0 && state.canvasItems.length === 0) {
      assignLookToDay(key);
      return;
    }
    assignLookToDay(key);
    setNav('calendar');
  });
  $('#lab-btn-export').addEventListener('click', shareLookbook);
  $('#lab-btn-download').addEventListener('click', () => exportCanvasPng(false));
  $('#lab-score-btn').addEventListener('click', openScoreSheet);
  $('#lab-btn-prompt').addEventListener('click', openPromptSheet);
  $('#lab-btn-palette').addEventListener('click', openQuickPaletteSheet);
  $('#lab-btn-colour-sheet').addEventListener('click', openColorMatcherSheet);
  $('#lab-btn-add').addEventListener('click', () => openAddPicker(null));

  // Deselect item when clicking empty canvas
  $('#lab-canvas-stage').addEventListener('pointerdown', (e) => {
    if (e.target.id === 'lab-canvas-stage' || e.target.id === 'lab-items-layer') {
      state.selectedUid = null;
      renderLabCanvas();
    }
  });

  // Trash button: delete selected piece (or clear canvas if none selected)
  $('#lab-trash-zone').addEventListener('click', () => {
    if (state.canvasItems.length === 0) {
      showToast('Lab canvas is already empty');
      return;
    }
    if (state.selectedUid) {
      const target = state.canvasItems.find((x) => x.uid === state.selectedUid);
      const item = target ? state.wardrobe.find((w) => w.id === target.itemId) : null;
      state.canvasItems = state.canvasItems.filter((x) => x.uid !== state.selectedUid);
      state.selectedUid = null;
      saveState();
      renderLabCanvas();
      showToast(item ? `Deleted ${item.name}` : 'Deleted selected piece');
      return;
    }
    state.canvasItems = [];
    state.score = null;
    saveState();
    renderLabCanvas();
    showToast('Cleared Lab canvas');
  });

  // Lab Quick Closet Tray (toggle open/closed, sync active checkmarks, never clone)
  $('#lab-tray-toggle').addEventListener('click', () => {
    const tray = $('#lab-tray');
    if (!tray.hidden) {
      tray.hidden = true;
      return;
    }
    renderLabTray();
    tray.hidden = false;
  });
  $('#lab-tray-close').addEventListener('click', () => { $('#lab-tray').hidden = true; });

  // Lab Find filters
  $('#lab-find-search').addEventListener('input', (e) => { state.findQuery = e.target.value; renderLabFind(); });
  $$('#lab-find-chips .fchip').forEach((c) => c.addEventListener('click', () => {
    state.findCat = c.dataset.cat;
    $$('#lab-find-chips .fchip').forEach((x) => x.classList.toggle('active', x === c));
    renderLabFind();
  }));

  // Calendar controls
  $('#cal-prev').addEventListener('click', () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear -= 1; }
    renderCalendar();
  });
  $('#cal-next').addEventListener('click', () => {
    state.calMonth += 1;
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear += 1; }
    renderCalendar();
  });
  $('#cal-year-btn').addEventListener('click', () => {
    const baseYear = new Date().getFullYear();
    const years = [baseYear - 2, baseYear - 1, baseYear, baseYear + 1, baseYear + 2];
    openInfoModal('Choose Year', `
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">
        ${years.map((y) => `<button type="button" class="${y === state.calYear ? 'btn-primary-pill' : 'btn-glass-pill'}" data-pick-year="${y}">${y}</button>`).join('')}
      </div>`);
    $$('[data-pick-year]').forEach((btn) => btn.addEventListener('click', () => {
      state.calYear = Number(btn.dataset.pickYear);
      $('#info-modal').hidden = true;
      renderCalendar();
    }));
  });
  $('#cal-btn-today').addEventListener('click', () => {
    const now = new Date();
    state.calYear = now.getFullYear();
    state.calMonth = now.getMonth();
    renderCalendar();
  });
  $('#cal-btn-assign-today').addEventListener('click', () => {
    const now = new Date();
    const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    assignLookToDay(key);
  });
  $('#cal-btn-search').addEventListener('click', () => {
    const bar = $('#cal-search-bar');
    bar.hidden = !bar.hidden;
    if (!bar.hidden) $('#cal-search-input').focus();
  });
  $('#cal-search-input').addEventListener('input', (e) => { state.calQuery = e.target.value; renderCalendar(); });
  $('#cal-btn-add').addEventListener('click', () => openAddPicker(null));

  // World Wada filters
  $('#wada-search').addEventListener('input', (e) => { state.wadaQuery = e.target.value; state.wadaLimit = 24; renderWadaLibrary(); });
  $$('#wada-mood-filters .fchip').forEach((c) => c.addEventListener('click', () => {
    state.wadaMood = c.dataset.mood;
    state.wadaLimit = 24;
    $$('#wada-mood-filters .fchip').forEach((x) => x.classList.toggle('active', x === c));
    renderWadaLibrary();
  }));
  $('#wada-load-more').addEventListener('click', () => { state.wadaLimit += 24; renderWadaLibrary(); });

  // You controls — Mannequin & AI Body Scan
  $('#you-theme-toggle').addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'));
  $('#you-scan-face-btn').addEventListener('click', () => openScanModal('face'));
  $('#you-scan-body-btn').addEventListener('click', () => openScanModal('body'));
  $('#you-edit-stats-btn').addEventListener('click', openEditStatsSheet);
  $('#you-reset-persona-btn').addEventListener('click', async () => {
    await clearPersona();
    state.persona = structuredClone(DEFAULT_PERSONA);
    renderYou();
    renderLabCanvas();
    showToast('Reset to default studio mannequin');
  });
  $$('[data-mannequin-style]').forEach((b) => b.addEventListener('click', async () => {
    state.persona.mannequinStyle = b.dataset.mannequinStyle;
    state.persona.displayMode = 'mannequin';
    if (state.persona.faceCutoutUrl || state.persona.leftHandCutoutUrl || state.persona.leftFootCutoutUrl) {
      const composed = await composePersonalizedMannequin(state.persona);
      state.persona.composedMannequinUrl = composed.dataUrl;
    } else {
      state.persona.composedMannequinUrl = null;
    }
    await savePersona(state.persona);
    renderYou();
    renderLabCanvas();
    showToast(`Switched to ${b.dataset.mannequinStyle} mannequin`);
  }));

  $('#you-export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ wardrobe: state.wardrobe, fits: state.fits, planner: state.planner, bodyStats: state.persona.bodyStats }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `fitlab-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    showToast('Exported closet backup');
  });
  $('#you-reset').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEY);
    state.wardrobe = structuredClone(SEED_WARDROBE);
    state.fits = [];
    state.planner = {};
    state.canvasItems = [];
    state.learnedPrefs = { likedIds: {}, dislikedIds: {}, likedPairs: {} };
    renderAll();
    showToast('Closet cleared — tap + to add photos');
  });

  // Scan Modal Controls
  $('#scan-modal-close').addEventListener('click', closeScanModal);
  $('#scan-modal').addEventListener('click', (e) => { if (e.target.id === 'scan-modal') closeScanModal(); });
  $$('[data-scan-mode]').forEach((b) => b.addEventListener('click', () => setScanMode(b.dataset.scanMode)));
  $('#scan-height-slider').addEventListener('input', (e) => {
    state.scanHeightCm = Number(e.target.value);
    $('#scan-height-val').textContent = `${state.scanHeightCm} cm`;
    if (state.scanPending?.mode === 'body' && state.scanPending.landmarks) {
      state.scanPending.bodyStats = estimateBodyStatsManual({
        heightCm: state.scanHeightCm,
        mannequinStyle: state.persona.mannequinStyle,
        buildHint: (state.scanPending.bodyStats?.buildType || 'balanced').toLowerCase(),
      });
      renderScanResultsPreview(state.scanPending);
    }
  });
  $('#scan-camera-input').addEventListener('change', (e) => { handleScanFile(e.target.files?.[0]); e.target.value = ''; });
  $('#scan-file-input').addEventListener('change', (e) => { handleScanFile(e.target.files?.[0]); e.target.value = ''; });
  $('#scan-retake-input').addEventListener('change', (e) => { handleScanFile(e.target.files?.[0]); e.target.value = ''; });
  $('#scan-sample-btn').addEventListener('click', () => {
    const im = new Image();
    im.onload = () => runScanFromImage(im);
    im.src = getMannequinAssetUrl(state.persona.mannequinStyle);
  });
  $('#scan-apply-btn').addEventListener('click', applyScanToPersona);

  // Full-Screen In-Lab Try-On Controls
  $('#lab-tryon-close').addEventListener('click', closeLabTryOn);
  $('#lab-tryon-retry').addEventListener('click', () => renderCurrentTryOn({ force: true }));
  $('#lab-tryon-regen').addEventListener('click', () => renderCurrentTryOn({ force: true }));
  $('#lab-tryon-instant').addEventListener('click', renderQuickLayeredPreview);
  $('#lab-tryon-toggle-before').addEventListener('click', () => {
    if (!state.tryOnResult) return;
    state.tryOnViewAfter = !state.tryOnViewAfter;
    $('#lab-tryon-img').src = state.tryOnViewAfter
      ? state.tryOnResult.afterUrl
      : state.tryOnResult.beforeUrl;
    syncLabTryOnDock(state.tryOnResult.mode);
  });
  $('#lab-tryon-toggle-mode').addEventListener('click', () => {
    if (!state.persona.fullBodyCutoutUrl) return;
    state.tryOnMode = state.tryOnMode === 'persona' ? 'mannequin' : 'persona';
    renderCurrentTryOn({ force: false });
  });
  $('#lab-tryon-save').addEventListener('click', saveCurrentCanvasFit);
  $('#lab-tryon-download').addEventListener('click', () => {
    if (!state.tryOnResult?.afterUrl) return;
    const isJpeg = state.tryOnResult.afterUrl.startsWith('data:image/jpeg');
    const link = document.createElement('a');
    link.download = `fitlab-look-${Date.now()}.${isJpeg ? 'jpg' : 'png'}`;
    link.href = state.tryOnResult.afterUrl;
    link.click();
    showToast('Look saved');
  });

  // Modals close
  $('#picker-close').addEventListener('click', closeAddPicker);
  $('#add-picker-modal').addEventListener('click', (e) => { if (e.target.id === 'add-picker-modal') closeAddPicker(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#add-picker-modal').hidden) closeAddPicker();
    if (e.key === 'Escape' && !$('#info-modal').hidden) closeInfoModal();
  });
  $('#info-modal-close').addEventListener('click', () => closeInfoModal());
  $('#info-modal').addEventListener('click', (e) => { if (e.target.id === 'info-modal') closeInfoModal(); });

  // Quick Add Picker (instant camera / multi-photo gallery / sample shirt)
  $('#add-camera-input').addEventListener('change', (e) => {
    enqueueAnalysisFiles(e.target.files, 'Camera');
    e.target.value = '';
  });
  $('#add-gallery-input').addEventListener('change', (e) => {
    enqueueAnalysisFiles(e.target.files, 'Gallery');
    e.target.value = '';
  });
  $('#add-sample-btn').addEventListener('click', () => {
    enqueueAnalysisUrl('/public/assets/add/shirt.jpg', state.pickerShelf, 'Sample');
  });

  // Floating Pocket AI Analyser dismiss + smooth pointer drag
  const pocket = $('#ai-pocket');
  $('#pocket-close-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    state.pocketDismissed = true;
    syncPocketVisibility();
    if (state.analyzerRunning) showToast('Still analyzing in background…');
  });

  let pocketDrag = null;
  let dragRafId = 0;
  let pendingDragPos = null;

  const flushPocketDrag = () => {
    dragRafId = 0;
    if (!pendingDragPos || !pocketDrag) return;
    clampAndApplyPocketPos(pendingDragPos.x, pendingDragPos.y, true);
  };

  const startPocketDrag = (clientX, clientY, target, id = null) => {
    if (target && target.closest && target.closest('#pocket-close-btn')) return false;
    const base = state.pocketPos && typeof state.pocketPos.x === 'number'
      ? state.pocketPos
      : getDefaultPocketPos();
    pocketDrag = {
      id,
      startX: clientX,
      startY: clientY,
      origX: base.x,
      origY: base.y,
    };
    pocket.classList.add('is-dragging');
    applyPocketTransform(base.x, base.y, true);
    return true;
  };

  const movePocketDrag = (clientX, clientY) => {
    if (!pocketDrag) return;
    pendingDragPos = {
      x: pocketDrag.origX + (clientX - pocketDrag.startX),
      y: pocketDrag.origY + (clientY - pocketDrag.startY),
    };
    if (!dragRafId) {
      dragRafId = requestAnimationFrame(flushPocketDrag);
    }
  };

  const endPocketDrag = () => {
    if (!pocketDrag) return;
    if (dragRafId) {
      cancelAnimationFrame(dragRafId);
      dragRafId = 0;
    }
    if (pendingDragPos) {
      clampAndApplyPocketPos(pendingDragPos.x, pendingDragPos.y, false);
      pendingDragPos = null;
    } else if (state.pocketPos) {
      applyPocketTransform(state.pocketPos.x, state.pocketPos.y, false);
    }
    pocket.classList.remove('is-dragging');
    pocketDrag = null;
  };

  if (window.PointerEvent) {
    pocket.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      if (startPocketDrag(e.clientX, e.clientY, e.target, e.pointerId)) {
        e.preventDefault();
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (!pocketDrag) return;
      if (pocketDrag.id !== null && e.pointerId !== pocketDrag.id) return;
      e.preventDefault();
      movePocketDrag(e.clientX, e.clientY);
    }, { passive: false });
    window.addEventListener('pointerup', (e) => {
      if (!pocketDrag) return;
      if (pocketDrag.id !== null && e.pointerId !== pocketDrag.id) return;
      endPocketDrag();
    });
    window.addEventListener('pointercancel', endPocketDrag);
  } else {
    pocket.addEventListener('touchstart', (e) => {
      if (!e.touches || !e.touches.length) return;
      const t = e.touches[0];
      if (startPocketDrag(t.clientX, t.clientY, e.target, t.identifier)) {
        e.preventDefault();
      }
    }, { passive: false });
    window.addEventListener('touchmove', (e) => {
      if (!pocketDrag || !e.touches || !e.touches.length) return;
      const t = [...e.touches].find((item) => item.identifier === pocketDrag.id) || e.touches[0];
      e.preventDefault();
      movePocketDrag(t.clientX, t.clientY);
    }, { passive: false });
    window.addEventListener('touchend', endPocketDrag);
    window.addEventListener('touchcancel', endPocketDrag);
  }

  // Top In-App Completion Notification Banner (all tabs)
  $('#done-banner-view').addEventListener('click', () => {
    hideDoneBanner();
    if (!state.lastAddedItemId) return;
    const item = state.wardrobe.find((w) => w.id === state.lastAddedItemId);
    if (item) {
      setNav('home');
      setHomeTab('wardrobe');
      const shelfEl = document.querySelector(`.shelf[data-shelf-id="${item.shelf}"]`);
      if (shelfEl && typeof shelfEl.scrollIntoView === 'function') {
        shelfEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      openItemSheet(item.id);
    }
  });
  $('#done-banner-close').addEventListener('click', hideDoneBanner);

  window.addEventListener('resize', () => {
    positionDockTraveller();
    if (state.nav === 'lab' && state.labTab === 'canvas') renderLabCanvas();
    if (state.nav === 'home' && state.pocketPos && !pocket.hidden) {
      clampAndApplyPocketPos(state.pocketPos.x, state.pocketPos.y, false);
    }
  });
}

init().catch((err) => {
  console.error('FITLAB init error:', err);
  showToast('Failed to load FITLAB resources');
});
