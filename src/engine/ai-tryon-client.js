/**
 * FITLAB Real AI Virtual Try-On Engine (Silent Multi-Mirror Cascade)
 *
 * Calls live open-source diffusion try-on models directly from the browser over CORS
 * with zero API keys required and zero technical/model names exposed to the UI:
 *   - 4 live FASHN VTON v1.5 zero-a10g mirrors (routes around busy queues silently)
 *   - Leffa zero-a10g diffusion fallback
 *
 * Multi-garment outfits run sequentially (bottom -> dress -> top -> outerwear) so
 * every piece drapes naturally onto the mannequin with realistic folds & lighting.
 */

export const HF_TOKEN_KEY = 'fitlab_hf_token';
export const TRYON_MODEL_KEY = 'fitlab_tryon_model';

export const TRYON_MODELS = [
  {
    id: 'fashn-main',
    family: 'fashn',
    baseUrl: 'https://fashn-ai-fashn-vton-1-5.hf.space',
    apiPrefix: '/gradio_api',
    apiName: 'try_on',
    fallbackFnIndex: 2,
  },
  {
    id: 'fashn-merve',
    family: 'fashn',
    baseUrl: 'https://merve-fashn-vton-1-5.hf.space',
    apiPrefix: '/gradio_api',
    apiName: 'try_on',
    fallbackFnIndex: 2,
  },
  {
    id: 'fashn-nymbo',
    family: 'fashn',
    baseUrl: 'https://nymbo-fashn-vton-1-5.hf.space',
    apiPrefix: '/gradio_api',
    apiName: 'try_on',
    fallbackFnIndex: 2,
  },
  {
    id: 'fashn-hmajid',
    family: 'fashn',
    baseUrl: 'https://hmajid2301-fashn-vton-1-5.hf.space',
    apiPrefix: '/gradio_api',
    apiName: 'try_on',
    fallbackFnIndex: 2,
  },
  {
    id: 'leffa-main',
    family: 'leffa',
    baseUrl: 'https://franciszzj-leffa.hf.space',
    apiPrefix: '/gradio_api',
    apiName: 'leffa_predict_vt',
    fallbackFnIndex: 2,
  },
];

export function readHfToken() {
  try {
    const raw = (localStorage.getItem(HF_TOKEN_KEY) || '').trim();
    return raw.startsWith('hf_') ? raw : '';
  } catch {
    return '';
  }
}

export function getModelOrder() {
  return [...TRYON_MODELS];
}

/**
 * Map a FITLAB wardrobe item to category labels for the try-on pipeline.
 */
export function mapGarmentCategory(item) {
  const cat = String(item?.category || '').toLowerCase();
  const shape = String(item?.shape || '').toLowerCase();
  const name = String(item?.name || '').toLowerCase();

  if (shape.includes('dress') || shape.includes('jumpsuit') || /\b(dress|gown|jumpsuit|romper)\b/.test(name)) {
    return { kind: 'one-piece', fashn: 'one-pieces', leffa: 'dresses' };
  }
  if (cat === 'bottom') {
    return { kind: 'bottom', fashn: 'bottoms', leffa: 'lower_body' };
  }
  if (cat === 'outerwear') {
    return { kind: 'outerwear', fashn: 'tops', leffa: 'upper_body' };
  }
  if (cat === 'top') {
    return { kind: 'top', fashn: 'tops', leffa: 'upper_body' };
  }
  return null;
}

/**
 * Find the largest contiguous truthy run in a row mask (ignores detached/outstretched sleeves).
 */
export function largestOpaqueRun(rowMask) {
  let bestLen = 0;
  let bestStart = 0;
  let bestEnd = 0;
  let inRun = false;
  let start = 0;
  for (let i = 0; i < rowMask.length; i += 1) {
    if (rowMask[i] && !inRun) {
      start = i;
      inRun = true;
    } else if (!rowMask[i] && inRun) {
      const len = i - start;
      if (len > bestLen) {
        bestLen = len;
        bestStart = start;
        bestEnd = i - 1;
      }
      inRun = false;
    }
  }
  if (inRun) {
    const len = rowMask.length - start;
    if (len > bestLen) {
      bestLen = len;
      bestStart = start;
      bestEnd = rowMask.length - 1;
    }
  }
  return { len: bestLen, start: bestStart, end: bestEnd };
}

