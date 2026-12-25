// pnpm weekly-report [--fixture]: spec 8.6. Writes reports/<ISO-week>.md and reports/<ISO-week>/*.png.
//
// Its only input is the signed data that is live on the site. So the report says what the site shows, with
// moderation already applied, and the job that runs it needs no database or Cloudflare token. Nothing is
// estimated or rounded up: every number is a field of that data, or a percentage, a median bin or an
// absolute value of one.
import { join } from 'node:path';
import type { HistogramBin, SiteDistribution, SiteStats, SkillPublicStats } from '@keeprate/protocol';
import { isoWeek, RANK_MIN_N, RANK_MIN_NETS } from '../aggregate/compute';
import { fixtureAggregate } from '../aggregate/fixture';
import { loadPublicKeys } from '../keys/public';
import { writeText } from '../lib/files';
import { limiter } from '../lib/limit';
import { type LiveOptions, openLiveData } from '../lib/live';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { krEnv, loadOrigins } from '../lib/origins';
import { REPO_ROOT } from '../lib/paths';
import { loadFonts, renderPng, svgToPng } from '../og/render';
import { buildSiteFiles } from '../sitedata/build';
import { FIXTURE_NOW, fixtureCatalog } from '../sitedata/fixture-catalog';
import { DEFAULT_CONFIG } from '../sitedata/run';
import { rankedSkills } from '../sitedata/scatter';
import { scatterSvg, topKeptImage } from './charts';

export const TOP_KEPT = 10;
export const TOP_GAPS = 5;
/** Fewer ranked skills than this make no scatter chart. */
const MIN_SCATTER = 3;
const SHARD = /^skills\/[0-9a-f]{2}\.json$/;

export interface ReportData {
  /** ISO week of the run, e.g. "2026-W52". */
  week: string;
  /** Site origin. */
  site: string;
  stats: SiteStats;
  distribution: SiteDistribution;
  /** Every skill of the published shards. */
  skills: SkillPublicStats[];
  /** `--fixture` data: fictional skills and numbers, said so on everything that is written. */
  synthetic?: boolean;
}

const SYNTHETIC_NOTE = 'SYNTHETIC test data: the skills and numbers are fictional. Do not post any of it.';

/** `names` are paths below data/v1/; `read` returns one of them. */
export async function readReportData(
  names: readonly string[],
  read: (name: string) => Promise<Uint8Array>,
  week: string,
  site: string,
): Promise<ReportData> {
  const json = async <T>(name: string): Promise<T> =>
    JSON.parse(Buffer.from(await read(name)).toString('utf8')) as T;
  const limit = limiter(8);
  const shards = await Promise.all(
    names
      .filter((name) => SHARD.test(name))
      .sort()
      .map((name) => limit(() => json<Record<string, SkillPublicStats>>(name))),
  );
  return {
    week,
    site,
    stats: await json<SiteStats>('stats.json'),
    distribution: await json<SiteDistribution>('distribution.json'),
    skills: shards.flatMap((shard) => Object.values(shard)),
  };
}

export async function liveReportData(options: LiveOptions, week: string): Promise<ReportData> {
  const live = await openLiveData(options);
  return readReportData(Object.keys(live.manifest.files), (name) => live.file(name), week, options.site);
}

/** The same data as `sitedata --fixture` publishes, built in memory: synthetic skills and numbers. */
export async function fixtureReportData(site: string): Promise<ReportData> {
  const { catalog, details } = fixtureCatalog();
  const files = buildSiteFiles({
    catalog,
    details,
    bloom: new Uint8Array(),
    aggregate: await fixtureAggregate(catalog),
    config: DEFAULT_CONFIG,
    site: { env: 'production', site, api: site },
  });
  const prefix = 'public/data/v1/';
  const names = [...files.keys()]
    .filter((path) => path.startsWith(prefix))
    .map((p) => p.slice(prefix.length));
  const data = await readReportData(
    names,
    async (name) => Buffer.from(files.get(`${prefix}${name}`) as string),
    isoWeek(FIXTURE_NOW),
    site,
  );
  return { ...data, synthetic: true };
}

const int = (value: number): string => value.toLocaleString('en-US');
const percent = (ratio: number | undefined): string => `${Math.round((ratio ?? 0) * 100)}%`;
const interval = (s: SkillPublicStats): string => `${percent(s.wilsonLower)}–${percent(s.wilsonUpper)}`;

