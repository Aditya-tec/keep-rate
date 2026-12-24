// Spec 5.1.3/5.1.4 (adapted by docs/RECON.md): where SKILL.md files live. Only `<skill>/SKILL.md` is
// ever read inside a skill folder, links are followed only to that file, and linked folders are never
// walked. Marketplace clones (`plugins/marketplaces/**`) are not installed skills and are never read.
import { parseSkillFile, type SkillFileMeta } from '@keeprate/protocol';
import { errorCode } from './fs';
import { isSegment, type Registry, type RegistryPlugin } from './metadata';
import type { PluginSource, SkillScope } from './types';
import { byString, type Context, isRecord, parseJson, readFile, safeList, statKind } from './util';

/** A folder that may be a skill. */
export interface Candidate {
  scope: SkillScope;
  dir: string;
  folder: string;
  isLink: boolean;
  plugin: PluginSource | null;
  pluginInstalledAt: number | null;
  project: string | null;
}

export interface LoadedSkill extends Candidate {
  path: string;
  realPath: string;
  meta: SkillFileMeta;
  mtimeMs: number;
  birthtimeMs: number | undefined;
}

/** Walking the plugin cache: `<mkt>/<plugin>/<version>/skills/<name>/SKILL.md` is depth 6. */
const MAX_CACHE_DEPTH = 6;

export async function skillFolders(
  ctx: Context,
  root: string,
  scope: SkillScope,
  extra: Partial<Candidate> = {},
): Promise<Candidate[]> {
  const entries = await safeList(ctx, root);
  return entries
    .filter((entry) => entry.kind === 'dir' || entry.kind === 'symlink')
    .map((entry) => ({
      scope,
      dir: ctx.fs.join(root, entry.name),
      folder: entry.name,
      isLink: entry.kind === 'symlink',
      plugin: null,
      pluginInstalledAt: null,
      project: null,
      ...extra,
    }));
}

/** `skills/synced/<name>` and `skills/synced/<bucket>/<name>` (RECON.md). */
export async function syncedFolders(ctx: Context, configDir: string): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const root = ctx.fs.join(configDir, 'skills', 'synced');
  for (const entry of await skillFolders(ctx, root, 'synced')) {
    if (entry.isLink || (await statKind(ctx, ctx.fs.join(entry.dir, 'SKILL.md'))) === 'file') out.push(entry);
    else out.push(...(await skillFolders(ctx, entry.dir, 'synced')));
  }
  return out;
}

async function pluginName(ctx: Context, root: string, fallback: string): Promise<string> {
  const path = ctx.fs.join(root, '.claude-plugin', 'plugin.json');
  const read = await readFile(ctx, path, ctx.limits.maxSkillFileBytes);
  if (read.text === undefined) return fallback;
  const doc = parseJson(read.text);
  if (!isRecord(doc)) {
    ctx.diags.add('plugin-metadata-unreadable', path);
    return fallback;
  }
  return typeof doc.name === 'string' && doc.name.trim() !== '' ? doc.name.trim() : fallback;
}

const SCOPE_RANK: Record<string, number> = { user: 0, managed: 1 };

/** The one installation of a plugin whose folder exists (user scope first). */
async function installationRoot(
  ctx: Context,
  plugin: RegistryPlugin,
  cacheRoot: string,
): Promise<{ root: string; installedAt: number | null } | undefined> {
  const ordered = [...plugin.installations].sort(
    (a, b) => (SCOPE_RANK[a.scope ?? ''] ?? 2) - (SCOPE_RANK[b.scope ?? ''] ?? 2),
  );
  for (const installation of ordered) {
    const roots = installation.installPath === null ? [] : [installation.installPath];
    const { marketplace, name } = plugin;
    const version = installation.version;
    // Fallback for a moved cache (CLAUDE_CODE_PLUGIN_CACHE_DIR, copied profile).
    if (marketplace && version && [marketplace, name, version].every(isSegment)) {
      roots.push(ctx.fs.join(cacheRoot, marketplace, name, version));
    }
    for (const root of roots) {
      if ((await statKind(ctx, root)) === 'dir') return { root, installedAt: installation.installedAt };
    }
  }
  return undefined;
}

interface CacheRoot {
  dir: string;
  segments: string[];
}

