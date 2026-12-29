/**
 * FITLAB starts completely clean with ZERO pre-loaded/animated starter clothes.
 * Every shelf displays a clean "+ Add photo" box so users build their real closet
 * using the built-in ORMBG AI background remover.
 */

export const LEGACY_STARTER_IDS = new Set([
  'ow-1', 'ow-2', 'ow-3',
  'tp-1', 'tp-2', 'tp-3', 'tp-4', 'tp-5', 'tp-6',
  'bt-1', 'bt-2', 'bt-3',
  'fw-1', 'fw-2', 'fw-3',
  'ac-1', 'ac-2', 'ac-3', 'ac-4',
]);

// Alias preserved for compatibility
export const LEGACY_SVG_IDS = LEGACY_STARTER_IDS;

export const SEED_WARDROBE = [];

export const CATEGORY_META = {
  outerwear: { label: 'Jackets', short: 'Outer', order: 0 },
  top: { label: 'Tops', short: 'Top', order: 1 },
  bottom: { label: 'Bottoms', short: 'Bottom', order: 2 },
  footwear: { label: 'Shoes', short: 'Shoes', order: 3 },
  accessory: { label: 'Accessories', short: 'Accent', order: 4 },
};

export const SHELVES = [
  { id: 'jackets', label: 'Jackets & Coats', category: 'outerwear', defaultShape: 'coat' },
  { id: 'tops', label: 'Tops', category: 'top', defaultShape: 'shirt' },
  { id: 'bottoms', label: 'Bottoms', category: 'bottom', defaultShape: 'trousers' },
  { id: 'shoes', label: 'Shoes', category: 'footwear', defaultShape: 'sneakers' },
  { id: 'bags', label: 'Bags', category: 'accessory', defaultShape: 'bag' },
  { id: 'neckwear', label: 'Neckwear', category: 'accessory', defaultShape: 'scarf' },
  { id: 'belts', label: 'Belts', category: 'accessory', defaultShape: 'belt' },
  { id: 'eyewear', label: 'Eyewear', category: 'accessory', defaultShape: 'sunglasses' },
];
