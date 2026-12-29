/**
 * FITLAB Neural Background Removal Web Worker
 * Runs `onnx-community/ormbg-ONNX` q8 entirely OFF the main UI thread so CSS
 * animations, clothes-rail loading bars, countdown timers, and touch dragging
 * stay silky-smooth at 60 FPS on mobile devices.
 *
 * Emits honest stage telemetry (`download` with loaded/total bytes, `compile`,
 * `infer`, `refine`, `done`) so the main UI calculates accurate remaining time.
 */

let cachedSegmenterPromise = null;
let modelWarm = false;
let cachedClassifierPromise = null;
let classifierWarm = false;

async function getGarmentClassifier() {
  if (!cachedClassifierPromise) {
    cachedClassifierPromise = (async () => {
      const tf = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5/+esm');
      if (tf.env) {
        tf.env.allowLocalModels = false;
        tf.env.useBrowserCache = true;
        if (tf.env.backends?.onnx?.wasm) {
          tf.env.backends.onnx.wasm.numThreads = 1;
        }
      }
      const clf = await tf.pipeline(
        'zero-shot-image-classification',
        'onnx-community/TinyCLIP-ViT-40M-32-Text-19M-LAION400M-ONNX',
        { device: 'wasm', dtype: 'q8' },
      );
      classifierWarm = true;
      return { clf, RawImage: tf.RawImage };
    })().catch((err) => {
      cachedClassifierPromise = null;
      classifierWarm = false;
      throw err;
    });
  }
  return cachedClassifierPromise;
}

async function getSegmenter(onProgress) {
  if (!cachedSegmenterPromise) {
    cachedSegmenterPromise = (async () => {
      onProgress({ stage: 'download', pct: 0.06, loaded: 0, total: 0, warm: false });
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
            // Cold download is honestly 6% -> 42% of total time (NOT 86%!)
            const pct = Math.max(0.06, Math.min(0.42, 0.06 + (info.progress / 100) * 0.36));
            onProgress({
              stage: 'download',
              pct,
              loaded: Number(info.loaded || 0),
              total: Number(info.total || 0),
              warm: false,
            });
          } else if (info.status === 'ready') {
            onProgress({ stage: 'compile', pct: 0.46, warm: false });
          }
        },
      });
      modelWarm = true;
      return { pipe, RawImage: tf.RawImage };
    })().catch((err) => {
      cachedSegmenterPromise = null;
      modelWarm = false;
      throw err;
    });
  }
  return cachedSegmenterPromise;
}

self.addEventListener('message', async (event) => {
  const { type, id, width, height, rgbaBuffer, candidateLabels } = event.data || {};
  if (type === 'warmup') {
    self.postMessage({ type: 'warmed', warm: modelWarm });
    return;
  }
  if (!id || !rgbaBuffer) return;

  if (type === 'classify') {
    try {
      const { clf, RawImage } = await getGarmentClassifier();
      const rawInput = new RawImage(new Uint8ClampedArray(rgbaBuffer), width, height, 4);
      const groups = event.data?.promptGroups;
      if (groups && typeof groups === 'object') {
        const result = {};
        for (const [key, labels] of Object.entries(groups)) {
          if (!Array.isArray(labels) || !labels.length) continue;
          const out = await clf(rawInput, labels);
          result[key] = Array.isArray(out) ? out : [];
        }
        self.postMessage({ type: 'classified', id, groups: result, warm: classifierWarm });
      } else {
        const scores = await clf(rawInput, candidateLabels || []);
        self.postMessage({
          type: 'classified',
          id,
          scores: Array.isArray(scores) ? scores : [],
          warm: classifierWarm,
        });
      }
    } catch (err) {
      self.postMessage({
        type: 'classify_error',
        id,
        message: err?.message || String(err),
      });
    }
    return;
  }

  const postProgress = (payload) => {
    self.postMessage({ type: 'progress', id, ...payload });
  };

  try {
    const wasWarm = modelWarm;
    if (wasWarm) {
      postProgress({ stage: 'infer', pct: 0.22, warm: true });
    }
    const { pipe, RawImage } = await getSegmenter(postProgress);

    // Honest inference start: cold model enters infer at 48%, warm cached enters at 24%
    postProgress({ stage: 'infer', pct: wasWarm ? 0.24 : 0.48, warm: wasWarm });

    const rawInput = new RawImage(new Uint8ClampedArray(rgbaBuffer), width, height, 4);
    const output = await pipe(rawInput);
    const firstOut = Array.isArray(output) ? output[0] : output;
    const imgOut = firstOut?.data ? firstOut : firstOut?.mask?.data ? firstOut.mask : null;

    if (!imgOut || !imgOut.data) {
      throw new Error('Unexpected segmentation output format');
    }

    const outBytes = new Uint8Array(imgOut.data.buffer.slice(
      imgOut.data.byteOffset,
      imgOut.data.byteOffset + imgOut.data.byteLength,
    ));

    postProgress({ stage: 'refine', pct: 0.90, warm: modelWarm });
    self.postMessage(
      {
        type: 'done',
        id,
        width: imgOut.width || width,
        height: imgOut.height || height,
        channels: imgOut.channels || 1,
        buffer: outBytes.buffer,
        warm: modelWarm,
      },
      [outBytes.buffer],
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      message: err?.message || String(err),
    });
  }
});
