/**
 * FITLAB Neural Background Remover Engine (100% Free, Client-Side, Private)
 *
 * Primary Engine: Real Apache-2.0 1024x1024 IS-Net neural matting model
 *   (`onnx-community/ormbg-ONNX` q8, ~44 MB cached once in browser Cache API)
 *   powered by `@huggingface/transformers@3.7.5` (WASM SIMD).
 *   Handles wrinkles, white collars, specular sleeve highlights, messy rooms,
 *   hangers, and soft shadows with studio-grade subject edges — never eats
 *   inside the shirt like simple colour flood-fill does.
 *
 * Fallback Engine: Gradient-guarded border CIELAB flood-fill (instant, offline).
 *
 * Post-processing:
 *   - Tight auto-crop around opaque foreground bounding box
 *   - Foreground-only Sanzo Wada dominant colour extraction (alpha > 210)
 *   - Optional Erase / Restore circular touch brush refinement
 */

import { rgbToLab, deltaE, rgbToHex, clamp } from './color-math.js';

let cachedSegmenterPromise = null;

async function loadOrmbgSegmenter(onProgress) {
  if (!cachedSegmenterPromise) {
    cachedSegmenterPromise = (async () => {
      onProgress('Scanning…', 0.15);
      const tf = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5/+esm');
      if (tf.env) {
        tf.env.allowLocalModels = false;
        tf.env.useBrowserCache = true;
        if (tf.env.backends?.onnx?.wasm) {
          tf.env.backends.onnx.wasm.numThreads = 1;
        }
      }
      const pipe = await tf.pipeline('background-removal', 'onnx-community/ormbg-ONNX', {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: (info) => {
          if (!info) return;
          if (info.status === 'progress' && typeof info.progress === 'number') {
            const isModel = !info.file || info.file.endsWith('.onnx') || (info.total && info.total > 1_000_000);
            if (!isModel) return;
            const pct = clamp(0.16 + (info.progress / 100) * 0.62, 0.16, 0.78);
            onProgress(info.progress < 50 ? 'Scanning…' : 'Isolating…', pct);
          } else if (info.status === 'ready') {
            onProgress('Refining…', 0.86);
          }
        },
      });
      return { pipe, RawImage: tf.RawImage };
    })().catch((err) => {
      cachedSegmenterPromise = null;
      throw err;
    });
  }
  return cachedSegmenterPromise;
}

/**
 * Downscale source image to a clean working canvas (max 768px) for crisp phone performance.
 */
function imageToCanvas(img, maxDim = 768) {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(nw, nh));
  const w = Math.max(1, Math.round(nw * scale));
  const h = Math.max(1, Math.round(nh * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, w, h);
  return c;
}

/**
 * Compute dominant colour from high-alpha foreground pixels only + auto-crop PNG dataUrl.
 */
export function finalizeCutoutCanvas(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, w, h).data;

  let minX = w, minY = h, maxX = 0, maxY = 0;
  let removed = 0;
  const buckets = new Map();

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const a = data[p + 3];
      if (a < 24) {
        removed += 1;
        continue;
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (a > 210 && (x + y) % 3 === 0) {
        const r = data[p], g = data[p + 1], b = data[p + 2];
        const key = `${Math.round(r / 18) * 18},${Math.round(g / 18) * 18},${Math.round(b / 18) * 18}`;
        const bk = buckets.get(key) || { count: 0, rs: 0, gs: 0, bs: 0 };
        bk.count += 1;
        bk.rs += r;
        bk.gs += g;
        bk.bs += b;
        buckets.set(key, bk);
      }
    }
  }

  let dominantHex = '#7c858b';
  let bestWeight = -1;
  for (const bk of buckets.values()) {
    const r = bk.rs / bk.count, g = bk.gs / bk.count, b = bk.bs / bk.count;
    const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
    const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
    const weight = bk.count * (1 + sat * 0.45);
    if (weight > bestWeight) {
      bestWeight = weight;
      dominantHex = rgbToHex(r, g, b);
    }
  }

  let cropped = canvas;
  if (maxX > minX && maxY > minY) {
    const pad = 10;
    const cx = Math.max(0, minX - pad);
    const cy = Math.max(0, minY - pad);
    const cw = Math.min(w - cx, maxX - minX + 1 + pad * 2);
    const ch = Math.min(h - cy, maxY - minY + 1 + pad * 2);
    cropped = document.createElement('canvas');
    cropped.width = cw;
    cropped.height = ch;
    cropped.getContext('2d').drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch);
  }

  return {
    dataUrl: cropped.toDataURL('image/png'),
    fullDataUrl: canvas.toDataURL('image/png'),
    dominantHex,
    width: cropped.width,
    height: cropped.height,
    removedRatio: Number((removed / (w * h)).toFixed(2)),
  };
}