function medianNum(arr, fallback) {
  if (!arr.length) return fallback;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Locate the true vertical placket center and torso core width of a garment cutout.
 * Using largest contiguous horizontal spans ignores asymmetrical outstretched sleeves.
 */
export function analyzeGarmentTorso(rgba, width, height) {
  const neckCenters = [];
  const torsoCenters = [];
  const torsoWidths = [];
  const rowBuf = new Uint8Array(width);

  const yNeckLo = Math.max(0, Math.floor(height * 0.03));
  const yNeckHi = Math.min(height, Math.floor(height * 0.20));
  const yTorsoLo = Math.max(0, Math.floor(height * 0.56));
  const yTorsoHi = Math.min(height, Math.floor(height * 0.90));

  for (let y = yNeckLo; y < yNeckHi; y += 1) {
    const off = y * width * 4;
    for (let x = 0; x < width; x += 1) rowBuf[x] = rgba[off + x * 4 + 3] >= 40 ? 1 : 0;
    const run = largestOpaqueRun(rowBuf);
    if (run.len > width * 0.12) neckCenters.push((run.start + run.end) / 2);
  }
  const neckCx = medianNum(neckCenters, width / 2);

  for (let y = yTorsoLo; y < yTorsoHi; y += 1) {
    const off = y * width * 4;
    for (let x = 0; x < width; x += 1) rowBuf[x] = rgba[off + x * 4 + 3] >= 40 ? 1 : 0;
    const runs = [];
    let inRun = false;
    let start = 0;
    for (let x = 0; x < width; x += 1) {
      if (rowBuf[x] && !inRun) {
        start = x;
        inRun = true;
      } else if (!rowBuf[x] && inRun) {
        runs.push({ len: x - start, start, end: x - 1 });
        inRun = false;
      }
    }
    if (inRun) runs.push({ len: width - start, start, end: width - 1 });

    // Bridge two front panels separated by an open-front placket near neckCx
    const significant = runs.filter((r) => r.len >= width * 0.08);
    let chosen = null;
    const leftOfNeck = significant.filter((r) => r.end <= neckCx + width * 0.08 && r.start < neckCx);
    const rightOfNeck = significant.filter((r) => r.start >= neckCx - width * 0.08 && r.end > neckCx);
    if (leftOfNeck.length && rightOfNeck.length) {
      const lp = leftOfNeck[leftOfNeck.length - 1];
      const rp = rightOfNeck[0];
      if (lp !== rp && (rp.start - lp.end) <= width * 0.28) {
        chosen = { start: lp.start, end: rp.end, len: rp.end - lp.start + 1 };
      }
    }
    if (!chosen) {
      chosen = significant.reduce((best, r) => (r.len > (best?.len || 0) ? r : best), null);
    }
    if (chosen && chosen.len > width * 0.22) {
      torsoCenters.push((chosen.start + chosen.end) / 2);
      torsoWidths.push(chosen.len);
    }
  }

  const hemCx = medianNum(torsoCenters, neckCx);
  const placketX = Math.max(
    Math.round(width * 0.2),
    Math.min(Math.round(width * 0.8), Math.round(0.45 * neckCx + 0.55 * hemCx)),
  );
  const coreWidth = medianNum(torsoWidths, width * 0.62);

  // Measure whether an outerwear jacket is already open down the center placket
  const cxLo = Math.max(0, Math.floor(placketX - coreWidth * 0.06));
  const cxHi = Math.min(width, Math.ceil(placketX + coreWidth * 0.06));
  const yOpenLo = Math.max(0, Math.floor(height * 0.24));
  const yOpenHi = Math.min(height, Math.floor(height * 0.86));
  let total = 0;
  let openPx = 0;
  for (let y = yOpenLo; y < yOpenHi; y += 2) {
    for (let x = cxLo; x < cxHi; x += 2) {
      total += 1;
      if (rgba[(y * width + x) * 4 + 3] < 80) openPx += 1;
    }
  }
  const openRatio = total > 0 ? openPx / total : 0;

  return { placketX, coreWidth, openRatio };
}

/**
 * Filter & sort wearable garments for sequential passes:
 * bottom -> one-piece -> top -> outerwear
 */
export function selectAndOrderVtonItems(items = []) {
  const rank = { bottom: 1, 'one-piece': 2, top: 3, outerwear: 4 };
  const mapped = [];
  const skipped = [];
  for (const item of items) {
    const src = item?.imageDataUrl || item?.imageUrl;
    const catInfo = mapGarmentCategory(item);
    if (!src || !catInfo) {
      skipped.push(item);
      continue;
    }
    mapped.push({ item, src, catInfo, order: rank[catInfo.kind] || 9 });
  }
  mapped.sort((a, b) => a.order - b.order);
  return { wearable: mapped, skipped };
}

/**
 * Build non-conflicting try-on passes so an outerwear layer NEVER overwrites a shirt
 * with a hallucinated white tee:
 *   - Deduplicates multiple items in the same slot (keeps topmost/last canvas item).
 *   - Combines `top` + `outerwear` into a single `layered-top` open-jacket-over-shirt pass.
 */
export function planTryOnPasses(items = []) {
  const slots = { bottom: null, 'one-piece': null, top: null, outerwear: null };
  const skipped = [];

  for (const item of items) {
    const src = item?.imageDataUrl || item?.imageUrl;
    const catInfo = mapGarmentCategory(item);
    if (!src || !catInfo) {
      skipped.push(item);
      continue;
    }
    slots[catInfo.kind] = { item, src, catInfo };
  }

  const passes = [];
  if (slots['one-piece']) {
    passes.push({
      kind: 'one-piece',
      catInfo: slots['one-piece'].catInfo,
      src: slots['one-piece'].src,
      items: [slots['one-piece'].item],
    });
  } else {
    if (slots.bottom) {
      passes.push({
        kind: 'bottom',
        catInfo: slots.bottom.catInfo,
        src: slots.bottom.src,
        items: [slots.bottom.item],
      });
    }
    if (slots.top && slots.outerwear) {
      passes.push({
        kind: 'layered-top',
        catInfo: { kind: 'layered-top', fashn: 'tops', leffa: 'upper_body' },
        topSrc: slots.top.src,
        outerwearSrc: slots.outerwear.src,
        items: [slots.top.item, slots.outerwear.item],
      });
    } else if (slots.top) {
      passes.push({
        kind: 'top',
        catInfo: slots.top.catInfo,
        src: slots.top.src,
        items: [slots.top.item],
      });
    } else if (slots.outerwear) {
      passes.push({
        kind: 'outerwear',
        catInfo: slots.outerwear.catInfo,
        src: slots.outerwear.src,
        items: [slots.outerwear.item],
      });
    }
  }

  return { passes, skipped };
}

/**
 * Parse a Gradio SSE data chunk into JSON events.
 */
export function parseSseEvents(text) {
  const events = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const raw = trimmed.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      events.push(JSON.parse(raw));
    } catch { /* ignore partial chunk */ }
  }
  return events;
}

