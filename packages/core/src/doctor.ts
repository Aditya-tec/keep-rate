// Spec 6.1 `keeprate doctor`: what was found and what could not be read. Paths are shown relative to
// the home or current project; `redacted` keeps structure only (key names, types, counts): no paths,
// no skill names, so it is safe to paste into a public issue.
import { sanitizeName } from '@keeprate/protocol';
import type { DiagnosticCode } from './diagnostics';
import { type PublicSources, publicSources } from './report';
import type { Analysis, FileProbe, InstalledAtMethod, Location, SkillScope } from './types';
import { byString } from './util';

export interface DoctorFiles {
  found: number;
  parsed: number;
  entries: number;
  entryKeys: string[];
  unknownKeys: number;
  formatVersions: number[];
}

export interface DoctorLocation {
  kind:
    | 'config-dir'
    | 'claude-json'
    | 'settings'
    | 'installed-plugins'
    | 'known-marketplaces'
    | 'plugin-cache'
    | 'skills-lock'
    | 'managed-settings';
  path: string;
  found: boolean;
}

export interface DoctorReport {
  schema: 1;
  redacted: boolean;
  windowDays: number;
  allProjects: boolean;
  noData: boolean;
  sources: PublicSources;
  files: {
    claudeJson: DoctorFiles;
    settings: DoctorFiles;
    installedPlugins: DoctorFiles;
    knownMarketplaces: DoctorFiles;
    lock: DoctorFiles;
    managedDirsFound: number;
    syncedPluginDirs: number;
  };
  /** "disabled plugins: N": installed but switched off in settings. Never names, in either mode. */
  disabledPlugins: number;
  /** Not present when redacted. */
  locations?: DoctorLocation[];
  transcripts: {
    projectDirs: number;
    files: number;
    skippedOld: number;
    failed: number;
    lines: number;
    parsedLines: number;
    prefilterSkippedLines: number;
    tooLongLines: number;
    bytesRead: number;
    claudeCodeVersions: string[];
    coverageDays: number | null;
    observedDays: number;
    activeDays: number;
  };
  skills: {
    discovered: number;
    installed: number;
    eligible: number;
    used: number;
    tooNew: number;
    disabled: number;
    shadowed: number;
    byScope: Record<SkillScope, number>;
    byInstalledAtMethod: Record<InstalledAtMethod, number>;
  };
  /** `paths` is not present when redacted. */
  warnings: { code: DiagnosticCode; count: number; paths?: string[] }[];
}

function summarise(probes: readonly FileProbe[]): DoctorFiles {
  return {
    found: probes.filter((p) => p.found).length,
    parsed: probes.filter((p) => p.ok).length,
    entries: probes.reduce((sum, p) => sum + p.entries, 0),
    entryKeys: [...new Set(probes.flatMap((p) => p.entryKeys))].sort(byString),
    unknownKeys: probes.reduce((sum, p) => Math.max(sum, p.unknownKeys), 0),
    formatVersions: [...new Set(probes.flatMap((p) => (p.formatVersion === null ? [] : [p.formatVersion])))],
  };
}

/** The part of `path` below `root` ("" for the root itself), or undefined. */
function below(path: string, root: string): string | undefined {
  // Windows paths are case-insensitive.
  const fold = (s: string) => (/^[A-Za-z]:/.test(root) ? s.toLowerCase() : s);
  // A loop: the regular expression /\/+$/ is quadratic on long runs of slashes.
  let end = root.length;
  while (root[end - 1] === '/') end--;
  const clean = root.slice(0, end);
  if (clean === '') return undefined;
  if (fold(path) === fold(clean)) return '';
  return fold(path).startsWith(`${fold(clean)}/`) ? path.slice(clean.length + 1) : undefined;
}

const slashes = (path: string) => path.replace(/\\/g, '/');
const clean = (path: string) =>
  path
    .split('/')
    .map((segment) => sanitizeName(segment))
    .join('/');

/**
 * Turns an absolute path into `./…` (current project), `<project>/…` (another one) or `~/…`. The
 * encoded folder name under `projects/` is masked too: it spells out a project path.
 */