let bgWorker = null;
let bgWorkerDisabled = false;
let bgJobSeq = 0;
const bgPendingJobs = new Map();

function getBgWorker() {
  if (bgWorkerDisabled || typeof Worker === 'undefined') return null;
  if (!bgWorker) {
    try {
      bgWorker = new Worker('/src/engine/bg-worker.js?v=3', { type: 'module' });
      bgWorker.addEventListener('message', (e) => {
        const msg = e.data || {};
        const job = bgPendingJobs.get(msg.id);
        if (!job) return;
        if (msg.type === 'progress') {
          const label = msg.stage === 'download'
            ? 'Scanning…'
            : msg.stage === 'compile'
              ? 'Isolating…'
              : msg.stage === 'infer'
                ? 'Cutting Out…'
                : 'Refining…';
          job.onProgress(label, msg.pct, msg);
        } else if (msg.type === 'done' || msg.type === 'classified') {
          bgPendingJobs.delete(msg.id);
          job.resolve(msg);
        } else if (msg.type === 'error' || msg.type === 'classify_error') {
          bgPendingJobs.delete(msg.id);
          job.reject(new Error(msg.message || 'Worker cutout failed'));
        }
      });
      bgWorker.addEventListener('error', (err) => {
        console.warn('BG Worker error, falling back to main thread:', err?.message || err);
        bgWorkerDisabled = true;
        for (const job of bgPendingJobs.values()) {
          job.reject(new Error('Worker terminated'));
        }
        bgPendingJobs.clear();
        try { bgWorker.terminate(); } catch {}
        bgWorker = null;
      });
    } catch (err) {
      console.warn('BG Worker unavailable, using main thread:', err);
      bgWorkerDisabled = true;
      bgWorker = null;
    }
  }
  return bgWorker;
}

function applyRawMaskToCanvas(work, rawBytes, mw, mh, channels) {
  const resultCanvas = document.createElement('canvas');
  resultCanvas.width = work.width;
  resultCanvas.height = work.height;
  const rctx = resultCanvas.getContext('2d', { willReadFrequently: true });
  rctx.drawImage(work, 0, 0);

  const mc = document.createElement('canvas');
  mc.width = mw;
  mc.height = mh;
  const mctx = mc.getContext('2d', { willReadFrequently: true });
  const mImgData = mctx.createImageData(mw, mh);
  const dst = mImgData.data;

  if (channels === 4) {
    dst.set(rawBytes.subarray(0, mw * mh * 4));
  } else if (channels === 3) {
    for (let p = 0, q = 0; p < mw * mh * 4; p += 4, q += 3) {
      dst[p] = rawBytes[q];
      dst[p + 1] = rawBytes[q + 1];
      dst[p + 2] = rawBytes[q + 2];
      dst[p + 3] = 255;
    }
  } else {
    for (let p = 0, q = 0; q < mw * mh; p += 4, q += 1) {
      const v = rawBytes[q];
      dst[p] = v; dst[p + 1] = v; dst[p + 2] = v; dst[p + 3] = 255;
    }
  }
  mctx.putImageData(mImgData, 0, 0);

  const scaled = document.createElement('canvas');
  scaled.width = work.width;
  scaled.height = work.height;
  const sctx = scaled.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(mc, 0, 0, work.width, work.height);
  const mData = sctx.getImageData(0, 0, work.width, work.height).data;

  let hasTransparentAlpha = false;
  if (channels === 4) {
    for (let i = 3; i < mData.length; i += 40) {
      if (mData[i] < 240) { hasTransparentAlpha = true; break; }
    }
  }

  const wImg = rctx.getImageData(0, 0, work.width, work.height);
  const wData = wImg.data;
  for (let i = 0; i < wData.length; i += 4) {
    let a = hasTransparentAlpha ? mData[i + 3] : mData[i];
    if (a < 18) a = 0;
    else if (a > 240) a = 255;
    wData[i + 3] = a;
  }
  rctx.putImageData(wImg, 0, 0);
  return resultCanvas;
}