/** Skill names and repositories come from third parties: no markup, table cells or links out of them. */
export function markdownText(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\`*_[\]|~#!]/g, '\\$&')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/:\/\//g, '&#58;//')
    .replace(/www\./gi, 'www&#46;');
}

/** Skills kept far above their stars, and starred far above their keep rate. */
export function biggestGaps(ranked: readonly SkillPublicStats[]) {
  const side = (sign: 1 | -1) =>
    ranked
      .filter((s) => (s.gap ?? 0) * sign > 0)
      .sort((a, b) => ((b.gap ?? 0) - (a.gap ?? 0)) * sign || (a.keepRank ?? 0) - (b.keepRank ?? 0))
      .slice(0, TOP_GAPS);
  return { keptMore: side(1), starredMore: side(-1) };
}

/** The bin that holds the middle install. */
export function medianBin(bins: readonly HistogramBin[]): HistogramBin | undefined {
  const total = bins.reduce((sum, bin) => sum + bin.count, 0);
  if (total <= 0) return undefined;
  let seen = 0;
  return bins.find((bin) => {
    seen += bin.count;
    return seen * 2 >= total;
  });
}

/** A name goes into a post only when it cannot turn into a mention, a link or markup there. */
const POSTABLE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;

/** The text Aditya may post by hand (spec 8.6). Nothing is posted automatically. */
export function draftPost(data: ReportData): string {
  const ranked = rankedSkills(data.skills);
  const named = ranked.filter((s) => POSTABLE.test(s.name));
  const { keptMore, starredMore } = biggestGaps(named);
  const top = named[0];
  const numbers = (s: SkillPublicStats) =>
    `${percent(s.keep)} keep rate, 95% interval ${interval(s)}, n=${int(s.n ?? 0)}`;
  const lines = [`Stars vs kept, KeepRate week ${data.week}.`, ''];
  if (data.synthetic) lines.unshift(SYNTHETIC_NOTE);
  if (top) {
    lines.push(`Most kept: ${top.name} (${numbers(top)}).`);
    const up = keptMore[0];
    const down = starredMore[0];
    if (up) {
      lines.push(
        `Kept more than starred: ${up.name}, #${up.keepRank} by keep rate and #${up.starsRank} by stars ` +
          `(${numbers(up)}).`,
      );
    }
    if (down) {
      lines.push(
        `Starred more than kept: ${down.name}, #${down.starsRank} by stars and #${down.keepRank} by keep rate ` +
          `(${numbers(down)}).`,
      );
    }
    lines.push('', `${int(data.stats.contributors)} contributors so far.`);
  } else {
    lines.push(
      `No skill has a rank yet. ${int(data.stats.skillsUnlocking)} skills are unlocking and ` +
        `${int(data.stats.contributors)} contributors have shared so far.`,
    );
  }
  lines.push(
    'Keep rate measures habit, not quality.',
    "What's your keep rate? npx keeprate-cli (runs locally, nothing uploaded)",
  );
  return lines.join('\n');
}

function table(header: readonly string[], rows: readonly (readonly string[])[], align: string): string[] {
  const row = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [row(header), align, ...rows.map(row)];
}

function topKeptSection(ranked: readonly SkillPublicStats[]): string[] {
  if (ranked.length === 0) {
    return [
      `No skill has a rank yet: a rank needs ${RANK_MIN_N} contributors on ${RANK_MIN_NETS} or more networks.`,
    ];
  }
  return table(
    ['Rank', 'Skill', 'Repository', 'Keep rate', '95% interval', 'n', 'Stars'],
    ranked
      .slice(0, TOP_KEPT)
      .map((s) => [
        String(s.keepRank),
        markdownText(s.name),
        markdownText(s.repo),
        percent(s.keep),
        interval(s),
        int(s.n ?? 0),
        int(s.stars),
      ]),
    '|---:|---|---|---:|---:|---:|---:|',
  );
}

function gapSection(title: string, skills: readonly SkillPublicStats[]): string[] {
  if (skills.length === 0) return [`### ${title}`, '', 'None this week.'];
  return [
    `### ${title}`,
    '',
    ...table(
      ['Skill', 'Repository', 'Keep rank', 'Stars rank', 'Keep rate', '95% interval', 'n'],
      skills.map((s) => [
        markdownText(s.name),
        markdownText(s.repo),
        String(s.keepRank),
        String(s.starsRank),
        percent(s.keep),
        interval(s),
        int(s.n ?? 0),
      ]),
      '|---|---|---:|---:|---:|---:|---:|',
    ),
  ];
}

const range = ({ lo, hi }: HistogramBin, unit = ''): string =>
  hi === null ? `${lo}${unit} or more` : `${lo}–${hi}${unit}`;