export function isQuotaErrorMessage(msg) {
  const s = String(msg || '').toLowerCase();
  return s.includes('zerogpu quota') || s.includes('quota exceeded') || s.includes('rate limit') || s.includes('too many requests');
}

function buildAuthHeaders(hfToken) {
  const headers = {};
  if (hfToken && hfToken.startsWith('hf_')) {
    headers.Authorization = `Bearer ${hfToken}`;
  }
  return headers;
}

function combineSignals(sigA, timeoutMs) {
  if (typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.any([sigA, AbortSignal.timeout(timeoutMs)]);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'TimeoutError')), timeoutMs);
  sigA.addEventListener('abort', () => { clearTimeout(timer); ctrl.abort(sigA.reason); }, { once: true });
  return ctrl.signal;
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    if (/^https?:/i.test(src)) im.crossOrigin = 'anonymous';
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('Could not load image'));
    im.src = src;
  });
}

function canvasToJpegBlob(canvas, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Export failed'))),
      'image/jpeg',
      quality,
    );
  });
}

async function prepareStudioJpegBlob(src, { bgColor = '#f5f4fa', pad = 28, targetW = 768, targetH = 1024 } = {}) {
  const im = await loadImageElement(src);
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, targetW, targetH);

  const availW = targetW - pad * 2;
  const availH = targetH - pad * 2;
  const scale = Math.min(availW / Math.max(1, im.width), availH / Math.max(1, im.height));
  const dw = Math.max(1, Math.round(im.width * scale));
  const dh = Math.max(1, Math.round(im.height * scale));
  const dx = Math.round((targetW - dw) / 2);
  const dy = Math.round((targetH - dh) / 2);
  ctx.drawImage(im, dx, dy, dw, dh);
  return canvasToJpegBlob(canvas, 0.92);
}

