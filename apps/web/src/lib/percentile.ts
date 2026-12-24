// "Higher than about X% of setups", from the merged histogram bins of distribution.json (spec 8.3).
import type { HistogramBin } from '@keeprate/protocol';

export function isBins(value: unknown): value is HistogramBin[] {
  return (
    Array.isArray(value) &&
    value.every((bin) => {
      const { lo, hi, count } = (bin ?? {}) as Record<string, unknown>;
      return typeof lo === 'number' && typeof count === 'number' && (hi === null || typeof hi === 'number');
    })
  );
}

/** Share of installs below `value`; the bin that contains it counts half. */
export function percentileBelow(bins: readonly HistogramBin[], value: number): number | undefined {
  const total = bins.reduce((sum, bin) => sum + bin.count, 0);
  if (!(total > 0)) return undefined;
  let below = 0;
  for (const bin of bins) {
    if (bin.hi !== null && value > bin.hi) below += bin.count;
    else if (value >= bin.lo) below += bin.count / 2;
  }
  return Math.min(99, Math.max(1, Math.round((below / total) * 100)));
}
