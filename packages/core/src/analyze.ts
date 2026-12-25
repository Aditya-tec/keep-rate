// Spec 5: discover skills, read usage, apply the merge rule and compute the metrics.
import {
  archetypeFor,
  bucketActive,
  bucketObserved,
  fingerprintSync,
  fp8,
  MIN_SKILL_AGE_DAYS,
  type SkillOverride,
  SOURCE_FLAGS,
  sanitizeName,
  tokensEstimate,
  WINDOW_DAYS,
} from '@keeprate/protocol';
import { Diagnostics } from './diagnostics';
import {
  type Candidate,
  type LoadedSkill,
  loadSkill,
  pluginFolders,
  skillFolders,
  syncedFolders,
} from './discover';
import {
  type LockData,
  readInstalledPlugins,
  readLocks,
  readMarketplaces,
  readSettings,
  readSkillUsage,
  type Usage,
} from './metadata';
import { newScan, scanTranscripts, type TranscriptScan } from './transcripts';
import {
  type Analysis,
  type AnalyzeOptions,
  hide,
  type InstalledAtMethod,
  type Limits,
  type Location,
  type ScanStats,
  type Skill,
  type SkillScope,
  type SourceDetail,
} from './types';
import { byString, type Context, canonical, DAY_MS, isLocalAbsolute, mapLimit, statKind } from './util';

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxSkills: 2000,
  maxSkillFileBytes: 256 * 1024,
  maxJsonBytes: 64 * 1024 * 1024,
  maxLineBytes: 16 * 1024 * 1024,
  transcriptConcurrency: 4,
  maxProjects: 500,
});

/** Enterprise beats personal beats project (spec 5.2); synced ranks right after personal. */
export const SCOPE_PRECEDENCE: Readonly<Record<SkillScope, number>> = Object.freeze({
  managed: 0,
  personal: 1,
  synced: 2,
  project: 3,
  plugin: 4,
});

const SKILL_BATCH = 32;

function newStats(): ScanStats {
  return {
    skillFiles: 0,
    projectDirs: 0,
    transcriptFiles: 0,
    transcriptFilesSkippedOld: 0,
    transcriptFilesFailed: 0,
    lines: 0,
    parsedLines: 0,
    prefilterSkippedLines: 0,
    tooLongLines: 0,
    bytesRead: 0,
  };
}

async function locate(ctx: Context, path: string): Promise<Location> {
  return { path, found: (await statKind(ctx, path)) === 'dir' };
}

/** Collects loaded skills, dropping the same file seen twice and stopping at the cap. */
class SkillList {
  readonly skills: LoadedSkill[] = [];
  private readonly seen = new Set<string>();
  private capped = false;

  constructor(private readonly ctx: Context) {}

  async add(candidates: readonly Candidate[]): Promise<void> {
    for (let from = 0; from < candidates.length && !this.capped; from += SKILL_BATCH) {
      const loaded = await mapLimit(candidates.slice(from, from + SKILL_BATCH), 16, (candidate) =>
        loadSkill(this.ctx, candidate),
      );
      for (const skill of loaded) {
        if (!skill) continue;
        const key = `${skill.plugin?.name ?? ''}:${skill.meta.name}\n${skill.realPath}`;
        if (this.seen.has(key)) continue;
        if (this.skills.length >= this.ctx.limits.maxSkills) {
          this.capped = true;
          this.ctx.diags.add('skill-cap-reached');
          break;
        }
        this.seen.add(key);
        this.skills.push(skill);
      }
    }
  }
}

function sanitizedName(name: string, folder: string): string {
  return sanitizeName(name) || sanitizeName(folder) || '?';
}

