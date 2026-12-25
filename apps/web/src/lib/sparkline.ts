// Geometry and wording of the weekly keep-rate sparkline on a skill page (spec 9.1, P1). Pure.
import type { SkillPageData } from '@keeprate/protocol';
import { formatPercent } from './format';

export type Trend = NonNullable<SkillPageData['trend']>;

/** Fewer published weeks than this is not a trend. */
export const MIN_TREND_WEEKS = 3;
export const SPARK = { width: 240, height: 60, pad: 6 };

export interface SparkPoint {
  x: number;
  y: number;
}

export interface Sparkline {
  /** `points` of one polyline per run of consecutive weeks. */
  lines: string[];
  /** Weeks with no neighbour, which a line cannot show. */
  lone: SparkPoint[];
  last: SparkPoint;
  /** The text alternative. */
  summary: string;
  weeks: Trend;
}

const DAY = 86_400_000;

/** The Monday of an ISO week "YYYY-Www" as days since 1970, or undefined. */
export function weekStart(week: string): number | undefined {
  const match = /^(\d{4})-W(\d{2})$/.exec(week);
  const number = Number(match?.[2]);
  if (!match || number < 1 || number > 53) return undefined;
  // 4 January is always in week 1.
  const fourth = new Date(Date.UTC(Number(match[1]), 0, 4));
  return fourth.getTime() / DAY - ((fourth.getUTCDay() + 6) % 7) + (number - 1) * 7;
}

/** The scale is always 0 to 100%, so that a small wobble does not look like a swing. */
export function sparkline(trend: Trend | undefined): Sparkline | undefined {
  const weeks = (trend ?? [])
    .flatMap((w) => {
      const day = weekStart(w.week);
      return day !== undefined && w.keep >= 0 && w.keep <= 1 ? [{ ...w, day }] : [];
    })
    .sort((a, b) => a.day - b.day);
  if (weeks.length < MIN_TREND_WEEKS) return undefined;

  const { width, height, pad } = SPARK;
  const first = weeks[0] as (typeof weeks)[number];
  const final = weeks.at(-1) as (typeof weeks)[number];
  const span = Math.max(1, final.day - first.day);
  const round = (x: number) => Math.round(x * 10) / 10;
  const points = weeks.map((w) => ({
    x: round(pad + ((w.day - first.day) / span) * (width - 2 * pad)),
    y: round(pad + (1 - w.keep) * (height - 2 * pad)),
  }));

  // A week without a published number breaks the line: nothing is drawn across it.
  const runs: SparkPoint[][] = [];
  weeks.forEach((w, i) => {
    const point = points[i] as SparkPoint;
    const run = runs.at(-1);
    if (run && w.day - (weeks[i - 1] as (typeof weeks)[number]).day === 7) run.push(point);
    else runs.push([point]);
  });

  const keeps = weeks.map((w) => w.keep);
  return {
    lines: runs.filter((run) => run.length > 1).map((run) => run.map((p) => `${p.x},${p.y}`).join(' ')),
    lone: runs.filter((run) => run.length === 1).map((run) => run[0] as SparkPoint),
    last: points.at(-1) as SparkPoint,
    summary:
      `Keep rate by week, ${first.week} to ${final.week}: ${formatPercent(first.keep)} to ` +
      `${formatPercent(final.keep)}, lowest ${formatPercent(Math.min(...keeps))}, highest ` +
      `${formatPercent(Math.max(...keeps))}.`,
    weeks: weeks.map(({ week, keep, n }) => ({ week, keep, n })),
  };
}
