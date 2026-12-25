// Geometry of the stars-vs-kept chart (spec 9.1, P1): GitHub stars across on a log scale, the Wilson lower
// bound up, the rest of the interval as a whisker. Pure; the web pages and the weekly report only draw it.
import type { ScatterData, ScatterPlot, SkillPublicStats } from '@keeprate/protocol';

/** Past this many ranked skills, only the ones with the largest samples are drawn. */
export const MAX_SCATTER_POINTS = 200;

export interface ScatterLayout {
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  fontSize: number;
  /** How many of the biggest gaps are named, on each side (kept above its stars, and below). */
  labels: number;
  /** Distance of the y ticks, as a ratio. */
  yStep: number;
  /** Radius a dot takes up, ring included. */
  dot: number;
}

export const FULL_LAYOUT: ScatterLayout = {
  width: 720,
  height: 440,
  margin: { top: 16, right: 24, bottom: 52, left: 62 },
  fontSize: 13,
  labels: 3,
  yStep: 0.25,
  dot: 6,
};

export const TEASER_LAYOUT: ScatterLayout = {
  width: 360,
  height: 220,
  margin: { top: 10, right: 16, bottom: 42, left: 50 },
  fontSize: 12,
  labels: 0,
  yStep: 0.5,
  dot: 6,
};

const round = (x: number): number => Math.round(x * 10) / 10;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const logStars = (stars: number): number => Math.log10(Math.max(1, stars));