function installTime(
  skill: LoadedSkill,
  lockTime: number | null,
): { installedAt: number | null; installedAtMethod: InstalledAtMethod } {
  if (skill.pluginInstalledAt !== null) {
    return { installedAt: skill.pluginInstalledAt, installedAtMethod: 'plugin' };
  }
  if (lockTime !== null) return { installedAt: lockTime, installedAtMethod: 'lock' };
  const { birthtimeMs, mtimeMs } = skill;
  // The creation time counts only when it is strictly earlier than the modification time. Later means the
  // file was copied or unpacked. Equal is the same moment, reported as 'mtime' so that every OS agrees:
  // on macOS (APFS), setting an older mtime moves the creation time back to it.
  if (birthtimeMs !== undefined && birthtimeMs > 0 && birthtimeMs < mtimeMs) {
    return { installedAt: birthtimeMs, installedAtMethod: 'birthtime' };
  }
  if (mtimeMs > 0) return { installedAt: mtimeMs, installedAtMethod: 'mtime' };
  return { installedAt: null, installedAtMethod: 'unknown' };
}

function buildSkill(
  loaded: LoadedSkill,
  overrides: ReadonlyMap<string, SkillOverride>,
  locks: LockData,
  now: number,
): Skill {
  const { meta, plugin, folder, scope } = loaded;
  const invokeName = plugin ? `${plugin.name}:${meta.name}` : meta.name;
  const override = plugin ? 'on' : (overrides.get(invokeName) ?? 'on');
  // The global lock only describes skills installed into the personal folder.
  const lockKey = scope === 'personal' ? [folder, meta.name].find((k) => locks.entries.has(k)) : undefined;
  const lockEntry = lockKey === undefined ? undefined : locks.entries.get(lockKey);
  const { installedAt, installedAtMethod } = installTime(loaded, lockEntry?.installedAt ?? null);
  const fingerprint = fingerprintSync(meta.name, meta.description);
  const name = sanitizedName(meta.name, folder);

  const skill = {
    ref: '',
    scope,
    name: meta.name,
    sanitizedName: name,
    invokeName,
    sanitizedInvokeName: plugin ? `${sanitizedName(plugin.name, 'plugin')}:${name}` : name,
    override,
    disableModelInvocation: meta.disableModelInvocation,
    installedAt,
    installedAtMethod,
    eligible: installedAt !== null && installedAt <= now - MIN_SKILL_AGE_DAYS * DAY_MS,
    disabled: override === 'off',
    shadowed: false,
    used: false,
    status: 'unused' as Skill['status'],
    usesWindow: null as number | null,
    lifetimeCount: null as number | null,
    lastUsedAt: null as number | null,
    tokensEstimate: tokensEstimate({
      name: meta.name,
      description: meta.description,
      whenToUse: meta.whenToUse,
      disableModelInvocation: meta.disableModelInvocation,
      override,
    }),
    fingerprint,
    fp8: fp8(fingerprint),
    plugin,
    lock: lockKey !== undefined && lockEntry?.repo ? { name: lockKey, repo: lockEntry.repo } : null,
  };
  return hide(skill, 'internal', {
    description: meta.description,
    whenToUse: meta.whenToUse,
    folder,
    path: loaded.path,
    realPath: loaded.realPath,
    project: loaded.project,
  });
}

/**
 * Spec 5.3 merge rule. `skills` must be in precedence order: usage goes to the first skill with a name,
 * which is the one Claude Code would load.
 */
function attribute(
  skills: Skill[],
  usage: ReadonlyMap<string, Usage> | null,
  scan: TranscriptScan,
  hasTranscripts: boolean,
  windowStart: number,
  now: number,
  diags: Diagnostics,
): void {
  const owners = new Set<string>();
  for (const skill of skills) {
    skill.shadowed = owners.has(skill.invokeName);
    owners.add(skill.invokeName);
    if (skill.shadowed) diags.add('duplicate-invoke-name', skill.internal.path);

    const entry = skill.shadowed ? undefined : usage?.get(skill.invokeName);
    const events = skill.shadowed ? undefined : scan.uses.get(skill.invokeName);
    const recent = entry !== undefined && entry.lastUsedAt >= windowStart && entry.lastUsedAt <= now;
    skill.used = (events?.count ?? 0) > 0 || recent;
    skill.usesWindow = hasTranscripts ? (events?.count ?? 0) : null;
    skill.lifetimeCount = entry?.usageCount ?? null;
    skill.lastUsedAt = Math.max(entry?.lastUsedAt ?? 0, events?.last ?? 0) || null;
    skill.status = skill.disabled ? 'disabled' : !skill.eligible ? 'too-new' : skill.used ? 'used' : 'unused';
  }
}