function cropGarmentToCanvas(img) {
  const sw = Math.max(1, img.naturalWidth || img.width);
  const sh = Math.max(1, img.naturalHeight || img.height);
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(img, 0, 0, sw, sh);
  const rgba = tctx.getImageData(0, 0, sw, sh).data;

  let minX = sw;
  let minY = sh;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < sh; y += 2) {
    for (let x = 0; x < sw; x += 2) {
      if (rgba[(y * sw + x) * 4 + 3] >= 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const hasBox = maxX > minX && maxY > minY;
  const cx = hasBox ? minX : 0;
  const cy = hasBox ? minY : 0;
  const cw = hasBox ? (maxX - minX + 1) : sw;
  const ch = hasBox ? (maxY - minY + 1) : sh;

  const cropped = document.createElement('canvas');
  cropped.width = cw;
  cropped.height = ch;
  const cctx = cropped.getContext('2d', { willReadFrequently: true });
  cctx.drawImage(tmp, cx, cy, cw, ch, 0, 0, cw, ch);
  return {
    canvas: cropped,
    rgba: cctx.getImageData(0, 0, cw, ch).data,
    width: cw,
    height: ch,
  };
}

/**
 * Composite an inner shirt (`topSrc`) visibly inside an outer jacket (`outerwearSrc`)
 * on a clean 768x1024 flat-lay canvas so the try-on engine dresses BOTH pieces together
 * instead of overwriting the shirt with a white undershirt.
 */
async function prepareLayeredUpperBodyJpegBlob(topSrc, outerwearSrc, { targetW = 768, targetH = 1024 } = {}) {
  const [topImg, outerImg] = await Promise.all([loadImageElement(topSrc), loadImageElement(outerwearSrc)]);
  const top = cropGarmentToCanvas(topImg);
  const outer = cropGarmentToCanvas(outerImg);

  const tInfo = analyzeGarmentTorso(top.rgba, top.width, top.height);
  const oInfo = analyzeGarmentTorso(outer.rgba, outer.width, outer.height);

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);

  // Fit outerwear so even with an open front gap both sleeves remain comfortably inside canvas
  const maxOuterW = targetW - 88;
  const oScale = Math.min(
    330 / Math.max(1, oInfo.coreWidth),
    560 / Math.max(1, outer.height),
    (maxOuterW * 0.84) / Math.max(1, outer.width),
  );
  const ow = Math.max(1, Math.round(outer.width * oScale));
  const oh = Math.max(1, Math.round(outer.height * oScale));
  const oPlacket = Math.round(oInfo.placketX * oScale);
  const oCoreScaled = oInfo.coreWidth * oScale;
  const gapHalf = oInfo.openRatio >= 0.28 ? 0 : Math.round(Math.min(58, oCoreScaled * 0.165));

  // Scale inner shirt narrower than the jacket core so its sides never poke outside the jacket waist
  const tScale = Math.min(
    (oCoreScaled * 0.90) / Math.max(1, tInfo.coreWidth),
    (oh * 1.03) / Math.max(1, top.height),
  );
  const tw = Math.max(1, Math.round(top.width * tScale));
  const th = Math.max(1, Math.round(top.height * tScale));
  const tPlacket = Math.round(tInfo.placketX * tScale);

  const centerX = targetW / 2;
  const oY = Math.round((targetH - oh) / 2 + 10);
  const tY = Math.round(oY - th * 0.03);
  const tX = Math.round(centerX - tPlacket);

  // Clip lower shirt flanks gently so shirt waist stays cleanly tucked inside jacket panels
  ctx.save();
  ctx.beginPath();
  ctx.rect(Math.round(centerX - oCoreScaled * 0.46), 0, Math.round(oCoreScaled * 0.92), oY + oh);
  ctx.clip();
  ctx.drawImage(top.canvas, tX, tY, tw, th);
  ctx.restore();

  if (oInfo.openRatio >= 0.28) {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 4;
    ctx.drawImage(outer.canvas, Math.round(centerX - oPlacket), oY, ow, oh);
    ctx.restore();
  } else {
    const srcSplit = Math.max(1, Math.min(outer.width - 1, oInfo.placketX));
    const leftW = oPlacket;
    const rightW = ow - oPlacket;
    const leftX = Math.max(12, Math.round(centerX - gapHalf - leftW));
    const rightX = Math.min(targetW - rightW - 12, Math.round(centerX + gapHalf));

    // Left panel with subtle shadow cast onto the inner shirt
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.24)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 5;
    ctx.drawImage(outer.canvas, 0, 0, srcSplit, outer.height, leftX, oY, leftW, oh);
    ctx.restore();

    // Right panel with subtle shadow cast onto the inner shirt
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.24)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = -4;
    ctx.shadowOffsetY = 5;
    ctx.drawImage(outer.canvas, srcSplit, 0, outer.width - srcSplit, outer.height, rightX, oY, rightW, oh);
    ctx.restore();
  }

  return canvasToJpegBlob(canvas, 0.92);
}

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read output image'));
    reader.readAsDataURL(blob);
  });
}