export function starLabel(value: number): string {
  if (value >= 1_000_000) return `${value / 1_000_000}M`;
  return value >= 1000 ? `${value / 1000}k` : String(value);
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Where the text lies: `y` is its baseline, with most of the letters above it and the descenders below. */
function textBox(
  { x, y, anchor }: { x: number; y: number; anchor: 'start' | 'middle' | 'end' },
  width: number,
  size: number,
): Box {
  const x0 = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2;
  return { x0, x1: x0 + width, y0: y - size * 0.8, y1: y + size * 0.2 };
}

function clipName(name: string, max: number): string {
  const chars = Array.from(name);
  return chars.length <= max
    ? name
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

/**
 * Names the biggest gaps of both directions. A name goes right of, left of, above or below its point,
 * whichever is free; one that fits nowhere is left out (the table below the chart has every value).
 */
function placeLabels(
  skills: readonly SkillPublicStats[],
  points: ScatterPlot['points'],
  layout: ScatterLayout,
  area: ScatterPlot['area'],
): ScatterPlot['labels'] {
  if (layout.labels <= 0) return [];
  const gaps = skills.map((skill, point) => ({ point, gap: skill.gap ?? 0 }));
  const side = (sign: 1 | -1) =>
    gaps
      .filter((g) => g.gap * sign > 0)
      .sort((a, b) => (b.gap - a.gap) * sign || a.point - b.point)
      .slice(0, layout.labels);
  const chosen = [...side(1), ...side(-1)].sort(
    (a, b) => Math.abs(b.gap) - Math.abs(a.gap) || a.point - b.point,
  );

  const size = layout.fontSize;
  const dot = ({ x, y }: ScatterPlot['points'][number]): Box => ({
    x0: x - layout.dot,
    y0: y - layout.dot,
    x1: x + layout.dot,
    y1: y + layout.dot,
  });
  // A name never covers another name or a named dot, and covers other dots only when it has no other place.
  const taken: Box[] = chosen.map(({ point }) => dot(points[point] as ScatterPlot['points'][number]));
  const dots = points.map(dot);
  const labels: ScatterPlot['labels'] = [];
  for (const { point } of chosen) {
    const { x, y } = points[point] as ScatterPlot['points'][number];
    const text = clipName((skills[point] as SkillPublicStats).name, 22);
    // An estimate on the generous side; the site's font is the visitor's own.
    const width = Array.from(text).length * size * 0.62;
    const gap = layout.dot + 2;
    // The baseline that centres a name on its dot.
    const level = y + size * 0.3;
    const places = (
      [
        ['start', x + gap, level],
        ['end', x - gap, level],
        ['middle', x, y - gap - size * 0.2],
        ['middle', x, y + gap + size * 0.8],
      ] as const
    ).map(([anchor, atX, atY]) => {
      // The box belongs to what is drawn: the same anchor and rounded baseline go into the chart.
      const at = { anchor, x: round(atX), y: round(atY) };
      return { ...at, box: textBox(at, width, size) };
    });
    const inside = places.filter(
      ({ box }) =>
        box.x0 >= area.x0 &&
        box.x1 <= layout.width - 2 &&
        box.y0 >= 0 &&
        box.y1 <= area.y1 &&
        !taken.some((other) => overlaps(box, other)),
    );
    const free = inside.find(({ box }) => !dots.some((other) => overlaps(box, other))) ?? inside[0];
    if (!free) continue;
    taken.push(free.box);
    labels.push({ x: free.x, y: free.y, anchor: free.anchor, text, point });
  }
  return labels;
}

export function scatterPlot(skills: readonly SkillPublicStats[], layout: ScatterLayout): ScatterPlot {
  const { width, height, margin } = layout;
  const area = { x0: margin.left, y0: margin.top, x1: width - margin.right, y1: height - margin.bottom };
  // Whole decades around the data, at least one.
  const logs = skills.map((s) => logStars(s.stars));
  const first = logs.length > 0 ? Math.floor(Math.min(...logs)) : 0;
  const last = Math.max(first + 1, Math.ceil(Math.max(first, ...logs)));
  const xOf = (log: number) => round(area.x0 + ((log - first) / (last - first)) * (area.x1 - area.x0));
  const yOf = (ratio: number) => round(area.y1 - clamp01(ratio) * (area.y1 - area.y0));

  const points = skills.map((skill) => ({
    x: xOf(logStars(skill.stars)),
    y: yOf(skill.wilsonLower ?? 0),
    top: yOf(skill.wilsonUpper ?? 0),
  }));
  const xTicks = Array.from({ length: last - first + 1 }, (_, i) => ({
    x: xOf(first + i),
    label: starLabel(10 ** (first + i)),
  }));
  const yTicks = Array.from({ length: Math.round(1 / layout.yStep) + 1 }, (_, i) => ({
    y: yOf(i * layout.yStep),
    label: `${Math.round(i * layout.yStep * 100)}%`,
  }));
  return { width, height, area, xTicks, yTicks, points, labels: placeLabels(skills, points, layout, area) };
}

const byKeepRank = (a: SkillPublicStats, b: SkillPublicStats) =>
  (a.keepRank as number) - (b.keepRank as number);

/** The published skills that have a rank, best keep rank first. Nothing else is ever plotted or listed. */
export function rankedSkills(skills: readonly SkillPublicStats[]): SkillPublicStats[] {
  return skills.filter((s) => s.status === 'published' && s.keepRank !== undefined).sort(byKeepRank);
}

/** The ranked skills that are drawn: all of them, or the MAX_SCATTER_POINTS with the largest samples. */
export function plottedSkills(ranked: readonly SkillPublicStats[]): SkillPublicStats[] {
  return [...ranked]
    .sort((a, b) => (b.n as number) - (a.n as number) || byKeepRank(a, b))
    .slice(0, MAX_SCATTER_POINTS)
    .sort(byKeepRank);
}

export function scatterData(skills: readonly SkillPublicStats[], generatedAt: string): ScatterData {
  const ranked = rankedSkills(skills);
  const shown = plottedSkills(ranked);
  return {
    schema: 1,
    generatedAt,
    ranked: ranked.length,
    skills: shown,
    full: scatterPlot(shown, FULL_LAYOUT),
    teaser: scatterPlot(shown, TEASER_LAYOUT),
  };
}