export async function analyze(options: AnalyzeOptions): Promise<Analysis> {
  const { fs, env, windowDays, allProjects } = options;
  const now = options.now.getTime();
  if (!Number.isFinite(now)) throw new TypeError('invalid now');
  if (windowDays !== 7 && windowDays !== 14 && windowDays !== 30) throw new TypeError('invalid windowDays');

  const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits };
  const diags = new Diagnostics();
  const ctx: Context = { fs, diags, limits };
  const stats = newStats();
  const configDirs = [...new Set(env.configDirs)];
  const windowStart = now - windowDays * DAY_MS;
  const { join } = fs;

  const settings = await readSettings(ctx, configDirs, env.cwd);
  const usage = await readSkillUsage(ctx, env.claudeJsonCandidates);
  const locks = await readLocks(ctx, env.agentsLockCandidates);

  const detail: SourceDetail = {
    configDirs: await mapLimit(configDirs, 4, (dir) => locate(ctx, dir)),
    claudeJson: usage.probes,
    settings: settings.probes,
    installedPlugins: [],
    knownMarketplaces: [],
    lock: locks.probes,
    managedDirs: await mapLimit(env.managedDirs, 4, (dir) => locate(ctx, dir)),
    pluginCache: [],
    syncedPluginDirs: 0,
    disabledPlugins: 0,
    claudeCodeVersions: [],
  };

  // Discovery order is precedence order, so the first copy of a linked file is the one that is kept.
  const list = new SkillList(ctx);
  for (const dir of env.managedDirs) {
    await list.add(await skillFolders(ctx, join(dir, '.claude', 'skills'), 'managed'));
  }
  for (const dir of configDirs) {
    const personal = await skillFolders(ctx, join(dir, 'skills'), 'personal');
    await list.add(personal.filter((c) => c.folder !== 'synced'));
  }
  for (const dir of configDirs) await list.add(await syncedFolders(ctx, dir));
  const projectSkills = async (project: string) =>
    list.add(await skillFolders(ctx, join(project, '.claude', 'skills'), 'project', { project }));
  await projectSkills(env.cwd);

  let registryPresent = false;
  const disabledPlugins = new Set<string>();
  const isDisabled = (pluginId: string) => {
    const off = settings.enabledPlugins.get(pluginId) === false;
    if (off) disabledPlugins.add(pluginId);
    return off;
  };
  for (const dir of configDirs) {
    const registry = await readInstalledPlugins(ctx, dir);
    const marketplaces = await readMarketplaces(ctx, dir);
    registryPresent ||= registry.present;
    detail.installedPlugins.push(registry.probe);
    detail.knownMarketplaces.push(marketplaces.probe);
    const cacheRoot = env.pluginCacheDir ?? join(dir, 'plugins', 'cache');
    detail.pluginCache.push(await locate(ctx, cacheRoot));
    if ((await statKind(ctx, join(dir, 'plugins', 'synced'))) === 'dir') detail.syncedPluginDirs++;
    await list.add(await pluginFolders(ctx, cacheRoot, registry, marketplaces.repos, isDisabled));
  }
  detail.disabledPlugins = disabledPlugins.size;

  const scan =
    configDirs.length > 0
      ? await scanTranscripts(ctx, configDirs, stats, {
          now,
          windowStart,
          skipBefore: now - (windowDays + 5) * DAY_MS,
          collectCwds: allProjects,
        })
      : newScan();
  detail.claudeCodeVersions = [...scan.versions].sort(byString);

  const cwds = [...scan.cwds].sort(byString);
  if (allProjects) {
    const done = new Set([await canonical(ctx, env.cwd)]);
    for (const cwd of cwds.filter(isLocalAbsolute).slice(0, limits.maxProjects)) {
      const real = await canonical(ctx, cwd);
      if (done.has(real)) continue;
      done.add(real);
      await projectSkills(cwd);
    }
  }

  stats.skillFiles = list.skills.length;
  // Precedence order; among project skills of the same name the current project comes first.
  const elsewhere = (skill: Skill) => Number(skill.internal.project !== env.cwd);
  const skills = list.skills
    .map((loaded) => buildSkill(loaded, settings.overrides, locks, now))
    .sort(
      (a, b) =>
        SCOPE_PRECEDENCE[a.scope] - SCOPE_PRECEDENCE[b.scope] ||
        byString(a.invokeName, b.invokeName) ||
        elsewhere(a) - elsewhere(b) ||
        byString(a.internal.path, b.internal.path),
    );
  for (const [index, skill] of skills.entries()) skill.ref = `s${index}`;
  const hasTranscripts = stats.transcriptFiles > 0;
  attribute(skills, usage.usage, scan, hasTranscripts, windowStart, now, diags);

  const enabled = skills.filter((s) => !s.disabled);
  const eligible = enabled.filter((s) => s.eligible);
  const used = eligible.filter((s) => s.used).length;
  const totals = {
    installed: enabled.length,
    eligible: eligible.length,
    used,
    unused: eligible.length - used,
    tooNew: enabled.length - eligible.length,
    disabled: skills.length - enabled.length,
  };
  // A shadowed duplicate is not listed to Claude, so it costs nothing.
  const tokensWasted = eligible
    .filter((s) => !s.used && !s.shadowed)
    .reduce((sum, s) => sum + s.tokensEstimate, 0);
  const archetype = archetypeFor(totals);

  // Spec 5.3: observed = max(transcript span, age of the oldest skillUsage entry), capped at 30 days.
  const lastUsed = [...(usage.usage?.values() ?? [])].map((u) => u.lastUsedAt).filter((ts) => ts > 0);
  const span = scan.days.size > 0 ? (scan.newest - scan.oldest) / DAY_MS : 0;
  const usageAge = lastUsed.reduce((oldest, ts) => Math.max(oldest, (now - ts) / DAY_MS), 0);
  const observedDays = Math.min(WINDOW_DAYS, Math.floor(Math.max(span, usageAge)));
  const activeDays =
    scan.days.size > 0
      ? scan.days.size
      : new Set(lastUsed.filter((ts) => ts >= windowStart && ts <= now).map((ts) => Math.floor(ts / DAY_MS)))
          .size;

  const sources =
    (usage.usage ? SOURCE_FLAGS.skillUsage : 0) |
    (hasTranscripts ? SOURCE_FLAGS.transcripts : 0) |
    (registryPresent ? SOURCE_FLAGS.plugins : 0) |
    (locks.present ? SOURCE_FLAGS.lock : 0);

  const analysis = {
    windowDays,
    now,
    allProjects,
    noData:
      skills.length === 0 &&
      !detail.configDirs.some((d) => d.found) &&
      !detail.claudeJson.some((f) => f.found),
    sources,
    skills,
    totals,
    keep: totals.eligible > 0 ? used / totals.eligible : null,
    tokensWasted,
    archetype: archetype.key,
    archetypeLabel: archetype.label,
    band: archetype.band,
    observedDays,
    observedBucket: bucketObserved(observedDays),
    activeDays,
    activeBucket: bucketActive(activeDays),
    transcriptDays: scan.days.size > 0 ? Math.floor(span) : null,
    pluginCount: new Set(
      skills.flatMap((s) => (s.plugin ? [`${s.plugin.name}@${s.plugin.marketplace}`] : [])),
    ).size,
    diagnostics: diags.list(),
    stats,
  };
  hide(analysis, 'sourceDetail', detail);
  hide(analysis, 'cwdsFromTranscripts', cwds);
  hide(analysis, 'roots', { home: env.home, cwd: env.cwd, configDirs });
  return analysis as typeof analysis & Pick<Analysis, 'sourceDetail' | 'cwdsFromTranscripts' | 'roots'>;
}
