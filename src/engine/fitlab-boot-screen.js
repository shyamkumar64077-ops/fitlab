/**
 * FITLAB Opening Boot Screen (Faithful to user's Lovable `/opening` design)
 * - Erlenmeyer Lab flask SVG filled with 5 pastel layers (peach, sky, rose, leaf, violet)
 * - Rising wavy liquid meniscus + 2 rising bubbles + 2 twinkling 4-point sparkles
 * - Tailor's measuring-tape ruler progress bar (0 · 20 · 40 · 60 · 80 · 100) + needle
 * - Driven by REAL app boot preloading stages (Wada JSON, IndexedDB persona,
 *   mannequin & garment image decoding, off-screen view rendering, Web Worker warmup)
 */

export const BOOT_STEPS = [
  [20, 'Warming up the Lab'],
  [40, 'Unfolding your wardrobe'],
  [60, "Mixing today's colours"],
  [80, 'Measuring the fit'],
  [100, 'Pressing the final look'],
];

const SPARK_PATH =
  'M12 0 C12.8 7.5 16.5 11.2 24 12 C16.5 12.8 12.8 16.5 12 24 C11.2 16.5 7.5 12.8 0 12 C7.5 11.2 11.2 7.5 12 0Z';

function buildRulerTicksHtml() {
  const ticks = [];
  for (let i = 0; i <= 20; i++) {
    const left = (2 + i * 4.8).toFixed(1);
    const isMajor = i % 4 === 0;
    ticks.push(
      `<span class="flb-tick${isMajor ? ' is-major' : ''}" style="left:${left}%"></span>`,
    );
  }
  return ticks.join('');
}

