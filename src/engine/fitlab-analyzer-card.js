/**
 * Fitlab Analysing Card & Frameless Launch Rail
 * - `variant: 'pocket'`: compact draggable card with non-cropped garment photo, scan beam,
 *   even one-by-one hanging rail (16/36/56/76/96%), real stage captions, and BACKWARD countdown timer.
 * - `variant: 'splash'`: bespoke frameless clothes-rail laid directly on the frosted launch screen
 *   (no duplicated white card chrome).
 * - NO demo() and NO bundled sample photo.
 */

const HANGER =
  '<path d="M30 15 V9 a4.5 4.5 0 1 0 -4.5 -4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>';
const SHOULDERS =
  '<path d="M30 15 L9 25 H51 Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>';

const GARMENTS = [
  {
    name: 'T-shirt',
    art:
      SHOULDERS +
      '<path d="M20 22 L8 28 L4 41 L13 44 L15 37 V72 H45 V37 L47 44 L56 41 L52 28 L40 22 Q30 31 20 22Z" fill="#fba566"/>',
  },
  {
    name: 'Trousers',
    art:
      SHOULDERS +
      '<path d="M13 25 H47 L51 86 H35 L30 46 L25 86 H9Z" fill="#5cc3ea"/><path d="M13 31 H47" stroke="#fff" stroke-width="1.2"/>',
  },
  {
    name: 'Dress',
    art:
      SHOULDERS +
      '<path d="M22 21 H18 L21 41 L7 84 H53 L39 41 L42 21 H38 Q30 32 22 21Z" fill="#f48fc0"/><path d="M21 41 H39" stroke="currentColor" stroke-width="1.4"/>',
  },
  {
    name: 'Coat',
    art:
      SHOULDERS +
      '<path d="M20 22 L6 30 L4 68 L12 69 L14 45 V86 H46 V45 L48 69 L56 68 L54 30 L40 22 L30 42Z" fill="#8fcf6b"/><path d="M30 42 V86" stroke="#fff" stroke-width="1.2"/>',
  },
  {
    name: 'Bag',
    art:
      '<path d="M19 46 Q30 6 41 46" fill="none" stroke="#9254de" stroke-width="2.4"/><path d="M11 44 H49 L53 82 H7Z" fill="#9254de"/>',
  },
];

// Even thresholds across 0->100 so garments visibly hang one after another
export const GARMENT_THRESHOLDS = [16, 36, 56, 76, 96];

export const ANALYZER_STEPS = [
  [20, 'Reading garment photo'],
  [40, 'Finding garment edges'],
  [60, 'Removing background'],
  [80, 'Reading colour & pattern'],
  [100, 'Saving to your shelf'],
];

export const SPLASH_STEPS = [
  [20, 'Opening your glass closet'],
  [40, 'Loading 159 Sanzo Wada hues'],
  [60, 'Preparing 348 colour harmonies'],
  [80, 'Calibrating studio mannequin'],
  [100, 'Your wardrobe is ready'],
];

