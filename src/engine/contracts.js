/**
 * Rattle-inspired runtime contract assertions (`requires` / `ensures`).
 * Keeps FITLAB's outfit combinatorics and scoring engine provably sound at runtime
 * and under automated tests without external proof-assistant dependencies.
 */

export class ContractViolation extends Error {
  /**
   * @param {'requires' | 'ensures'} kind
   * @param {string} label
   * @param {string} [detail]
   */
  constructor(kind, label, detail = '') {
    super(`Contract [${kind}] failed: ${label}${detail ? ` (${detail})` : ''}`);
    this.name = 'ContractViolation';
    this.kind = kind;
    this.label = label;
  }
}

export function requires(condition, label, detail = '') {
  if (!condition) {
    throw new ContractViolation('requires', label, detail);
  }
}

export function ensures(condition, label, detail = '') {
  if (!condition) {
    throw new ContractViolation('ensures', label, detail);
  }
}

export function inRange(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function validLandmark(pt) {
  return Boolean(pt) && inRange(pt.x, -0.25, 1.25) && inRange(pt.y, -0.25, 1.25);
}

export function validBodyStats(stats) {
  requires(stats && typeof stats === 'object', 'bodyStats object provided');
  requires(inRange(stats.heightCm, 120, 230), 'heightCm realistic', String(stats.heightCm));
  requires(inRange(stats.estWeightKg, 30, 220), 'estWeightKg realistic', String(stats.estWeightKg));
  requires(inRange(stats.shoulderHipRatio, 0.55, 1.85), 'shoulderHipRatio valid', String(stats.shoulderHipRatio));
  return true;
}