export function mountFitlabBootScreen(root) {
  const labels = [0, 20, 40, 60, 80, 100]
    .map((n) => `<span>${n}</span>`)
    .join('');

  root.innerHTML =
    '<section class="flb-screen" aria-label="Opening screen">' +
      '<div class="flb-flask-wrap" aria-hidden="true">' +
        `<svg class="flb-spark flb-spark-lg" viewBox="0 0 24 24"><path d="${SPARK_PATH}"/></svg>` +
        `<svg class="flb-spark flb-spark-sm" viewBox="0 0 24 24"><path d="${SPARK_PATH}"/></svg>` +
        '<svg class="flb-flask" viewBox="0 0 120 142">' +
          '<defs>' +
            '<clipPath id="flb-flask-clip">' +
              '<path d="M49 23 H71 V58 L102 122 Q106 132 96 132 H24 Q14 132 18 122 L49 58 Z" />' +
            '</clipPath>' +
            '<radialGradient id="flb-base-shadow" cx="50%" cy="50%" r="50%">' +
              '<stop offset="0%" stop-color="#1b2238" stop-opacity="0.22" />' +
              '<stop offset="65%" stop-color="#1b2238" stop-opacity="0.08" />' +
              '<stop offset="100%" stop-color="#1b2238" stop-opacity="0" />' +
            '</radialGradient>' +
            '<linearGradient id="flb-wall-shade" x1="0%" y1="0%" x2="100%" y2="0%">' +
              '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />' +
              '<stop offset="18%" stop-color="#ffffff" stop-opacity="0.16" />' +
              '<stop offset="50%" stop-color="#ffffff" stop-opacity="0" />' +
              '<stop offset="86%" stop-color="#1c2540" stop-opacity="0.05" />' +
              '<stop offset="100%" stop-color="#ffffff" stop-opacity="0.34" />' +
            '</linearGradient>' +
            '<linearGradient id="flb-spec-left" x1="0%" y1="0%" x2="0%" y2="100%">' +
              '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.72" />' +
              '<stop offset="55%" stop-color="#ffffff" stop-opacity="0.32" />' +
              '<stop offset="100%" stop-color="#ffffff" stop-opacity="0.06" />' +
            '</linearGradient>' +
            '<linearGradient id="flb-spec-right" x1="0%" y1="0%" x2="0%" y2="100%">' +
              '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.5" />' +
              '<stop offset="100%" stop-color="#ffffff" stop-opacity="0.04" />' +
            '</linearGradient>' +
            '<linearGradient id="flb-liquid-depth" x1="0%" y1="0%" x2="0%" y2="100%">' +
              '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.18" />' +
              '<stop offset="70%" stop-color="#11182c" stop-opacity="0" />' +
              '<stop offset="100%" stop-color="#11182c" stop-opacity="0.14" />' +
            '</linearGradient>' +
          '</defs>' +
          '<ellipse class="flb-flask-shadow" cx="60" cy="136.5" rx="41" ry="4.6" fill="url(#flb-base-shadow)" />' +
          '<path class="flb-flask-bg" d="M48 22 H72 V58 L104 122 Q108 134 96 134 H24 Q12 134 16 122 L48 58 Z" />' +
          '<g clip-path="url(#flb-flask-clip)">' +
            '<rect class="flb-band-peach" x="0" y="113" width="120" height="22" />' +
            '<rect class="flb-band-sky" x="0" y="92" width="120" height="22" />' +
            '<rect class="flb-band-rose" x="0" y="71" width="120" height="22" />' +
            '<rect class="flb-band-leaf" x="0" y="50" width="120" height="22" />' +
            '<rect class="flb-band-violet" x="0" y="29" width="120" height="22" />' +
            '<rect x="0" y="23" width="120" height="111" fill="url(#flb-liquid-depth)" pointer-events="none" />' +
            '<circle class="flb-bubble flb-b1" cx="60" cy="128" r="1.8" />' +
            '<circle class="flb-bubble flb-b2" cx="74" cy="128" r="2.2" />' +
            '<g class="flb-meniscus" transform="translate(0 134)">' +
              '<rect class="flb-mask-fill" x="-40" y="-140" width="200" height="142" />' +
              '<path class="flb-wave wave-slide" d="M-40 -1 H160 V2 Q150 6 140 2 T120 2 T100 2 T80 2 T60 2 T40 2 T20 2 T0 2 T-20 2 T-40 2 Z" />' +
              '<path class="flb-wave-glint" d="M16 1.5 Q38 -0.8 60 1.4 T104 1.2" fill="none" stroke="rgba(255,255,255,0.72)" stroke-width="1.3" stroke-linecap="round" />' +
            '</g>' +
            '<rect x="14" y="22" width="92" height="112" fill="url(#flb-wall-shade)" pointer-events="none" />' +
            '<path class="flb-flask-glint" d="M52.5 29 V57 Q52.5 60 51 63 L26.5 113 Q23.5 119 26 123 Q28.5 126.5 34.5 127.2 Q29.5 124.2 31.8 117.5 L54.8 66 Q56.2 62 56.2 58 V29 Z" fill="url(#flb-spec-left)" pointer-events="none" />' +
            '<path class="flb-flask-glint" d="M68.2 31 V56.5 Q68.2 59.5 69.8 62.5 L94.2 112.5 Q96.4 117 94.8 121.2" fill="none" stroke="url(#flb-spec-right)" stroke-width="2.1" stroke-linecap="round" pointer-events="none" />' +
            '<path d="M27 128.8 Q60 132 93 128.8" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="1.2" stroke-linecap="round" pointer-events="none" />' +
          '</g>' +
          '<path class="flb-flask-outline" d="M48 22 H72 V58 L104 122 Q108 134 96 134 H24 Q12 134 16 122 L48 58 Z" />' +
          '<ellipse class="flb-flask-lip" cx="60" cy="22" rx="15.2" ry="2.8" fill="rgba(255,255,255,0.34)" stroke="rgba(255,255,255,0.72)" stroke-width="0.9" />' +
          '<path class="flb-flask-rim" d="M43 22 H77" />' +
          '<path class="flb-flask-ticks" d="M77.5 76 H82 M83.5 88 H89 M88.5 100 H95.5 M95 112 H101.5" />' +
        '</svg>' +
      '</div>' +
      '<h1 class="flb-title">FITLAB</h1>' +
      '<p class="flb-sub">AI wardrobe stylist</p>' +
      '<div class="flb-ruler-wrap" role="progressbar" aria-label="Opening FITLAB" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
        '<div class="flb-ruler-track">' +
          '<div class="flb-ruler-fill"></div>' +
          '<div class="flb-ruler-needle"></div>' +
          `<div class="flb-ruler-ticks" aria-hidden="true">${buildRulerTicksHtml()}</div>` +
        '</div>' +
        `<div class="flb-ruler-labels" aria-hidden="true">${labels}</div>` +
      '</div>' +
      '<div class="flb-foot">' +
        '<p class="flb-step" aria-live="polite">Warming up the Lab…</p>' +
        '<p class="flb-pct"><span class="flb-pct-num">0</span><span class="flb-pct-unit">%</span></p>' +
      '</div>' +
    '</section>';

  const q = (sel) => root.querySelector(sel);
  const screen = q('.flb-screen');
  const meniscus = q('.flb-meniscus');
  const wave = q('.flb-wave');
  const rulerWrap = q('.flb-ruler-wrap');
  const rulerFill = q('.flb-ruler-fill');
  const rulerNeedle = q('.flb-ruler-needle');
  const stepEl = q('.flb-step');
  const pctNum = q('.flb-pct-num');

  let done = false;

  function setProgress(value, customLabel = null) {
    const p = Math.max(0, Math.min(100, Number(value) || 0));
    const percent = Math.round(p);

    // Liquid level rises from y=134 (empty) up to y=30 (top of violet neck band)
    const levelY = 134 - (p / 100) * 104;
    meniscus.setAttribute('transform', `translate(0 ${levelY.toFixed(2)})`);

    rulerWrap.setAttribute('aria-valuenow', String(percent));
    rulerFill.style.width = `${p}%`;
    rulerNeedle.style.left = `max(5px, ${p}%)`;
    pctNum.textContent = String(percent);

    if (percent >= 100) {
      stepEl.textContent = customLabel || 'Welcome to Fitlab';
      if (!done) {
        done = true;
        screen.classList.add('is-done');
        wave.classList.remove('wave-slide');
      }
    } else if (customLabel) {
      stepEl.textContent = customLabel;
    } else {
      for (let i = 0; i < BOOT_STEPS.length; i++) {
        if (percent < BOOT_STEPS[i][0]) {
          stepEl.textContent = `${BOOT_STEPS[i][1]}…`;
          break;
        }
      }
    }
  }

  function finish() {
    setProgress(100, 'Welcome to Fitlab');
  }

  return {
    setProgress,
    finish,
    isDone: () => done,
  };
}
