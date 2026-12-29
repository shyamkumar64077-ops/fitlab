/**
 * FITLAB AI Body & Face Scan Engine (100% Free, On-Device, Private)
 *
 * Uses:
 *   - `@mediapipe/tasks-vision@0.10.18` (Apache-2.0):
 *       * BlazePose (`pose_landmarker_lite.task`, 33 3D landmarks)
 *       * Face Landmarker (`face_landmarker.task`, 478 landmarks)
 *   - Reuses `removeBackgroundNeural` (ORMBG 1024x1024 IS-Net) with
 *     edge-guard fallback to isolate Face, Left/Right Hands, Left/Right Feet,
 *     and Full-Body Persona cutout.
 *
 * Honest calibration: A single uncalibrated phone photo cannot determine exact
 * absolute height (cm) or weight (kg) without a reference scale. FITLAB computes
 * exact silhouette proportions + shoulder/hip/torso ratios and combines them
 * with the user's entered height to produce an editable weight range estimate.
 */

import { requires, validBodyStats, validLandmark } from './contracts.js';
import { clamp, rgbToHex } from './color-math.js';
import { removeBackgroundNeural, removeBackgroundLocal } from './bg-remover.js';

const MEDIAPIPE_ESM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs';
const MEDIAPIPE_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const POSE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const FACE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

let posePromise = null;
let facePromise = null;

async function getPoseLandmarker() {
  if (!posePromise) {
    posePromise = (async () => {
      const mp = await import(MEDIAPIPE_ESM);
      const vision = await mp.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
      return mp.PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: POSE_MODEL_URL },
        runningMode: 'IMAGE',
        numPoses: 1,
        outputSegmentationMasks: false,
      });
    })().catch((err) => {
      posePromise = null;
      throw err;
    });
  }
  return posePromise;
}

async function getFaceLandmarker() {
  if (!facePromise) {
    facePromise = (async () => {
      const mp = await import(MEDIAPIPE_ESM);
      const vision = await mp.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
      return mp.FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_MODEL_URL },
        runningMode: 'IMAGE',
        numFaces: 1,
      });
    })().catch((err) => {
      facePromise = null;
      throw err;
    });
  }
  return facePromise;
}

/**
 * Pure anthropometric computation from normalized BlazePose 33 landmarks.
 * Testable directly in Node without browser APIs.
 */
