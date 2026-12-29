/**
 * Garment renderer: renders real transparent photographic cutouts exclusively.
 * Falls back to a clean minimal photo-tile placeholder (no cartoon SVG clothes).
 */

export function renderGarmentSVG(item, size = 140) {
  const imgSrc = item?.imageDataUrl || item?.imageUrl;
  if (imgSrc) {
    return `<img class="garment-cutout" src="${imgSrc}" alt="${escapeAttr(item.name)}" width="${size}" height="${size}" draggable="false" />`;
  }

  const label = item?.name ? escapeAttr(item.name.slice(0, 14)) : 'Photo';
  return `
    <div class="garment-empty-swatch" style="--swatch:${escapeAttr(item?.hex || '#d8d6e4')};width:${Math.round(size * 0.8)}px;height:${Math.round(size * 0.88)}px">
      <span class="swatch-plus">+</span>
      <small>${label}</small>
    </div>`;
}

export function guessShape(category, name = '') {
  const n = name.toLowerCase();
  if (category === 'outerwear') return n.includes('blazer') ? 'blazer' : n.includes('overshirt') || n.includes('jacket') ? 'overshirt' : 'coat';
  if (category === 'top') return n.includes('knit') || n.includes('sweater') ? 'knit' : n.includes('tee') ? 'tee' : n.includes('dress') ? 'dress' : 'shirt';
  if (category === 'bottom') return n.includes('skirt') ? 'skirt' : n.includes('jean') ? 'jeans' : 'trousers';
  if (category === 'footwear') return n.includes('loafer') ? 'loafers' : n.includes('boot') ? 'boots' : 'sneakers';
  if (n.includes('scarf')) return 'scarf';
  if (n.includes('glass')) return 'sunglasses';
  if (n.includes('belt')) return 'belt';
  return 'bag';
}

function escapeAttr(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
