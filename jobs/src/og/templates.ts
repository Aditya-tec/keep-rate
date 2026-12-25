// Satori element trees for the 1200x630 Open Graph images (spec 9.3): receipt paper, mono type, simple
// SVG shapes, no emoji. Pure functions of their data, so a hash of source plus data identifies an image.
import {
  ARCHETYPES,
  type ArchetypeKey,
  type Band,
  bandRangeLabel,
  type LeaderboardData,
  PUBLISH_MIN_N,
  type SkillPageData,
} from '@keeprate/protocol';
import { RANK_MIN_N, RANK_MIN_NETS } from '../aggregate/compute';

export const WIDTH = 1200;
export const HEIGHT = 630;
export const FONT_FAMILY = 'KeepRate Mono';

export const PAPER = '#faf7f0';
export const INK = '#111111';
export const MUTED = '#5c5a55';
export const GREEN = '#0f7b3e';
const RED = '#c62828';

export interface OgNode {
  type: string;
  props: Record<string, unknown>;
}

type Style = Record<string, string | number>;

export const box = (style: Style, ...children: OgNode[]): OgNode => ({
  type: 'div',
  props: { style: { display: 'flex', ...style }, children },
});

export const text = (content: string, style: Style = {}): OgNode => ({
  type: 'div',
  props: { style: { display: 'flex', whiteSpace: 'pre', ...style }, children: content },
});

const column = (style: Style, ...children: OgNode[]): OgNode =>
  box({ flexDirection: 'column', ...style }, ...children);

export function image(svg: string, width: number, height: number): OgNode {
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return { type: 'img', props: { src, width, height, style: { width, height } } };
}