async function walkCache(ctx: Context, dir: string, segments: string[], out: CacheRoot[]): Promise<void> {
  const entries = await safeList(ctx, dir);
  if (entries.some((entry) => entry.name === '.orphaned_at')) return;
  for (const entry of entries) {
    if (entry.kind !== 'dir' || entry.name === 'node_modules' || entry.name === '.git') continue;
    // A plugin called "skills" sits at depth 2, so only deeper `skills` folders hold skills.
    if (entry.name === 'skills' && segments.length >= 2) out.push({ dir, segments });
    else if (segments.length < MAX_CACHE_DEPTH - 2) {
      await walkCache(ctx, ctx.fs.join(dir, entry.name), [...segments, entry.name], out);
    }
  }
}

/** Numeric-aware comparison of version folder names. */
export function compareVersionNames(a: string, b: string): number {
  const left = a.split(/[.+-]/);
  const right = b.split(/[.+-]/);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i] ?? '';
    const y = right[i] ?? '';
    if (x === y) continue;
    const numeric = /^\d+$/.test(x) && /^\d+$/.test(y);
    return numeric ? Number(x) - Number(y) : byString(x, y);
  }
  return 0;
}

/**
 * Plugin skills. With a readable installed_plugins.json only what it lists is installed (old versions
 * linger in the cache); without one the cache is walked and the newest version of each plugin wins.
 * `skip` is asked for every installed plugin, by its "<plugin>@<marketplace>" id (ADR-019).
 */
export async function pluginFolders(
  ctx: Context,
  cacheRoot: string,
  registry: Registry,
  repos: ReadonlyMap<string, string>,
  skip: (pluginId: string) => boolean,
): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const add = async (
    root: string,
    fallbackName: string,
    marketplace: string | null,
    installedAt: number | null,
  ) => {
    if (skip(marketplace === null ? fallbackName : `${fallbackName}@${marketplace}`)) return;
    const name = await pluginName(ctx, root, fallbackName);
    const repo = (marketplace === null ? undefined : repos.get(marketplace)) ?? null;
    out.push(
      ...(await skillFolders(ctx, ctx.fs.join(root, 'skills'), 'plugin', {
        plugin: { name, marketplace, repo },
        pluginInstalledAt: installedAt,
      })),
    );
  };

  if (registry.plugins.length > 0) {
    for (const plugin of registry.plugins) {
      const found = await installationRoot(ctx, plugin, cacheRoot);
      if (found) await add(found.root, plugin.name, plugin.marketplace, found.installedAt);
    }
    return out;
  }

  const roots: CacheRoot[] = [];
  await walkCache(ctx, cacheRoot, [], roots);
  const newest = new Map<string, string>();
  const key = (root: CacheRoot) => `${root.segments[0]}/${root.segments[1]}`;
  for (const root of roots) {
    const version = root.segments[2] ?? '';
    const best = newest.get(key(root));
    if (best === undefined || compareVersionNames(version, best) > 0) newest.set(key(root), version);
  }
  for (const root of roots) {
    if ((root.segments[2] ?? '') !== newest.get(key(root))) continue;
    await add(root.dir, root.segments[1] as string, root.segments[0] as string, null);
  }
  return out;
}

/** Reads one candidate. Undefined when it is not a skill (or could not be read). */
export async function loadSkill(ctx: Context, candidate: Candidate): Promise<LoadedSkill | undefined> {
  const { fs, diags } = ctx;
  if (candidate.isLink) {
    try {
      await fs.realpath(candidate.dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') diags.add('broken-symlink', candidate.dir);
      else diags.fromError(error, candidate.dir);
      return undefined;
    }
  }
  const path = fs.join(candidate.dir, 'SKILL.md');
  try {
    const realPath = await fs.realpath(path);
    // A SKILL.md that is a link to some other file is not followed (SR-06).
    if (fs.basename(realPath).toLowerCase() !== 'skill.md') {
      diags.add('skill-link-outside', path);
      return undefined;
    }
    const stat = await fs.stat(realPath);
    if (!stat.isFile) return undefined;
    const { text } = await fs.readText(realPath, ctx.limits.maxSkillFileBytes);
    return {
      ...candidate,
      path,
      realPath,
      meta: parseSkillFile(text, candidate.folder),
      mtimeMs: stat.mtimeMs,
      birthtimeMs: stat.birthtimeMs,
    };
  } catch (error) {
    diags.fromError(error, path);
    return undefined;
  }
}