/**
 * Pre-spawn the background cutout Web Worker thread during app boot so the
 * first garment upload starts immediately with zero UI stutter.
 */
export function warmupBgWorker() {
  const worker = getBgWorker();
  if (worker) {
    try { worker.postMessage({ type: 'warmup' }); } catch { /* ignore */ }
  }
}

export function createOriginalThumb(sourceImage, maxDim = 240) {
  try {
    const nw = sourceImage?.naturalWidth || sourceImage?.width || 0;
    const nh = sourceImage?.naturalHeight || sourceImage?.height || 0;
    if (!nw || !nh) return null;
    const scale = Math.min(1, maxDim / Math.max(nw, nh));
    const w = Math.max(1, Math.round(nw * scale));
    const h = Math.max(1, Math.round(nh * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#f5f4fa';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(sourceImage, 0, 0, w, h);
    const out = c.toDataURL('image/jpeg', 0.78);
    return out && out.startsWith('data:image/') ? out : null;
  } catch {
    return null;
  }
}

/**
 * Center the transparent garment cutout on a clean light studio square (224x224)
 * and run zero-shot garment type + material + pattern + fit classification off the main thread.
 * Returns { groups: { type, material, pattern, fit } } or scores array, or null when unavailable/timed out.
 */
export async function classifyGarmentCanvas(cutoutCanvas, promptGroupsOrLabels = {}, timeoutMs = 26000) {
  const worker = getBgWorker();
  const isGroups = promptGroupsOrLabels && !Array.isArray(promptGroupsOrLabels) && typeof promptGroupsOrLabels === 'object';
  if (!worker || !cutoutCanvas || (!isGroups && (!Array.isArray(promptGroupsOrLabels) || !promptGroupsOrLabels.length))) {
    return null;
  }

  const sw = cutoutCanvas.width;
  const sh = cutoutCanvas.height;
  const sctx = cutoutCanvas.getContext('2d', { willReadFrequently: true });
  const srcData = sctx.getImageData(0, 0, sw, sh).data;

  let minX = sw, minY = sh, maxX = 0, maxY = 0;
  for (let y = 0; y < sh; y += 2) {
    for (let x = 0; x < sw; x += 2) {
      if (srcData[(y * sw + x) * 4 + 3] >= 32) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const hasBox = maxX > minX && maxY > minY;
  const bx = hasBox ? minX : 0;
  const by = hasBox ? minY : 0;
  const bw = hasBox ? (maxX - minX + 1) : sw;
  const bh = hasBox ? (maxY - minY + 1) : sh;

  const size = 224;
  const pad = Math.round(size * 0.1);
  const avail = size - pad * 2;
  const scale = Math.min(avail / bw, avail / bh);
  const dw = Math.max(1, Math.round(bw * scale));
  const dh = Math.max(1, Math.round(bh * scale));
  const dx = Math.round((size - dw) / 2);
  const dy = Math.round((size - dh) / 2);

  const sq = document.createElement('canvas');
  sq.width = size;
  sq.height = size;
  const ctx = sq.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#f4f4f6';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(cutoutCanvas, bx, by, bw, bh, dx, dy, dw, dh);

  const imgData = ctx.getImageData(0, 0, size, size);
  const copy = new Uint8ClampedArray(imgData.data);
  const id = `clf-${++bgJobSeq}`;

  let timer = null;
  try {
    const result = await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        bgPendingJobs.delete(id);
        reject(new Error('Classification timeout'));
      }, timeoutMs);
      bgPendingJobs.set(id, { resolve, reject, onProgress: () => {} });
      worker.postMessage(
        isGroups
          ? { type: 'classify', id, width: size, height: size, rgbaBuffer: copy.buffer, promptGroups: promptGroupsOrLabels }
          : { type: 'classify', id, width: size, height: size, rgbaBuffer: copy.buffer, candidateLabels: promptGroupsOrLabels },
        [copy.buffer],
      );
    });
    clearTimeout(timer);
    if (result?.groups) return { groups: result.groups };
    return Array.isArray(result?.scores) ? result.scores : null;
  } catch (err) {
    if (timer) clearTimeout(timer);
    console.warn('Garment AI classification skipped, using silhouette check:', err?.message || err);
    return null;
  }
}

