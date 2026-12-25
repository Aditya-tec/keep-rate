// The weekly sparkline of a skill page, and the meter of an unlocking skill.
import { describe, expect, it } from 'vitest';
import { UNLOCK_NOTE, unlockCount } from '../src/lib/skill-text';
import { SPARK, sparkline, weekStart } from '../src/lib/sparkline';

const week = (name: string, keep = 0.5, n = 40) => ({ week: name, keep, n });

describe('sparkline', () => {
  it('finds the Monday of an ISO week, across years', () => {
    const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
    expect(weekStart('2026-W52')).toBe(day('2026-12-21'));
    expect(weekStart('2027-W01')).toBe(day('2027-01-04'));
    expect([weekStart('2026-52'), weekStart('2026-W54'), weekStart('x')]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('needs three usable weeks', () => {
    expect(sparkline(undefined)).toBeUndefined();
    expect(sparkline([week('2026-W50'), week('2026-W51')])).toBeUndefined();
    expect(sparkline([week('2026-W50'), week('2026-W51'), week('bad'), week('2026-W52', 2)])).toBeUndefined();
  });

  it('draws 0 to 100% and says the same in words', () => {
    const spark = sparkline([week('2026-W52', 1), week('2026-W50', 0), week('2026-W51', 0.5)]);
    const { width, height, pad } = SPARK;
    expect(spark?.lines).toEqual([`${pad},${height - pad} ${width / 2},${height / 2} ${width - pad},${pad}`]);
    expect(spark?.lone).toEqual([]);
    expect(spark?.last).toEqual({ x: width - pad, y: pad });
    expect(spark?.summary).toBe(
      'Keep rate by week, 2026-W50 to 2026-W52: 0% to 100%, lowest 0%, highest 100%.',
    );
    expect(spark?.weeks.map((w) => w.week)).toEqual(['2026-W50', '2026-W51', '2026-W52']);
  });

  it('draws nothing across a week without a published number, but joins the turn of the year', () => {
    const spark = sparkline([week('2026-W46'), week('2026-W49'), week('2026-W50')]);
    expect(spark?.lines).toHaveLength(1);
    expect(spark?.lone).toHaveLength(1);
    const year = sparkline([week('2026-W52'), week('2026-W53'), week('2027-W01')]);
    expect(year?.lines).toHaveLength(1);
    expect(year?.lone).toEqual([]);
  });
});

describe('unlock meter', () => {
  it('counts installs toward the requirement and names both bars in words', () => {
    expect([14, 99, -3, 7.9].map((n) => unlockCount({ n }))).toEqual([14, 25, 0, 7]);
    expect(unlockCount({})).toBe(0);
    expect(UNLOCK_NOTE).toBe('Published at 25 installs from 10+ networks.');
  });
});