export const svg = (width: number, height: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;

/** Only what the bundled font can draw; anything else would render as an empty box. */
export function printable(value: string): string {
  return value.replace(
    /[^\x20-\x7e\u00a0-\u017f\u0384-\u03ce\u0400-\u045f\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u2248]/gu,
    '?',
  );
}

export function clip(value: string, max: number): string {
  const chars = Array.from(printable(value));
  return chars.length <= max
    ? chars.join('')
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

function barcode(seed: string): OgNode {
  let x = 0;
  let bars = '';
  for (let i = 0; x < 250; i++) {
    const code = seed.charCodeAt(i % seed.length) + i * 7;
    const bar = 2 + (code % 3) * 2;
    bars += `<rect x="${x}" y="0" width="${bar}" height="34" fill="${INK}"/>`;
    x += bar + 2 + ((code >> 2) % 3) * 2;
  }
  return image(svg(260, 34, bars), 260, 34);
}

const rule = (): OgNode => box({ width: '100%', height: 0, borderTop: `3px dashed ${INK}` });

/** The torn lower edge of the paper. */
function tear(): OgNode {
  let points = '0,18';
  for (let x = 0; x < WIDTH; x += 30) points += ` ${x + 15},0 ${x + 30},18`;
  return image(svg(WIDTH, 18, `<polygon points="${points}" fill="${INK}"/>`), WIDTH, 18);
}

export function paper(host: string, seed: string, ...body: OgNode[]): OgNode {
  return column(
    { width: WIDTH, height: HEIGHT, backgroundColor: PAPER, color: INK, fontFamily: FONT_FAMILY },
    column(
      { flexGrow: 1, padding: '36px 64px 22px 64px' },
      box(
        { justifyContent: 'space-between', fontSize: 26, marginBottom: 18 },
        text('KEEPRATE · SKILL RECEIPT', { fontWeight: 700 }),
        text('last 30 days', { color: MUTED }),
      ),
      rule(),
      column({ flexGrow: 1, justifyContent: 'center' }, ...body),
      rule(),
      box(
        { justifyContent: 'space-between', alignItems: 'center', marginTop: 18, fontSize: 26 },
        barcode(seed),
        text(`${printable(host)} · npx keeprate-cli`),
      ),
    ),
    tear(),
  );
}

const stroke = `stroke="${INK}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"`;

const GLYPHS: Record<ArchetypeKey, string> = {
  fresh:
    `<path d="M100 175 V95" fill="none" ${stroke}/>` +
    `<path d="M100 105 C55 110 30 80 35 45 C75 40 102 65 100 105 Z" fill="${GREEN}" ${stroke}/>` +
    `<path d="M100 90 C105 50 135 30 170 35 C172 72 142 95 100 90 Z" fill="${PAPER}" ${stroke}/>` +
    `<path d="M55 178 H145" fill="none" ${stroke}/>`,
  ghost:
    `<path d="M40 180 V85 C40 45 68 20 100 20 C132 20 160 45 160 85 V180 L140 162 L120 180 L100 162 L80 180 L60 162 Z" fill="#ffffff" ${stroke}/>` +
    `<circle cx="78" cy="82" r="11" fill="${INK}"/><circle cx="122" cy="82" r="11" fill="${INK}"/>` +
    `<ellipse cx="100" cy="122" rx="12" ry="16" fill="${INK}"/>`,
  minimalist:
    `<rect x="45" y="45" width="110" height="110" fill="#ffffff" ${stroke}/>` +
    `<path d="M72 102 L92 122 L130 78" fill="none" stroke="${GREEN}" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>`,
  power: `<polygon points="112,12 45,112 92,112 78,188 158,78 106,78 130,12" fill="${GREEN}" ${stroke}/>`,
  curator:
    `<rect x="24" y="34" width="152" height="132" fill="#ffffff" ${stroke}/>` +
    `<rect x="46" y="56" width="108" height="88" fill="${PAPER}" ${stroke}/>` +
    `<polygon points="100,70 109,91 132,93 114,108 120,130 100,118 80,130 86,108 68,93 91,91" fill="${GREEN}"/>`,
  hoarder:
    `<rect x="18" y="128" width="78" height="56" fill="#ffffff" ${stroke}/>` +
    `<rect x="102" y="128" width="80" height="56" fill="${PAPER}" ${stroke}/>` +
    `<rect x="40" y="70" width="70" height="58" fill="${PAPER}" ${stroke}/>` +
    `<rect x="112" y="80" width="56" height="48" fill="#ffffff" ${stroke}/>` +
    `<rect x="58" y="22" width="62" height="48" fill="#ffffff" transform="rotate(-9 89 46)" ${stroke}/>`,
  collector: [40, 100, 160]
    .flatMap((y, row) =>
      [40, 100, 160].map(
        (x, col) =>
          `<circle cx="${x}" cy="${y}" r="23" fill="${(row + col) % 2 ? '#ffffff' : GREEN}" ${stroke}/>`,
      ),
    )
    .join(''),
};

/** About your setup, never about a skill's quality (spec 4.11). */
const TAGLINES: Record<ArchetypeKey, string> = {
  fresh: 'Just unpacked. Too early to tell.',
  ghost: 'All installed. None summoned.',
  minimalist: 'A small shelf, well used.',
  power: 'A big toolbox and busy hands.',
  curator: 'Mostly keepers on this shelf.',
  hoarder: 'So many skills, so little time.',
  collector: 'A bit of everything.',
};

export function shareImage(host: string, key: ArchetypeKey, band: Band): OgNode {
  const range = key === 'ghost' ? '0%' : bandRangeLabel(band);
  return paper(
    host,
    `share-${key}-${band}`,
    box(
      { alignItems: 'center', gap: 56 },
      image(svg(200, 200, GLYPHS[key]), 280, 280),
      column(
        {},
        text(ARCHETYPES[key].toUpperCase(), { fontSize: 52, fontWeight: 700 }),
        text(range ? 'KEEP RATE' : 'SKILL SHELF', { fontSize: 30, color: MUTED, marginTop: 14 }),
        text(range ?? 'brand new', { fontSize: 112, fontWeight: 700, color: GREEN, lineHeight: 1.1 }),
        text(TAGLINES[key], { fontSize: 28, marginTop: 14 }),
      ),
    ),
  );
}

const receiptRow = (name: string, uses: number): OgNode =>
  box(
    { justifyContent: 'space-between', alignItems: 'center', fontSize: 27, height: 50 },
    text(name, { width: 260 }),
    text(`×${uses}`, { width: 70, justifyContent: 'flex-end' }),
    uses > 0
      ? text('KEPT', { width: 100, justifyContent: 'center', color: GREEN, fontWeight: 700 })
      : text('VOID', {
          width: 100,
          justifyContent: 'center',
          color: RED,
          fontWeight: 700,
          border: `3px solid ${RED}`,
          transform: 'rotate(-7deg)',
        }),
  );

export function landingImage(host: string): OgNode {
  return paper(
    host,
    'landing',
    box(
      { justifyContent: 'space-between', alignItems: 'center' },
      column(
        {},
        text('Stars lie.', { fontSize: 66, fontWeight: 700 }),
        text('Keep rate', { fontSize: 66, fontWeight: 700, color: GREEN }),
        text("doesn't.", { fontSize: 66, fontWeight: 700 }),
        text('Which skills do you use?', { fontSize: 27, color: MUTED, marginTop: 18 }),
      ),
      column(
        { width: 450, padding: '18px 26px', backgroundColor: '#ffffff', border: `3px solid ${INK}` },
        receiptRow('release-notes', 41),
        receiptRow('commit-poet', 12),
        receiptRow('pdf-wizard', 0),
        receiptRow('yaml-whisperer', 0),
        rule(),
        box(
          { justifyContent: 'space-between', fontSize: 30, fontWeight: 700, marginTop: 14 },
          text('KEEP RATE'),
          text('50%'),
        ),
      ),
    ),
  );
}

export interface LeaderboardImageData {
  top: Array<{ name: string; keep: number; n: number }>;
  unlocking: number;
}

export function leaderboardData(board: LeaderboardData): LeaderboardImageData {
  return {
    // Ranked skills only: the image numbers them.
    top: board.mostKept
      .filter((s) => s.keepRank !== undefined)
      .slice(0, 5)
      .map((s) => ({ name: s.name, keep: s.keep ?? 0, n: s.n ?? 0 })),
    unlocking: board.unlocking.length,
  };
}

export function leaderboardImage(host: string, data: LeaderboardImageData): OgNode {
  const rows = data.top.map((skill, i) =>
    box(
      { justifyContent: 'space-between', fontSize: 33, height: 56, alignItems: 'center' },
      text(`${i + 1}. ${clip(skill.name, 30)}`),
      box(
        {},
        text(`n=${skill.n}`, { color: MUTED, width: 150, justifyContent: 'flex-end' }),
        text(`${Math.round(skill.keep * 100)}%`, {
          fontWeight: 700,
          color: GREEN,
          width: 130,
          justifyContent: 'flex-end',
        }),
      ),
    ),
  );
  const empty = [
    text('Collecting data.', { fontSize: 56, fontWeight: 700 }),
    text(`A skill is ranked from ${RANK_MIN_N} installs on ${RANK_MIN_NETS} networks.`, {
      fontSize: 30,
      marginTop: 20,
    }),
    text(`${data.unlocking} skills are unlocking.`, { fontSize: 30, marginTop: 8, color: GREEN }),
  ];
  return paper(
    host,
    'leaderboard',
    text('MOST KEPT SKILLS', { fontSize: 46, fontWeight: 700, marginBottom: 16 }),
    ...(rows.length > 0 ? rows : empty),
  );
}

export interface SkillImageData {
  slug: string;
  name: string;
  repo: string;
  stars: number;
  status: SkillPageData['status'];
  n?: number | undefined;
  keep?: number | undefined;
  wilsonLower?: number | undefined;
  wilsonUpper?: number | undefined;
}

export function skillData(skill: SkillPageData): SkillImageData {
  const { slug, name, repo, stars, status, n, keep, wilsonLower, wilsonUpper } = skill;
  return { slug, name, repo, stars, status, n, keep, wilsonLower, wilsonUpper };
}

const percent = (x: number | undefined): number => Math.round((x ?? 0) * 100);

function headline(skill: SkillImageData): { big: string; label: string; detail: string; color: string } {
  switch (skill.status) {
    case 'published':
      return {
        big: `${percent(skill.keep)}%`,
        label: 'keep rate',
        detail: `95% interval ${percent(skill.wilsonLower)}–${percent(skill.wilsonUpper)}% · ${skill.n} eligible installs`,
        color: GREEN,
      };
    case 'unlocking':
      return {
        big: `${skill.n ?? 0}/${PUBLISH_MIN_N}`,
        label: 'unlocking',
        detail: `A keep rate appears at ${PUBLISH_MIN_N} eligible installs.`,
        color: INK,
      };
    case 'under_review':
      return { big: 'Under review', label: '', detail: 'No number is shown for now.', color: MUTED };
    default:
      return { big: 'Collecting data', label: '', detail: 'Not enough installs yet.', color: MUTED };
  }
}

export function skillImage(host: string, skill: SkillImageData): OgNode {
  const { big, label, detail, color } = headline(skill);
  const name = clip(skill.name, 52);
  return paper(
    host,
    skill.slug,
    text(name, { fontSize: name.length > 30 ? 34 : 56, fontWeight: 700 }),
    text(`${clip(skill.repo, 50)} · ${skill.stars.toLocaleString('en-US')} stars`, {
      fontSize: 28,
      color: MUTED,
      marginTop: 6,
    }),
    box(
      { alignItems: 'flex-end', gap: 28, marginTop: 30 },
      text(big, { fontSize: big.length > 6 ? 78 : 160, fontWeight: 700, color, lineHeight: 1 }),
      text(label, { fontSize: 40, paddingBottom: 14 }),
    ),
    text(detail, { fontSize: 29, marginTop: 24 }),
  );
}