/**
 * Primary Neural AI Background Removal (runs off-thread in Web Worker so UI stays 60 FPS).
 * Falls back cleanly to main thread if module workers are blocked.
 */
export async function removeBackgroundNeural(sourceImage, onProgress = () => {}) {
  const work = imageToCanvas(sourceImage, 640);
  const worker = getBgWorker();

  if (worker) {
    try {
      const wctx = work.getContext('2d', { willReadFrequently: true });
      const imgData = wctx.getImageData(0, 0, work.width, work.height);
      const copy = new Uint8ClampedArray(imgData.data);
      const id = `bg-${++bgJobSeq}`;
      const result = await new Promise((resolve, reject) => {
        bgPendingJobs.set(id, { resolve, reject, onProgress });
        worker.postMessage(
          { id, width: work.width, height: work.height, rgbaBuffer: copy.buffer },
          [copy.buffer],
        );
      });
      const resultCanvas = applyRawMaskToCanvas(
        work,
        new Uint8Array(result.buffer),
        result.width,
        result.height,
        result.channels,
      );
      const finalized = finalizeCutoutCanvas(resultCanvas);
      return { ...finalized, engine: 'ai-ormbg', workCanvas: resultCanvas, warm: Boolean(result.warm) };
    } catch (workerErr) {
      console.warn('Worker neural cutout failed, trying main thread:', workerErr);
    }
  }

  return removeBackgroundNeuralMain(work, onProgress);
}

async function removeBackgroundNeuralMain(work, onProgress = () => {}) {
  const { pipe, RawImage } = await loadOrmbgSegmenter(onProgress);
  onProgress('Cutting Out…', 0.88);
  await new Promise((r) => setTimeout(r, 0));

  const rawInput = await RawImage.fromCanvas(work);
  const output = await pipe(rawInput);

  // transformers.js v3 returns an Array of RawImage RGBA cutouts; v4 may return a single RawImage
  const firstOut = Array.isArray(output) ? output[0] : output;

  const resultCanvas = document.createElement('canvas');
  resultCanvas.width = work.width;
  resultCanvas.height = work.height;
  const rctx = resultCanvas.getContext('2d', { willReadFrequently: true });
  rctx.drawImage(work, 0, 0);

  let maskCanvas = null;
  let isSingleChannelMask = false;
  if (firstOut && typeof firstOut.toCanvas === 'function') {
    maskCanvas = firstOut.toCanvas();
    isSingleChannelMask = firstOut.channels === 1;
  } else if (firstOut?.mask && typeof firstOut.mask.toCanvas === 'function') {
    maskCanvas = firstOut.mask.toCanvas();
    isSingleChannelMask = firstOut.mask.channels === 1 || true;
  }

  if (maskCanvas) {
    const mc = document.createElement('canvas');
    mc.width = work.width;
    mc.height = work.height;
    const mctx = mc.getContext('2d', { willReadFrequently: true });
    mctx.drawImage(maskCanvas, 0, 0, work.width, work.height);
    const mData = mctx.getImageData(0, 0, work.width, work.height).data;
    const wImg = rctx.getImageData(0, 0, work.width, work.height);
    const wData = wImg.data;

    let hasTransparentAlpha = false;
    if (!isSingleChannelMask) {
      for (let i = 3; i < mData.length; i += 40) {
        if (mData[i] < 240) { hasTransparentAlpha = true; break; }
      }
    }

    for (let i = 0; i < wData.length; i += 4) {
      const matte = hasTransparentAlpha ? mData[i + 3] : mData[i];
      let a = matte;
      if (a < 18) a = 0;
      else if (a > 240) a = 255;
      wData[i + 3] = a;
    }
    rctx.putImageData(wImg, 0, 0);
  } else if (firstOut instanceof Blob) {
    const url = URL.createObjectURL(firstOut);
    const im = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = url;
    });
    URL.revokeObjectURL(url);
    rctx.clearRect(0, 0, work.width, work.height);
    rctx.drawImage(im, 0, 0, work.width, work.height);
  } else {
    throw new Error('Unexpected segmentation output format');
  }

  onProgress('Refining…', 0.94);
  const finalized = finalizeCutoutCanvas(resultCanvas);
  return { ...finalized, engine: 'ai-ormbg', workCanvas: resultCanvas };
}