function globalSection({ stats, distribution }: ReportData): string[] {
  const lines = [
    `- Contributors so far: ${int(stats.contributors)}`,
    `- Contributions counted in this data: ${int(stats.activeContributors)}`,
    `- Public skills tracked: ${int(stats.skillsTracked)}`,
    `- Skills with a published keep rate: ${int(stats.skillsPublished)}`,
    `- Skills unlocking: ${int(stats.skillsUnlocking)}`,
  ];
  if (!distribution.ready) return [...lines, '- Setup sizes: not published yet (too few setups).'];
  const installed = medianBin(distribution.installed);
  const keep = medianBin(distribution.keepRatio);
  lines.push(`- Setups in the distribution: ${int(distribution.total)}`);
  if (installed) lines.push(`- The middle setup has ${range(installed)} skills installed.`);
  if (keep) lines.push(`- The middle setup uses ${range(keep, '%')} of its eligible skills.`);
  return lines;
}

/** `charts` are file names inside reports/<week>/. */
export function reportMarkdown(data: ReportData, charts: readonly { name: string; alt: string }[]): string {
  const ranked = rankedSkills(data.skills);
  const { keptMore, starredMore } = biggestGaps(ranked);
  const asOf = data.stats.generatedAt.slice(0, 16).replace('T', ' ');
  return [
    `# KeepRate weekly report, ${data.week}`,
    '',
    ...(data.synthetic ? [`**${SYNTHETIC_NOTE}**`, ''] : []),
    `Data as of ${asOf} UTC, from the signed data on ${data.site}. Published skills only. License: CC BY 4.0.`,
    '',
    'Keep rate is the share of eligible installs that used a skill at least once in the last 30 days. It ' +
      'measures habit, not quality. Skills are ranked by the lower bound of a 95% confidence interval.',
    '',
    '## Top kept',
    '',
    ...topKeptSection(ranked),
    '',
    '## Stars vs kept',
    '',
    ...gapSection('Kept more than starred', keptMore),
    '',
    ...gapSection('Starred more than kept', starredMore),
    '',
    '## Global numbers',
    '',
    ...globalSection(data),
    '',
    ...(charts.length > 0
      ? ['## Charts', '', ...charts.map((c) => `![${c.alt}](${data.week}/${c.name})`), '']
      : []),
    '## Draft post',
    '',
    '```text',
    draftPost(data),
    '```',
    '',
    `Link for a reply: ${data.site}/leaderboard/gap/`,
    '',
  ].join('\n');
}

export async function writeReport(data: ReportData, outDir: string): Promise<string[]> {
  const ranked = rankedSkills(data.skills);
  const images: { name: string; alt: string; png: Buffer }[] = [];
  const title = data.synthetic ? `${data.week} · SYNTHETIC` : data.week;
  if (ranked.length > 0) {
    const host = new URL(data.site).host;
    images.push({
      name: 'top-kept.png',
      alt: 'Most kept skills, with keep rate, interval and sample size',
      png: await renderPng(topKeptImage(host, title, ranked), loadFonts()),
    });
  }
  if (ranked.length >= MIN_SCATTER) {
    images.push({
      name: 'stars-vs-kept.png',
      alt: 'GitHub stars against the lower bound of the keep rate, ranked skills only',
      png: await svgToPng(scatterSvg(title, ranked)),
    });
  }
  for (const { name, png } of images) writeText(join(outDir, data.week, name), png);
  writeText(join(outDir, `${data.week}.md`), reportMarkdown(data, images));
  return images.map((i) => i.name);
}

export interface ReportDeps {
  outDir?: string;
  now?: Date;
  originsFile?: string;
  publicKeysFile?: string;
  fetchImpl?: typeof fetch;
  sleep?: LiveOptions['sleep'];
}

export async function main(
  argv: readonly string[] = scriptArgs(),
  env: Record<string, string | undefined> = process.env,
  deps: ReportDeps = {},
): Promise<number> {
  const fixture = argv.includes('--fixture');
  const target = krEnv(env.KR_ENV);
  const { site } = loadOrigins(target, deps.originsFile);
  const now = deps.now ?? new Date();
  const data = fixture
    ? await fixtureReportData(site)
    : await liveReportData(
        {
          site,
          env: target,
          publicKeys: loadPublicKeys(deps.publicKeysFile),
          fetchImpl: deps.fetchImpl,
          sleep: deps.sleep,
          now,
        },
        isoWeek(now),
      );
  const charts = await writeReport(data, deps.outDir ?? join(REPO_ROOT, 'reports'));
  // Numbers only: CI logs are public.
  console.log(
    `weekly-report${fixture ? ' (fixture)' : ''}: ${data.week}, ${rankedSkills(data.skills).length} ranked ` +
      `skills, ${charts.length} charts`,
  );
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