export function computeBodyStatsFromLandmarks({
  landmarks,
  heightCm = 170,
  mannequinStyle = 'neutral',
  imgWidth = 480,
  imgHeight = 800,
}) {
  requires(Array.isArray(landmarks) && landmarks.length >= 29, '33 pose landmarks required');
  requires(Number.isFinite(heightCm) && heightCm >= 120 && heightCm <= 230, 'heightCm in [120, 230]');

  const lSh = landmarks[11];
  const rSh = landmarks[12];
  const lHip = landmarks[23];
  const rHip = landmarks[24];
  const lAnk = landmarks[27];
  const rAnk = landmarks[28];
  const nose = landmarks[0];
  const lHeel = landmarks[29] || lAnk;
  const rHeel = landmarks[30] || rAnk;
  requires(validLandmark(lSh) && validLandmark(rSh) && validLandmark(lHip) && validLandmark(rHip), 'torso landmarks valid');

  const px = (pt) => ({ x: pt.x * imgWidth, y: pt.y * imgHeight });
  const pLSh = px(lSh), pRSh = px(rSh);
  const pLHip = px(lHip), pRHip = px(rHip);
  const pLAnk = px(lAnk), pRAnk = px(rAnk);
  const pNose = px(nose);
  const pLHeel = px(lHeel), pRHeel = px(rHeel);

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const shoulderPx = Math.max(1, dist(pLSh, pRSh));
  const hipPx = Math.max(1, dist(pLHip, pRHip));
  const midSh = { x: (pLSh.x + pRSh.x) / 2, y: (pLSh.y + pRSh.y) / 2 };
  const midHip = { x: (pLHip.x + pRHip.x) / 2, y: (pLHip.y + pRHip.y) / 2 };
  const midAnk = { x: (pLAnk.x + pRAnk.x) / 2, y: (pLAnk.y + pRAnk.y) / 2 };
  const footY = Math.max(pLHeel.y, pRHeel.y, midAnk.y);

  const torsoPx = Math.max(1, dist(midSh, midHip));
  const legPx = Math.max(1, dist(midHip, midAnk));
  const noseToShPx = Math.max(8, Math.abs(midSh.y - pNose.y));
  const estHeadTopY = pNose.y - noseToShPx * 0.72;
  const estFootBotY = footY + noseToShPx * 0.25;
  const bodyHeightPx = Math.max(torsoPx + legPx + 10, estFootBotY - estHeadTopY);

  const cmPerPx = heightCm / bodyHeightPx;
  const rawShoulderHip = shoulderPx / hipPx;
  const shoulderHipRatio = Number(clamp(rawShoulderHip, 0.75, 1.55).toFixed(2));
  const torsoLegRatio = Number(clamp(torsoPx / legPx, 0.58, 1.35).toFixed(2));

  // Add realistic soft-tissue outer allowance around skeletal joint centers
  const shoulderCm = Math.round(clamp(shoulderPx * cmPerPx * 1.24, 34, 58));
  const hipBoneCm = clamp(hipPx * cmPerPx * 1.48, 26, 48);
  const hipCm = Math.round(clamp(hipBoneCm * (mannequinStyle === 'female' ? 2.75 : 2.6), 78, 134));
  const chestCm = Math.round(clamp(shoulderCm * (mannequinStyle === 'female' ? 2.12 : 2.2), 74, 132));
  const waistFactor = mannequinStyle === 'female' ? 0.74 : 0.84;
  const waistCm = Math.round(clamp(hipCm * waistFactor, 58, 122));
  const inseamCm = Math.round(clamp(legPx * cmPerPx * 1.04, 58, 102));

  // Silhouette breadth index -> estimated BMI (18.5..31) -> honest ±5 kg range
  const breadthRatio = (shoulderPx * 0.56 + hipPx * 0.44) / bodyHeightPx;
  const baseBmi = mannequinStyle === 'female' ? 21.6 : mannequinStyle === 'male' ? 22.8 : 22.1;
  const estBmi = clamp(baseBmi + (breadthRatio - 0.165) * 86, 17.5, 32.0);
  const hM = heightCm / 100;
  const estWeightKg = Math.round(clamp(estBmi * hM * hM, 40, 150));

  let buildType = 'Balanced';
  if (estBmi < 19.8) buildType = 'Lean';
  else if (shoulderHipRatio >= 1.26) buildType = 'Athletic';
  else if (shoulderHipRatio >= 1.15 && estBmi >= 23.5) buildType = 'Broad';
  else if (shoulderHipRatio <= 0.94) buildType = 'Pear';

  const dxSh = pRSh.x - pLSh.x;
  const dySh = pRSh.y - pLSh.y;
  let tiltDeg = (Math.atan2(dySh, dxSh) * 180) / Math.PI;
  if (tiltDeg > 90) tiltDeg -= 180;
  if (tiltDeg < -90) tiltDeg += 180;
  const postureTiltDeg = Number(tiltDeg.toFixed(1));

  const visCheck = (pt) => pt && (pt.visibility == null || pt.visibility > 0.35);
  const framingOk = Boolean(visCheck(lSh) && visCheck(rSh) && visCheck(lHip) && visCheck(rHip) && visCheck(lAnk) && visCheck(rAnk));

  const stats = {
    heightCm: Math.round(heightCm),
    estWeightKg,
    weightMinKg: Math.max(35, estWeightKg - 5),
    weightMaxKg: Math.min(180, estWeightKg + 5),
    buildType,
    shoulderHipRatio,
    torsoLegRatio,
    shoulderCm,
    chestCm,
    waistCm,
    hipCm,
    inseamCm,
    postureTiltDeg,
    framingOk,
    calibratedAt: new Date().toISOString(),
    engine: 'mediapipe-pose+ormbg',
  };
  validBodyStats(stats);
  return stats;
}