/**
 * Improved Fallback: Strict Edge-Guarded Border CIELAB Flood-Fill.
 * Unlike v2, NEVER chains across bright fabric highlights or crisp garment boundaries.
 */
export function removeBackgroundLocal(sourceImage, options = {}) {
  const { tolerance = 14, feather = 1 } = options;
  const work = imageToCanvas(sourceImage, 640);
  const w = work.width;
  const h = work.height;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const n = w * h;

  const labArr = new Float32Array(n * 3);
  const lumArr = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const lab = rgbToLab([data[p], data[p + 1], data[p + 2]]);
    labArr[i * 3] = lab[0];
    labArr[i * 3 + 1] = lab[1];
    labArr[i * 3 + 2] = lab[2];
    lumArr[i] = lab[0];
  }

  // Sample 4 corners + outer edges (median background cluster)
  const samples = [];
  const step = Math.max(1, Math.floor(Math.min(w, h) / 40));
  for (let x = 0; x < w; x += step) {
    samples.push([labArr[x * 3], labArr[x * 3 + 1], labArr[x * 3 + 2]]);
    const bi = (h - 1) * w + x;
    samples.push([labArr[bi * 3], labArr[bi * 3 + 1], labArr[bi * 3 + 2]]);
  }
  for (let y = 0; y < h; y += step) {
    const li = y * w;
    const ri = y * w + (w - 1);
    samples.push([labArr[li * 3], labArr[li * 3 + 1], labArr[li * 3 + 2]]);
    samples.push([labArr[ri * 3], labArr[ri * 3 + 1], labArr[ri * 3 + 2]]);
  }
  const clusters = [];
  for (const lab of samples) {
    let hit = false;
    for (const c of clusters) {
      if (deltaE(lab, c.mean) < 10) {
        c.count += 1;
        c.sum[0] += lab[0]; c.sum[1] += lab[1]; c.sum[2] += lab[2];
        c.mean = [c.sum[0] / c.count, c.sum[1] / c.count, c.sum[2] / c.count];
        hit = true;
        break;
      }
    }
    if (!hit && clusters.length < 4) clusters.push({ count: 1, sum: [...lab], mean: [...lab] });
  }
  const bgClusters = clusters.sort((a, b) => b.count - a.count).slice(0, 2).map((c) => c.mean);

  const distToBg = (i) => {
    let best = Infinity;
    const l = labArr[i * 3], a = labArr[i * 3 + 1], b = labArr[i * 3 + 2];
    for (const c of bgClusters) {
      const d = Math.hypot(l - c[0], a - c[1], b - c[2]);
      if (d < best) best = d;
    }
    return best;
  };

  // Precompute Sobel gradient barrier to protect garment edges & sleeve highlights
  const grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = lumArr[i + 1] - lumArr[i - 1];
      const gy = lumArr[i + w] - lumArr[i - w];
      grad[i] = Math.hypot(gx, gy);
    }
  }

  const isBg = new Uint8Array(n);
  const visited = new Uint8Array(n);
  const q = new Int32Array(n * 2);
  let head = 0, tail = 0;
  const push = (i) => {
    if (!visited[i]) { visited[i] = 1; q[tail++] = i; }
  };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + (w - 1)); }

  while (head < tail) {
    const i = q[head++];
    if (distToBg(i) <= tolerance) {
      isBg[i] = 1;
      const x = i % w, y = (i - x) / w;
      const stepTo = (nx, ny) => {
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) return;
        const ni = ny * w + nx;
        if (visited[ni]) return;
        // Stop dead at sharp garment boundary edges
        if (grad[ni] < 14 && distToBg(ni) <= tolerance) {
          push(ni);
        }
      };
      stepTo(x - 1, y); stepTo(x + 1, y); stepTo(x, y - 1); stepTo(x, y + 1);
    }
  }

  for (let i = 0; i < n; i++) {
    data[i * 4 + 3] = isBg[i] ? 0 : 255;
  }

  if (feather > 0) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (isBg[i]) continue;
        if (isBg[i - 1] || isBg[i + 1] || isBg[i - w] || isBg[i + w]) {
          const d = distToBg(i);
          if (d < tolerance + 14) {
            data[i * 4 + 3] = clamp(Math.round((d / (tolerance + 14)) * 255), 110, 255);
          }
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  const finalized = finalizeCutoutCanvas(work);
  return { ...finalized, engine: 'local-edge-guard', workCanvas: work };
}