async function resolveFnIndex(model, signal) {
  try {
    const res = await fetch(`${model.baseUrl}/config`, { signal: combineSignals(signal, 6000) });
    if (res.ok) {
      const cfg = await res.json();
      const dep = (cfg.dependencies || []).find((d) => d.api_name === model.apiName);
      if (dep && typeof dep.id === 'number') return dep.id;
    }
  } catch { /* fallback */ }
  return model.fallbackFnIndex;
}

async function uploadGradioFile(model, blob, filename, hfToken, signal) {
  const fd = new FormData();
  fd.append('files', blob, filename);
  const res = await fetch(`${model.baseUrl}${model.apiPrefix}/upload`, {
    method: 'POST',
    headers: buildAuthHeaders(hfToken),
    body: fd,
    signal: combineSignals(signal, 18000),
  });
  if (!res.ok) {
    throw new Error(`Upload failed (${res.status})`);
  }
  const paths = await res.json();
  const remotePath = Array.isArray(paths) ? paths[0] : null;
  if (!remotePath) throw new Error('Missing upload path');
  return {
    path: remotePath,
    url: `${model.baseUrl}${model.apiPrefix}/file=${remotePath}`,
    orig_name: filename,
    size: blob.size,
    mime_type: blob.type || 'image/jpeg',
    meta: { _type: 'gradio.FileData' },
  };
}