/**
 * Clean fallback estimator when Pose Landmarker cannot run (offline / cropped photo).
 */
export function estimateBodyStatsManual({ heightCm = 170, mannequinStyle = 'neutral', buildHint = 'balanced' }) {
  const h = clamp(Number(heightCm) || 170, 120, 230);
  const hM = h / 100;
  const bmiMap = { lean: 19.6, balanced: 22.0, athletic: 23.4, broad: 25.8 };
  const bmi = bmiMap[buildHint] || 22.0;
  const estWeightKg = Math.round(clamp(bmi * hM * hM, 38, 160));
  const shrMap = { male: 1.18, female: 0.96, neutral: 1.07 };
  const shr = shrMap[mannequinStyle] || 1.07;

  const stats = {
    heightCm: Math.round(h),
    estWeightKg,
    weightMinKg: Math.max(35, estWeightKg - 6),
    weightMaxKg: Math.min(180, estWeightKg + 6),
    buildType: buildHint[0].toUpperCase() + buildHint.slice(1),
    shoulderHipRatio: shr,
    torsoLegRatio: 0.88,
    shoulderCm: Math.round(h * (mannequinStyle === 'female' ? 0.235 : 0.258)),
    chestCm: Math.round(h * (mannequinStyle === 'female' ? 0.51 : 0.55)),
    waistCm: Math.round(h * (mannequinStyle === 'female' ? 0.40 : 0.46)),
    hipCm: Math.round(h * (mannequinStyle === 'female' ? 0.55 : 0.54)),
    inseamCm: Math.round(h * 0.465),
    postureTiltDeg: 0,
    framingOk: true,
    calibratedAt: new Date().toISOString(),
    engine: 'manual-calibrated',
  };
  validBodyStats(stats);
  return stats;
}

/**
 * Sample median skin-tone RGB hex from opaque pixels inside a normalized rectangle.
 */
function sampleSkinHex(canvas, cx, cy, rx, ry) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const x0 = clamp(Math.floor((cx - rx) * canvas.width), 0, canvas.width - 1);
  const y0 = clamp(Math.floor((cy - ry) * canvas.height), 0, canvas.height - 1);
  const w = clamp(Math.floor(rx * 2 * canvas.width), 1, canvas.width - x0);
  const h = clamp(Math.floor(ry * 2 * canvas.height), 1, canvas.height - y0);
  const data = ctx.getImageData(x0, y0, w, h).data;
  const rs = [], gs = [], bs = [];
  for (let i = 0; i < data.length; i += 16) {
    if (data[i + 3] > 200) {
      rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
    }
  }
  if (!rs.length) return '#e4c7b4';
  const med = (arr) => { arr.sort((a, b) => a - b); return arr[Math.floor(arr.length / 2)]; };
  return rgbToHex(med(rs), med(gs), med(bs));
}

/**
 * Extract an oval feathered PNG cutout from a transparent source canvas.
 */
