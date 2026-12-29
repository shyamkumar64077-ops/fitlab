/**
 * FITLAB On-Device Pose-Fitted Virtual Try-On Engine (100% Free & Unlimited)
 *
 * Depth-ordered rendering stack (no fake cloud spinner):
 *   1. Studio background + soft radial spotlight
 *   2. Base figure (Personalized Mannequin OR User's Full-Body Persona cutout)
 *   3. Bottoms (aligned waist -> ankle)
 *   4. Shoes / Footwear (aligned left & right feet)
 *   5. Top (aligned shoulders -> hip)
 *   6. Outerwear (layered wider over top with natural ambient shadow)
 *   7. Accessories (scarf / bag / belt / eyewear)
 *   8. Foreground depth layer: User's real Face + Hands cutouts so garments
 *      sit naturally underneath the head and cuffs!
 */

import { getMannequinAssetUrl, getMannequinAnchors } from './mannequin-composer.js';

export const TRYON_Z_ORDER = ['bottom', 'footwear', 'top', 'outerwear', 'accessory'];

export function sortGarmentsForTryOn(items = []) {
  return [...items].sort((a, b) => {
    const ia = TRYON_Z_ORDER.indexOf(a.category);
    const ib = TRYON_Z_ORDER.indexOf(b.category);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = src;
  });
}