function shortener(analysis: Analysis): (path: string) => string {
  const home = slashes(analysis.roots.home);
  const cwd = slashes(analysis.roots.cwd);
  const projects = [
    ...analysis.cwdsFromTranscripts,
    ...analysis.skills.flatMap((s) => s.internal.project ?? []),
  ]
    .map(slashes)
    .filter((p) => below(home, p) === undefined && below(p, cwd) !== '');
  const configDirs = analysis.roots.configDirs.map(slashes);

  return (raw) => {
    const path = slashes(raw);
    for (const dir of configDirs) {
      const rest = below(path, `${dir}/projects`);
      if (rest === undefined || rest === '') continue;
      const tail = rest.split('/').slice(1);
      return `${shorten(`${dir}/projects`)}/${['<project>', ...tail.map(sanitizeName)].join('/')}`;
    }
    return shorten(path);
  };

  function shorten(path: string): string {
    // Run from the home folder or above it, "./…" would spell out the user name: use "~/…" then.
    const inCwd = below(home, cwd) !== undefined ? undefined : below(path, cwd);
    if (inCwd !== undefined) return inCwd === '' ? '.' : `./${clean(inCwd)}`;
    for (const project of projects) {
      const rest = below(path, project);
      if (rest !== undefined) return rest === '' ? '<project>' : `<project>/${clean(rest)}`;
    }
    const inHome = below(path, home);
    if (inHome !== undefined) return inHome === '' ? '~' : `~/${clean(inHome)}`;
    return clean(path);
  }
}

function locations(analysis: Analysis, short: (path: string) => string): DoctorLocation[] {
  const detail = analysis.sourceDetail;
  const list = (kind: DoctorLocation['kind'], items: readonly Location[]) =>
    items.map(({ path, found }) => ({ kind, path: short(path), found }));
  return [
    ...list('config-dir', detail.configDirs),
    ...list('claude-json', detail.claudeJson),
    ...list('settings', detail.settings),
    ...list('installed-plugins', detail.installedPlugins),
    ...list('known-marketplaces', detail.knownMarketplaces),
    ...list('plugin-cache', detail.pluginCache),
    ...list('skills-lock', detail.lock),
    ...list('managed-settings', detail.managedDirs),
  ];
}

export function doctorReport(analysis: Analysis, options: { redacted: boolean }): DoctorReport {
  const { redacted } = options;
  const { sourceDetail: detail, stats, skills, totals } = analysis;
  const short = shortener(analysis);

  const byScope: Record<SkillScope, number> = { managed: 0, personal: 0, synced: 0, project: 0, plugin: 0 };
  const byInstalledAtMethod: Record<InstalledAtMethod, number> = {
    plugin: 0,
    lock: 0,
    birthtime: 0,
    mtime: 0,
    unknown: 0,
  };
  for (const skill of skills) {
    byScope[skill.scope]++;
    byInstalledAtMethod[skill.installedAtMethod]++;
  }

  const report: DoctorReport = {
    schema: 1,
    redacted,
    windowDays: analysis.windowDays,
    allProjects: analysis.allProjects,
    noData: analysis.noData,
    sources: publicSources(analysis.sources),
    files: {
      claudeJson: summarise(detail.claudeJson),
      settings: summarise(detail.settings),
      installedPlugins: summarise(detail.installedPlugins),
      knownMarketplaces: summarise(detail.knownMarketplaces),
      lock: summarise(detail.lock),
      managedDirsFound: detail.managedDirs.filter((d) => d.found).length,
      syncedPluginDirs: detail.syncedPluginDirs,
    },
    disabledPlugins: detail.disabledPlugins,
    transcripts: {
      projectDirs: stats.projectDirs,
      files: stats.transcriptFiles,
      skippedOld: stats.transcriptFilesSkippedOld,
      failed: stats.transcriptFilesFailed,
      lines: stats.lines,
      parsedLines: stats.parsedLines,
      prefilterSkippedLines: stats.prefilterSkippedLines,
      tooLongLines: stats.tooLongLines,
      bytesRead: stats.bytesRead,
      claudeCodeVersions: [...detail.claudeCodeVersions],
      coverageDays: analysis.transcriptDays,
      observedDays: analysis.observedDays,
      activeDays: analysis.activeDays,
    },
    skills: {
      discovered: skills.length,
      installed: totals.installed,
      eligible: totals.eligible,
      used: totals.used,
      tooNew: totals.tooNew,
      disabled: totals.disabled,
      shadowed: skills.filter((s) => s.shadowed).length,
      byScope,
      byInstalledAtMethod,
    },
    warnings: analysis.diagnostics.map(({ code, count, paths }) =>
      redacted || paths.length === 0 ? { code, count } : { code, count, paths: paths.map(short) },
    ),
  };
  if (!redacted) report.locations = locations(analysis, short);
  return report;
}
