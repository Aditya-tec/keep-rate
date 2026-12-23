export interface WilsonInterval {
  lower: number;
  upper: number;
  p: number;
}

/** Spec 4.13. k keepers out of n eligible installs. n = 0 gives the whole [0, 1] range. */
export function wilson(k: number, n: number, z = 1.96): WilsonInterval {
  if (!(n > 0)) return { lower: 0, upper: 1, p: 0 };
  const p = Math.min(Math.max(k, 0), n) / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  // The outer min/max only absorbs floating-point error at p = 0 and p = 1.
  return {
    lower: Math.min(p, Math.max(0, center - margin)),
    upper: Math.max(p, Math.min(1, center + margin)),
    p,
  };
}