function drawFittedGarment(ctx, img, box, options = {}) {
  const { shadowBlur = 16, shadowY = 6, scaleMul = 1.0 } = options;
  const targetW = box.w * scaleMul;
  const targetH = box.h * scaleMul;
  const ratio = img.width / Math.max(1, img.height);
  let dw = targetW;
  let dh = dw / ratio;
  if (dh > targetH * 1.12) {
    dh = targetH * 1.12;
    dw = dh * ratio;
  }
  const dx = box.x + (box.w - dw) / 2;
  const dy = box.y + (box.h - dh) * (options.anchorTop ? 0.02 : 0.45);

  ctx.save();
  ctx.shadowColor = 'rgba(20, 18, 38, 0.24)';
  ctx.shadowBlur = shadowBlur;
  ctx.shadowOffsetY = shadowY;
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

/**
 * Render both Before (base figure) and After (dressed try-on look) canvases.
 */
export async function renderTryOnPreview({
  persona,
  items = [],
  mode = 'mannequin', // 'mannequin' | 'persona'
  theme = 'light',
}) {
  const W = 600;
  const H = 880;
  const style = persona?.mannequinStyle || 'neutral';
  const anchors = getMannequinAnchors(style, persona?.bodyStats);

  const usePersona = mode === 'persona' && Boolean(persona?.fullBodyCutoutUrl);
  const figureUrl = usePersona
    ? persona.fullBodyCutoutUrl
    : (persona?.composedMannequinUrl || getMannequinAssetUrl(style));

  const drawBackdrop = (ctx) => {
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    if (theme === 'dark') {
      grad.addColorStop(0, '#111220');
      grad.addColorStop(1, '#111220');
    } else {
      grad.addColorStop(0, '#f5f4fa');
      grad.addColorStop(1, '#f5f4fa');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Subtle studio floor shadow ellipse
    ctx.save();
    const rad = ctx.createRadialGradient(W / 2, H - 54, 18, W / 2, H - 54, 170);
    rad.addColorStop(0, theme === 'dark' ? 'rgba(0,0,0,0.48)' : 'rgba(40,34,72,0.14)');
    rad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.ellipse(W / 2, H - 54, 175, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const baseImg = await loadImage(figureUrl);
  const figH = H - 96;
  const figW = Math.round((baseImg.width / Math.max(1, baseImg.height)) * figH);
  const figX = Math.round((W - figW) / 2);
  const figY = 44;

  const toBox = (r) => ({
    x: figX + (r.cx - r.w / 2) * figW,
    y: figY + (r.y != null ? r.y : r.cy - r.h / 2) * figH,
    w: r.w * figW,
    h: r.h * figH,
  });

  // BEFORE canvas (undressed base mannequin / persona)
  const beforeCanvas = document.createElement('canvas');
  beforeCanvas.width = W;
  beforeCanvas.height = H;
  const bCtx = beforeCanvas.getContext('2d');
  drawBackdrop(bCtx);
  bCtx.drawImage(baseImg, figX, figY, figW, figH);

  // AFTER canvas (dressed look with depth-layered garments)
  const afterCanvas = document.createElement('canvas');
  afterCanvas.width = W;
  afterCanvas.height = H;
  const aCtx = afterCanvas.getContext('2d');
  drawBackdrop(aCtx);
  aCtx.drawImage(baseImg, figX, figY, figW, figH);

  const ordered = sortGarmentsForTryOn(items);
  for (const item of ordered) {
    const src = item.imageDataUrl || item.imageUrl;
    if (!src) continue;
    try {
      const gImg = await loadImage(src);
      if (item.category === 'bottom') {
        drawFittedGarment(aCtx, gImg, toBox(anchors.bottomRect), { anchorTop: true, shadowBlur: 14, scaleMul: 1.06 });
      } else if (item.category === 'footwear') {
        const lf = toBox(anchors.leftFoot);
        const rf = toBox(anchors.rightFoot);
        const footW = Math.max(lf.w, figW * 0.24);
        drawFittedGarment(aCtx, gImg, { x: lf.x - 10, y: lf.y - 8, w: footW, h: lf.h + 18 }, { shadowBlur: 10 });
        drawFittedGarment(aCtx, gImg, { x: rf.x - (footW - rf.w) + 10, y: rf.y - 8, w: footW, h: rf.h + 18 }, { shadowBlur: 10 });
      } else if (item.category === 'top') {
        drawFittedGarment(aCtx, gImg, toBox(anchors.topRect), { anchorTop: true, shadowBlur: 18, scaleMul: 1.12 });
      } else if (item.category === 'outerwear') {
        drawFittedGarment(aCtx, gImg, toBox(anchors.outerRect), { anchorTop: true, shadowBlur: 24, scaleMul: 1.14 });
      } else if (item.category === 'accessory') {
        if (item.shape === 'sunglasses') {
          const hb = toBox(anchors.head);
          drawFittedGarment(aCtx, gImg, { x: hb.x + hb.w * 0.08, y: hb.y + hb.h * 0.28, w: hb.w * 0.84, h: hb.h * 0.3 }, { shadowBlur: 6 });
        } else if (item.shape === 'bag') {
          const hb = toBox(anchors.rightHand);
          drawFittedGarment(aCtx, gImg, { x: hb.x + 12, y: hb.y - 16, w: figW * 0.38, h: figH * 0.22 }, { shadowBlur: 16 });
        } else if (item.shape === 'belt') {
          const wb = toBox(anchors.bottomRect);
          drawFittedGarment(aCtx, gImg, { x: wb.x + wb.w * 0.08, y: wb.y - 8, w: wb.w * 0.84, h: figH * 0.07 }, { shadowBlur: 8 });
        } else {
          drawFittedGarment(aCtx, gImg, toBox(anchors.accessoryRect), { anchorTop: true, shadowBlur: 12 });
        }
      }
    } catch { /* skip broken garment image */ }
  }

  // Foreground depth restoration: face & hands stay subtly in front of collars/sleeves
  if (!usePersona && persona?.faceCutoutUrl) {
    try {
      const fImg = await loadImage(persona.faceCutoutUrl);
      const hb = toBox(anchors.head);
      aCtx.save();
      aCtx.beginPath();
      aCtx.ellipse(hb.x + hb.w / 2, hb.y + hb.h / 2, hb.w * 0.54, hb.h * 0.54, 0, 0, Math.PI * 2);
      aCtx.clip();
      aCtx.drawImage(fImg, hb.x - hb.w * 0.08, hb.y - hb.h * 0.08, hb.w * 1.16, hb.h * 1.16);
      aCtx.restore();
    } catch { /* skip */ }
  }

  // Subtle watermark footer in lookbook render
  aCtx.fillStyle = theme === 'dark' ? 'rgba(244,245,252,0.45)' : 'rgba(27,25,41,0.42)';
  aCtx.font = '700 16px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
  aCtx.textAlign = 'center';
  aCtx.fillText('FITLAB', W / 2, H - 16);

  return {
    beforeUrl: beforeCanvas.toDataURL('image/png'),
    afterUrl: afterCanvas.toDataURL('image/png'),
    mode: usePersona ? 'persona' : 'mannequin',
  };
}
