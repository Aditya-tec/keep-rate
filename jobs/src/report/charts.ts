// The two chart images of the weekly report (spec 8.6): a bar list laid out by satori, and the stars-vs-kept
// scatter as SVG, both rasterised by resvg with the bundled font. Pure up to the rasteriser.
import type { SkillPublicStats } from '@keeprate/protocol';
import {
  box,
  clip,
  GREEN,
  HEIGHT,
  INK,
  image,
  MUTED,
  type OgNode,
  PAPER,
  paper,
  printable,
  svg,
  text,
  WIDTH,
} from '../og/templates';
import { plottedSkills, type ScatterLayout, scatterPlot } from '../sitedata/scatter';
import { escapeXml } from '../sitedata/text';

const BAR_ROWS = 7;
const BAR = { width: 240, height: 24 };

const percent = (ratio: number | undefined): string => `${Math.round((ratio ?? 0) * 100)}%`;

/** The interval as a band, the observed keep rate as a mark, on a 0 to 100% track. */
function intervalBar(skill: SkillPublicStats): OgNode {
  const x = (ratio: number | undefined) => Math.round(Math.min(1, Math.max(0, ratio ?? 0)) * BAR.width);
  const lower = x(skill.wilsonLower);
  const body =
    `<rect x="0" y="10" width="${BAR.width}" height="4" fill="#d9d5ca"/>` +
    `<rect x="${lower}" y="5" width="${Math.max(2, x(skill.wilsonUpper) - lower)}" height="14" fill="#a9cdb7"/>` +
    `<rect x="${Math.min(BAR.width - 3, x(skill.keep))}" y="1" width="3" height="22" fill="${GREEN}"/>`;
  return image(svg(BAR.width, BAR.height, body), BAR.width, BAR.height);
}

export function topKeptImage(host: string, week: string, ranked: readonly SkillPublicStats[]): OgNode {
  const rows = ranked
    .slice(0, BAR_ROWS)
    .map((skill) =>
      box(
        { justifyContent: 'space-between', alignItems: 'center', height: 50, fontSize: 26 },
        text(`${skill.keepRank}. ${clip(skill.name, 30)}`, { width: 540 }),
        intervalBar(skill),
        text(percent(skill.keep), { width: 90, justifyContent: 'flex-end', fontWeight: 700, color: GREEN }),
        text(`n=${skill.n}`, { width: 130, justifyContent: 'flex-end', color: MUTED }),
      ),
    );
  return paper(
    host,
    `week-${week}`,
    text(`MOST KEPT SKILLS · ${week}`, { fontSize: 36, fontWeight: 700, marginBottom: 10 }),
    ...rows,
  );
}

const REPORT_LAYOUT: ScatterLayout = {
  width: WIDTH,
  height: HEIGHT,
  margin: { top: 84, right: 48, bottom: 88, left: 128 },
  fontSize: 22,
  labels: 4,
  yStep: 0.25,
  dot: 10,
};

/** Stars vs kept for the report, on receipt paper. */
export function scatterSvg(week: string, ranked: readonly SkillPublicStats[]): string {
  const skills = plottedSkills(ranked);
  const plot = scatterPlot(skills, REPORT_LAYOUT);
  const { area } = plot;
  const label = (x: number, y: number, content: string, anchor: string, extra = '') =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" ${extra}>${escapeXml(content)}</text>`;
  const grid = (x1: number, y1: number, x2: number, y2: number) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#d9d5ca" stroke-width="1.5"/>`;
  const parts = [
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="${PAPER}"/>`,
    label(48, 52, `STARS VS KEPT · ${week}`, 'start', `font-size="34" font-weight="700" fill="${INK}"`),
    `<g font-size="22" fill="${MUTED}">`,
    ...plot.yTicks.map(
      (t) => grid(area.x0, t.y, area.x1, t.y) + label(area.x0 - 12, t.y + 8, t.label, 'end'),
    ),
    ...plot.xTicks.map((t) => grid(t.x, area.y0, t.x, area.y1) + label(t.x, area.y1 + 30, t.label, 'middle')),
    label((area.x0 + area.x1) / 2, HEIGHT - 20, 'GitHub stars (log scale)', 'middle'),
    label(
      28,
      (area.y0 + area.y1) / 2,
      'Keep rate, lower bound',
      'middle',
      `transform="rotate(-90 28 ${(area.y0 + area.y1) / 2})"`,
    ),
    '</g>',
    ...plot.points.map(
      (p) =>
        `<line x1="${p.x}" y1="${p.y}" x2="${p.x}" y2="${p.top}" stroke="${MUTED}" stroke-width="2" stroke-opacity="0.7"/>`,
    ),
    ...plot.points.map(
      (p) => `<circle cx="${p.x}" cy="${p.y}" r="8" fill="${GREEN}" stroke="${PAPER}" stroke-width="3"/>`,
    ),
    `<g font-size="22" fill="${INK}">`,
    ...plot.labels.map((l) =>
      label(l.x, l.y, printable(l.text), l.anchor, `stroke="${PAPER}" stroke-width="5" paint-order="stroke"`),
    ),
    '</g>',
  ];
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" ` +
    `viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="JetBrains Mono NL">${parts.join('')}</svg>`
  );
}