function cropFeatheredOval(srcCanvas, cxNorm, cyNorm, rxNorm, ryNorm, outW = 200, outH = 200, ellipse = true) {
  const sx = clamp((cxNorm - rxNorm) * srcCanvas.width, 0, srcCanvas.width - 1);
  const sy = clamp((cyNorm - ryNorm) * srcCanvas.height, 0, srcCanvas.height - 1);
  const sw = clamp(rxNorm * 2 * srcCanvas.width, 2, srcCanvas.width - sx);
  const sh = clamp(ryNorm * 2 * srcCanvas.height, 2, srcCanvas.height - sy);

  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  // Apply gentle radial edge feather so face/hand/foot joins melt softly into mannequin
  const img = ctx.getImageData(0, 0, outW, outH);
  const d = img.data;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const nx = (x / (outW - 1)) * 2 - 1;
      const ny = (y / (outH - 1)) * 2 - 1;
      const dist = ellipse ? Math.hypot(nx, ny) : Math.max(Math.abs(nx), Math.abs(ny));
      const p = (y * outW + x) * 4;
      if (dist > 0.78) {
        const fade = clamp(1 - (dist - 0.78) / 0.22, 0, 1);
        d[p + 3] = Math.round(d[p + 3] * fade * fade);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

function drawSkeletonPreview(srcCanvas, landmarks) {
  const c = document.createElement('canvas');
  c.width = srcCanvas.width;
  c.height = srcCanvas.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(srcCanvas, 0, 0);
  if (!landmarks || landmarks.length < 29) return c.toDataURL('image/jpeg', 0.86);

  const pairs = [
    [11, 12], [11, 23], [12, 24], [23, 24],
    [11, 13], [13, 15], [12, 14], [14, 16],
    [23, 25], [25, 27], [24, 26], [26, 28],
    [27, 29], [28, 30], [27, 31], [28, 32],
    [15, 19], [16, 20],
  ];
  ctx.strokeStyle = '#635be8';
  ctx.lineWidth = Math.max(2, c.width * 0.008);
  ctx.lineCap = 'round';
  for (const [a, b] of pairs) {
    const p1 = landmarks[a], p2 = landmarks[b];
    if (!p1 || !p2) continue;
    ctx.beginPath();
    ctx.moveTo(p1.x * c.width, p1.y * c.height);
    ctx.lineTo(p2.x * c.width, p2.y * c.height);
    ctx.stroke();
  }
  for (const idx of [0, 11, 12, 13, 14, 15, 16, 19, 20, 23, 24, 25, 26, 27, 28, 31, 32]) {
    const p = landmarks[idx];
    if (!p) continue;
    ctx.fillStyle = '#4be1ff';
    ctx.beginPath();
    ctx.arc(p.x * c.width, p.y * c.height, Math.max(3, c.width * 0.012), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  return c.toDataURL('image/jpeg', 0.86);
}

async function isolateCanvasWithFallback(img, onProgress) {
  try {
    return await removeBackgroundNeural(img, onProgress);
  } catch {
    onProgress('Refining edges…', 0.65);
    return removeBackgroundLocal(img, { tolerance: 16, feather: 1 });
  }
}

/**
 * Face Scan: Isolates face cutout + skin tone using ORMBG + optional MediaPipe Face Landmarker.
 */
export async function scanFacePhoto(img, onProgress = () => {}) {
  onProgress('Cutting out face portrait…', 0.15);
  const cutout = await isolateCanvasWithFallback(img, onProgress);
  const work = cutout.workCanvas;

  let cx = 0.5, cy = 0.44, rx = 0.28, ry = 0.34;
  let engine = 'ormbg-face-crop';

  try {
    onProgress('Detecting facial landmarks…', 0.78);
    const faceLandmarker = await getFaceLandmarker();
    const res = faceLandmarker.detect(work);
    const pts = res?.faceLandmarks?.[0];
    if (pts && pts.length > 400) {
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      cx = (minX + maxX) / 2;
      cy = (minY + maxY) / 2 - (maxY - minY) * 0.06;
      rx = clamp((maxX - minX) * 0.58, 0.12, 0.48);
      ry = clamp((maxY - minY) * 0.62, 0.15, 0.48);
      engine = 'mediapipe-face+ormbg';
    }
  } catch {
    // Graceful centered oval crop fallback when MediaPipe Face CDN is offline
  }

  const skinToneHex = sampleSkinHex(work, cx, cy, rx * 0.45, ry * 0.35);
  const faceCutoutUrl = cropFeatheredOval(work, cx, cy, rx, ry, 220, 260, true);
  onProgress('Face scan complete!', 1);
  return { faceCutoutUrl, skinToneHex, engine };
}

/**
 * Full-Body AI Scan: MediaPipe BlazePose 33 + ORMBG full cutout + hands/feet/face crops + calibrated body stats.
 */
export async function scanFullBodyPhoto(img, { heightCm = 170, mannequinStyle = 'neutral' } = {}, onProgress = () => {}) {
  onProgress('Scanning body silhouette…', 0.12);
  const cutout = await isolateCanvasWithFallback(img, onProgress);
  const work = cutout.workCanvas;

  let landmarks = null;
  let bodyStats = null;

  try {
    onProgress('Running 33-point AI pose analysis…', 0.72);
    const poseLandmarker = await getPoseLandmarker();
    const res = poseLandmarker.detect(work);
    const rawPts = res?.landmarks?.[0];
    if (rawPts && rawPts.length >= 29) {
      landmarks = rawPts.map((p) => ({ x: p.x, y: p.y, z: p.z ?? 0, visibility: p.visibility ?? 1 }));
      bodyStats = computeBodyStatsFromLandmarks({
        landmarks,
        heightCm,
        mannequinStyle,
        imgWidth: work.width,
        imgHeight: work.height,
      });
    }
  } catch (err) {
    console.warn('MediaPipe Pose unavailable, using silhouette fallback:', err);
  }

  if (!bodyStats) {
    bodyStats = estimateBodyStatsManual({ heightCm, mannequinStyle, buildHint: 'balanced' });
  }

  onProgress('Extracting face, hands & feet…', 0.88);
  let faceCutoutUrl = null;
  let leftHandCutoutUrl = null;
  let rightHandCutoutUrl = null;
  let leftFootCutoutUrl = null;
  let rightFootCutoutUrl = null;
  let skinToneHex = '#e4c7b4';

  if (landmarks) {
    const nose = landmarks[0];
    const lEar = landmarks[7], rEar = landmarks[8];
    const lSh = landmarks[11], rSh = landmarks[12];
    const shSpan = Math.max(0.08, Math.hypot(lSh.x - rSh.x, lSh.y - rSh.y));

    // Face crop from nose + ear span
    const earDist = lEar && rEar ? Math.abs(lEar.x - rEar.x) : shSpan * 0.42;
    const faceRx = clamp(earDist * 0.68, 0.05, 0.16);
    const faceRy = clamp(faceRx * 1.24, 0.06, 0.18);
    faceCutoutUrl = cropFeatheredOval(work, nose.x, nose.y - faceRy * 0.05, faceRx, faceRy, 180, 220, true);
    skinToneHex = sampleSkinHex(work, nose.x, nose.y, faceRx * 0.35, faceRy * 0.3);

    // Hands from wrist (15/16) -> index (19/20)
    const handRad = clamp(shSpan * 0.24, 0.04, 0.11);
    const lWrist = landmarks[15], lIdx = landmarks[19] || lWrist;
    const rWrist = landmarks[16], rIdx = landmarks[20] || rWrist;
    leftHandCutoutUrl = cropFeatheredOval(work, (lWrist.x + lIdx.x) / 2, (lWrist.y + lIdx.y) / 2, handRad, handRad * 1.25, 110, 140, true);
    rightHandCutoutUrl = cropFeatheredOval(work, (rWrist.x + rIdx.x) / 2, (rWrist.y + rIdx.y) / 2, handRad, handRad * 1.25, 110, 140, true);

    // Feet from ankle (27/28) -> foot index (31/32)
    const footRx = clamp(shSpan * 0.26, 0.045, 0.12);
    const footRy = clamp(shSpan * 0.2, 0.035, 0.1);
    const lAnk = landmarks[27], lToe = landmarks[31] || lAnk;
    const rAnk = landmarks[28], rToe = landmarks[32] || rAnk;
    leftFootCutoutUrl = cropFeatheredOval(work, (lAnk.x + lToe.x) / 2, (lAnk.y + lToe.y) / 2, footRx, footRy, 120, 96, true);
    rightFootCutoutUrl = cropFeatheredOval(work, (rAnk.x + rToe.x) / 2, (rAnk.y + rToe.y) / 2, footRx, footRy, 120, 96, true);
  }

  const skeletonPreviewUrl = drawSkeletonPreview(work, landmarks);
  onProgress('Body scan complete!', 1);

  return {
    fullBodyCutoutUrl: cutout.dataUrl,
    skeletonPreviewUrl,
    faceCutoutUrl,
    leftHandCutoutUrl,
    rightHandCutoutUrl,
    leftFootCutoutUrl,
    rightFootCutoutUrl,
    skinToneHex,
    landmarks,
    bodyStats,
  };
}