function buildPayloadData(model, personFile, garmentFile, catInfo) {
  if (model.family === 'fashn') {
    // 30 steps + guidance 2.0 preserves exact garment colors, collars, and layered shirt+jacket fidelity
    return [personFile, garmentFile, catInfo.fashn, 'flat-lay', 30, 2.0, 42, true];
  }
  const vtModel = catInfo.leffa === 'upper_body' ? 'viton_hd' : 'dress_code';
  return [personFile, garmentFile, true, 30, 2.5, 42, vtModel, catInfo.leffa, false];
}

function extractOutputImageUrl(model, outputData) {
  const first = Array.isArray(outputData) ? outputData[0] : outputData;
  if (!first) return null;
  if (typeof first === 'string' && first.startsWith('http')) return first;
  if (first.url && String(first.url).startsWith('http')) return first.url;
  if (first.path) return `${model.baseUrl}${model.apiPrefix}/file=${first.path}`;
  return null;
}

async function runSinglePassOnModel({
  model,
  personBlob,
  garmentBlob,
  catInfo,
  hfToken,
  signal,
  onStatus,
  passLabel,
}) {
  onStatus({ stage: 'upload', message: 'Preparing your look…', pct: 0.12 });

  const [fnIndex, personFile, garmentFile] = await Promise.all([
    resolveFnIndex(model, signal),
    uploadGradioFile(model, personBlob, 'person.jpg', hfToken, signal),
    uploadGradioFile(model, garmentBlob, 'garment.jpg', hfToken, signal),
  ]);

  const sessionHash = `fl${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const joinRes = await fetch(`${model.baseUrl}${model.apiPrefix}/queue/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(hfToken) },
    body: JSON.stringify({
      data: buildPayloadData(model, personFile, garmentFile, catInfo),
      fn_index: fnIndex,
      session_hash: sessionHash,
      trigger_id: 1,
    }),
    signal: combineSignals(signal, 15000),
  });
  if (!joinRes.ok) {
    throw new Error(`Join failed (${joinRes.status})`);
  }

  onStatus({ stage: 'queue', message: 'Analyzing your fit…', pct: 0.24 });

  const dataRes = await fetch(`${model.baseUrl}${model.apiPrefix}/queue/data?session_hash=${encodeURIComponent(sessionHash)}`, {
    headers: buildAuthHeaders(hfToken),
    signal: combineSignals(signal, 70_000),
  });
  if (!dataRes.ok || !dataRes.body) {
    throw new Error(`Stream failed (${dataRes.status})`);
  }

  const reader = dataRes.body.getReader();
  const decoder = new TextDecoder();
  let carry = '';
  let resultUrl = null;
  let errorMsg = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    carry += decoder.decode(value, { stream: true });
    const parts = carry.split('\n\n');
    carry = parts.pop() || '';
    for (const block of parts) {
      const events = parseSseEvents(block);
      for (const ev of events) {
        if (ev.msg === 'estimation') {
          const rank = typeof ev.rank === 'number' ? ev.rank + 1 : 1;
          const eta = typeof ev.rank_eta === 'number' ? Math.max(5, Math.round(ev.rank_eta)) : null;
          // If another mirror is available and this one already has a long queue (rank >= 3), skip fast
          if (rank >= 3 && model.id !== 'leffa-main') {
            errorMsg = 'Busy queue — switching mirror';
            break;
          }
          onStatus({
            stage: 'queue',
            etaSec: eta,
            message: rank > 1 ? 'Preparing dressing room…' : 'Analyzing your fit…',
            pct: 0.34,
          });
        } else if (ev.msg === 'process_starts') {
          const eta = typeof ev.eta === 'number' ? Math.max(5, Math.round(ev.eta)) : null;
          onStatus({
            stage: 'generate',
            etaSec: eta,
            message: passLabel ? `Dressing ${passLabel}…` : 'Dressing your mannequin…',
            pct: 0.58,
          });
        } else if (ev.msg === 'process_completed') {
          if (!ev.success) {
            errorMsg = ev.output?.error || ev.title || 'Generation failed';
          } else {
            resultUrl = extractOutputImageUrl(model, ev.output?.data);
            if (!resultUrl) errorMsg = 'Missing output image';
          }
          break;
        }
      }
      if (resultUrl || errorMsg) break;
    }
    if (resultUrl || errorMsg) break;
  }

  try { await reader.cancel(); } catch { /* ignore */ }

  if (errorMsg) {
    const err = new Error(errorMsg);
    err.quotaExceeded = isQuotaErrorMessage(errorMsg);
    throw err;
  }
  if (!resultUrl) {
    throw new Error('Stream closed early');
  }

  onStatus({ stage: 'fetch', message: 'Smoothing fabric & shadows…', pct: 0.90 });
  const imgRes = await fetch(resultUrl, {
    headers: buildAuthHeaders(hfToken),
    signal: combineSignals(signal, 25000),
  });
  if (!imgRes.ok) {
    throw new Error(`Image fetch failed (${imgRes.status})`);
  }
  return imgRes.blob();
}