export function mountFitlabAnalyzer(root, options = {}) {
  const isSplash = options.variant === 'splash';
  const steps = Array.isArray(options.steps) && options.steps.length
    ? options.steps
    : isSplash
      ? SPLASH_STEPS
      : ANALYZER_STEPS;
  const readyLabel = options.readyLabel || (isSplash ? 'Your wardrobe is ready' : 'Added to your closet');
  const subtitle = options.subtitle || (isSplash ? 'Loading Studio' : 'AI stylist');

  const garmentsHtml = GARMENTS.map((g, i) => {
    const left = 10 + i * 20;
    const swayDelay = (0.95 + i * 0.25).toFixed(2);
    return (
      `<div class="fl-garment" style="left:${left}%">` +
      `<svg viewBox="0 0 60 90" role="img" aria-label="${g.name}" style="animation-delay:0s,${swayDelay}s">` +
      `${HANGER}${g.art}</svg></div>`
    );
  }).join('');

  const photoHtml = isSplash
    ? ''
    : '<div class="fl-photo">' +
        '<img alt="Photo being analysed" draggable="false" />' +
        '<div class="fl-scan" aria-hidden="true"></div>' +
        '<span class="fl-corner tl" aria-hidden="true"></span>' +
        '<span class="fl-corner tr" aria-hidden="true"></span>' +
        '<span class="fl-corner bl" aria-hidden="true"></span>' +
        '<span class="fl-corner br" aria-hidden="true"></span>' +
        '<p class="fl-pill"><span class="fl-dot"></span><span class="fl-status">Analysing</span></p>' +
      '</div>';

  const headHtml = isSplash
    ? ''
    : `<div class="fl-head"><p class="fl-name"></p><p class="fl-caps">${subtitle}</p></div>`;

  root.innerHTML =
    `<section class="fl-card${isSplash ? ' fl-card-splash' : ' fl-card-pocket'}" aria-label="${isSplash ? 'Loading FITLAB' : 'Photo analysis'}">` +
      photoHtml +
      '<div class="fl-body">' +
        headHtml +
        '<div class="fl-rail" role="progressbar" aria-label="Styling your wardrobe" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
          '<div class="fl-track"></div>' +
          '<div class="fl-fill"></div>' +
          '<div class="fl-cap l"></div>' +
          '<div class="fl-cap r"></div>' +
          garmentsHtml +
          '<div class="fl-spark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 0 C12.8 7.5 16.5 11.2 24 12 C16.5 12.8 12.8 16.5 12 24 C11.2 16.5 7.5 12.8 0 12 C7.5 11.2 11.2 7.5 12 0Z" fill="#9254de"/></svg></div>' +
        '</div>' +
        '<p class="fl-label" aria-live="polite"></p>' +
        '<div class="fl-stats">' +
          '<div><p class="fl-caps fl-time-caption">Time left</p><p class="fl-num fl-time" role="timer" aria-label="Estimated time remaining"><span class="fl-seconds">0.0</span><span class="fl-unit">s</span></p></div>' +
          '<p class="fl-num"><span class="fl-percent">0</span><span class="fl-unit">%</span></p>' +
        '</div>' +
      '</div>' +
    '</section>';

  const q = (sel) => root.querySelector(sel);
  const card = q('.fl-card');
  const img = q('img');
  const fill = q('.fl-fill');
  const spark = q('.fl-spark');
  const rail = q('.fl-rail');
  const label = q('.fl-label');
  const seconds = q('.fl-seconds');
  const percentEl = q('.fl-percent');
  const status = q('.fl-status');
  const caption = q('.fl-time-caption');
  const nameEl = q('.fl-name');
  const garments = root.querySelectorAll('.fl-garment');

  let done = false;
  let expectedSec = 8.0;
  let lastShownRemaining = 8.0;

  if (nameEl) nameEl.textContent = options.name || 'Fitlab';
  if (img && options.photoUrl) img.src = options.photoUrl;

  function setPhoto(url) {
    if (img && url) img.src = url;
  }

  /**
   * Update the clothes-rail progress, hanging one garment at each threshold,
   * and display the BACKWARD countdown remaining time (never jumps wildly upward).
   */
  function setProgress(value, meta = null) {
    const opts = typeof meta === 'string' ? { label: meta } : (meta || {});
    const p = Math.max(0, Math.min(100, Number(value) || 0));
    const percent = Math.round(p);
    fill.style.width = `${p}%`;
    spark.style.left = `${p}%`;
    rail.setAttribute('aria-valuenow', String(percent));
    percentEl.textContent = String(percent);

    // Strictly one dress after another at 16, 36, 56, 76, 96%
    for (let i = 0; i < garments.length; i++) {
      garments[i].classList.toggle('is-on', p >= GARMENT_THRESHOLDS[i]);
    }

    const nowDone = percent >= 100;
    if (nowDone) {
      label.textContent = opts.label || readyLabel;
      seconds.textContent = '0.0';
      lastShownRemaining = 0;
    } else {
      if (opts.label) {
        label.textContent = opts.label;
      } else {
        for (let s = 0; s < steps.length; s++) {
          if (percent < steps[s][0]) {
            label.textContent = `${steps[s][1]}…`;
            break;
          }
        }
      }
      const rawRem = typeof opts.remainingSec === 'number'
        ? opts.remainingSec
        : Math.max(0.2, ((100 - p) / 100) * expectedSec);
      const nextRem = opts.recalibrate
        ? Math.max(0.5, rawRem)
        : Math.max(0.2, Math.min(lastShownRemaining, rawRem));
      lastShownRemaining = nextRem;
      seconds.textContent = nextRem.toFixed(1);
    }

    if (nowDone && !done) {
      done = true;
      card.classList.add('is-done');
      if (status) status.textContent = 'Analysed';
      caption.textContent = 'Ready';
      if (typeof options.onDone === 'function') {
        options.onDone();
      }
    }
  }

  function start(photoUrl = null, startOpts = {}) {
    done = false;
    expectedSec = Math.max(2.0, Number(startOpts.expectedSec) || 8.0);
    lastShownRemaining = expectedSec;
    card.classList.remove('is-done');
    if (img && photoUrl) img.src = photoUrl;
    if (status) status.textContent = 'Analysing';
    caption.textContent = 'Time left';
    seconds.textContent = expectedSec.toFixed(1);
    setProgress(0, { remainingSec: expectedSec });
  }

  function finish(finalPhotoUrl = null, finalLabel = null) {
    if (img && finalPhotoUrl) img.src = finalPhotoUrl;
    setProgress(100, { label: finalLabel, remainingSec: 0 });
  }

  return {
    start,
    setProgress,
    finish,
    setPhoto,
    reset() {
      done = false;
      card.classList.remove('is-done');
      lastShownRemaining = expectedSec;
      setProgress(0, { remainingSec: expectedSec });
    },
    isDone: () => done,
  };
}
