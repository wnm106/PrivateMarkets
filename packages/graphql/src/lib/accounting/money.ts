/**
 * Amounts in the books are kept to the cent. Splits use the largest remainder, so
 * the parts always add up exactly to the whole.
 */

export function cents(value: number): number {
  return Math.round(value * 100);
}

export function money(value: number): number {
  // + 0 turns -0 into 0, so a figure that comes to nothing reads as zero.
  return cents(value) / 100 + 0;
}

/**
 * Split `total` across `weights` to the cent, by largest remainder: the parts
 * add up exactly to the total. Zero or negative weights get nothing; with no
 * positive weight the total goes to the first part.
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  if (!weights.length) return [];
  const whole = cents(total);
  const positive = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const sum = positive.reduce((acc, weight) => acc + weight, 0);
  if (sum <= 0) return weights.map((_, index) => (index === 0 ? whole / 100 : 0));
  const raw = positive.map((weight) => (whole * weight) / sum);
  const floors = raw.map((value) => Math.trunc(value));
  let left = whole - floors.reduce((acc, value) => acc + value, 0);
  const order = raw
    .map((value, index) => ({ index, rest: Math.abs(value - floors[index]) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  const step = left >= 0 ? 1 : -1;
  for (let at = 0; left !== 0 && order.length; at = (at + 1) % order.length) {
    if (positive[order[at].index] > 0) {
      floors[order[at].index] += step;
      left -= step;
    }
  }
  return floors.map((value) => value / 100);
}