/**
 * Run AI virtual try-on silently across live mirrors with zero technical UI text.
 */
export async function runAiVirtualTryOn({
  personSrc,
  items = [],
  hfToken = readHfToken(),
  signal = new AbortController().signal,
  onStatus = () => {},
}) {
  const { passes, skipped } = planTryOnPasses(items);
  if (!passes.length) {
    const err = new Error('Add a shirt, jacket, trousers, or dress first.');
    err.code = 'NO_WEARABLE';
    throw err;
  }

  const beforeBlob = await prepareStudioJpegBlob(personSrc, { bgColor: '#f5f4fa', pad: 24 });
  const beforeUrl = await blobToDataUrl(beforeBlob);

  const modelsToTry = getModelOrder();
  let sawQuota = false;

  for (const model of modelsToTry) {
    // ZeroGPU quota is shared per IP across all mirrors; stop right away instead of stalling
    if (sawQuota) break;

    let currentPersonBlob = beforeBlob;
    let succeeded = true;

    try {
      for (let i = 0; i < passes.length; i++) {
        if (signal.aborted) {
          const abortErr = new Error('Cancelled');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const entry = passes[i];
        const passLabel = entry.kind === 'layered-top'
          ? 'your jacket & shirt'
          : passes.length > 1
            ? `piece ${i + 1} of ${passes.length}`
            : 'your mannequin';

        const garmentBlob = entry.kind === 'layered-top'
          ? await prepareLayeredUpperBodyJpegBlob(entry.topSrc, entry.outerwearSrc)
          : await prepareStudioJpegBlob(entry.src, { bgColor: '#ffffff', pad: 44 });
        const passBasePct = i / passes.length;
        const passSpan = 1 / passes.length;

        currentPersonBlob = await runSinglePassOnModel({
          model,
          personBlob: currentPersonBlob,
          garmentBlob,
          catInfo: entry.catInfo,
          hfToken,
          signal,
          passLabel,
          onStatus: (ev) => {
            onStatus({
              ...ev,
              pct: Math.min(0.96, passBasePct + (ev.pct || 0) * passSpan),
            });
          },
        });
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal.aborted) throw err;
      succeeded = false;
      if (err?.quotaExceeded) {
        sawQuota = true;
      } else {
        onStatus({ stage: 'retry', message: 'Styling your look…', pct: 0.16 });
      }
    }

    if (succeeded) {
      const afterUrl = await blobToDataUrl(currentPersonBlob);
      return {
        beforeUrl,
        afterUrl,
        engine: 'ai-vton',
        passes: passes.length,
        skippedCount: skipped.length,
      };
    }
  }

  const err = new Error(
    sawQuota
      ? 'Try-on limit reached for today — try again soon.'
      : "Couldn't finish styling right now.",
  );
  err.code = sawQuota ? 'QUOTA_EXCEEDED' : 'ALL_MODELS_FAILED';
  err.quotaExceeded = sawQuota;
  throw err;
}
