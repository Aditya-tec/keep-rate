// Spec 5.1: the JSON files around the skill folders. All of them are internal formats: read
// defensively, keep only what is needed, and never keep the text of ~/.claude.json or settings files.
import {
  extractTopLevelKey,
  parseSkillOverrides,
  parseSkillUsage,
  type SkillOverride,
} from '@keeprate/protocol';
import type { FileProbe } from './types';
import {
  byString,
  type Context,
  canonical,
  githubRepo,
  isLocalAbsolute,
  isRecord,
  ownerRepo,
  parseJson,
  parseTime,
  readFile,
} from './util';

export interface Usage {
  usageCount: number;
  lastUsedAt: number;
}

export interface UsageData {
  /** Null when no candidate had a usable `skillUsage` key. */
  usage: Map<string, Usage> | null;
  probes: FileProbe[];
}

export interface Installation {
  scope: string | null;
  installPath: string | null;
  version: string | null;
  installedAt: number | null;
}

export interface RegistryPlugin {
  name: string;
  marketplace: string | null;
  installations: Installation[];
}

export interface Registry {
  /** installed_plugins.json exists and is a JSON object (sources bit 4). */
  present: boolean;
  plugins: RegistryPlugin[];
}

export interface LockEntry {
  repo: string | null;
  installedAt: number | null;
}

export interface LockData {
  present: boolean;
  entries: Map<string, LockEntry>;
  probes: FileProbe[];
}

// Field names the doctor report may show. Anything else is only counted: an unknown key inside an
// entry could be a user's skill name.
const KNOWN_FIELDS = new Set([
  'autoUpdate',
  'gitCommitSha',
  'installLocation',
  'installPath',
  'installedAt',
  'lastUpdated',
  'lastUsedAt',
  'pluginName',
  'projectPath',
  'ref',
  'repo',
  'scope',
  'skillFolderHash',
  'skillPath',
  'source',
  'sourceType',
  'sourceUrl',
  'updatedAt',
  'url',
  'usageCount',
  'version',
]);

export function emptyProbe(path: string): FileProbe {
  return { path, found: false, ok: false, entries: 0, entryKeys: [], unknownKeys: 0, formatVersion: null };
}

function describeEntries(probe: FileProbe, entries: unknown[]): void {
  const keys = new Set<string>();
  const unknown = new Set<string>();
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    for (const [key, value] of Object.entries(entry)) {
      if (KNOWN_FIELDS.has(key)) {
        keys.add(`${key}:${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`);
      } else unknown.add(key);
    }
  }
  probe.entries += entries.length;
  probe.entryKeys = [...new Set([...probe.entryKeys, ...keys])].sort(byString);
  probe.unknownKeys = Math.max(probe.unknownKeys, unknown.size);
}

function looksLikeObject(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith('{') && trimmed.endsWith('}');
}

/** Spec 5.1.2: only the `skillUsage` key of each candidate is ever turned into objects. */
export async function readSkillUsage(ctx: Context, candidates: readonly string[]): Promise<UsageData> {
  const probes: FileProbe[] = [];
  const seen = new Set<string>();
  let usage: Map<string, Usage> | null = null;

  for (const path of candidates) {
    const real = await canonical(ctx, path);
    if (seen.has(real)) continue;
    seen.add(real);
    const probe = emptyProbe(path);
    probes.push(probe);

    const read = await readFile(ctx, path, ctx.limits.maxJsonBytes);
    probe.found = read.found;
    if (read.text === undefined) continue;
    if (read.truncated) {
      ctx.diags.add('claude-json-too-large', path);
      continue;
    }
    const raw = extractTopLevelKey(read.text, 'skillUsage');
    if (raw === undefined) {
      if (looksLikeObject(read.text)) probe.ok = true;
      else ctx.diags.add('claude-json-unreadable', path);
      continue;
    }
    const parsed = parseSkillUsage(raw);
    if (!parsed) {
      ctx.diags.add('claude-json-unreadable', path);
      continue;
    }
    probe.ok = true;
    describeEntries(probe, Object.values(parseJson(raw) as Record<string, unknown>));
    usage ??= new Map();
    // Counters from several files are not added up: a copied file must not count twice.
    for (const [name, entry] of parsed) {
      const previous = usage.get(name);
      usage.set(name, {
        usageCount: Math.max(entry.usageCount, previous?.usageCount ?? 0),
        lastUsedAt: Math.max(entry.lastUsedAt, previous?.lastUsedAt ?? 0),
      });
    }
  }
  return { usage, probes };
}

/** `Record<string, boolean>` and nothing else: any other shape rejects the whole value (ADR-019). */
function parseEnabledPlugins(raw: string): [string, boolean][] | undefined {
  const value = parseJson(raw);
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value);
  return entries.every((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')
    ? entries
    : undefined;
}

export interface SettingsData {
  overrides: Map<string, SkillOverride>;
  /** "<plugin>@<marketplace>" to on/off. Only used to leave disabled plugins out; never output. */
  enabledPlugins: Map<string, boolean>;
  probes: FileProbe[];
}

/**
 * Spec 5.1.2 / 4.12 and ADR-019: only `skillOverrides` and `enabledPlugins` are read from settings files.
 * Precedence: project local > project > user.
 */
export async function readSettings(
  ctx: Context,
  configDirs: readonly string[],
  cwd: string,
): Promise<SettingsData> {
  const { join } = ctx.fs;
  // Lowest precedence first; among several profiles the first config dir wins.
  const files = [
    ...[...configDirs].reverse().map((dir) => join(dir, 'settings.json')),
    join(cwd, '.claude', 'settings.json'),
    join(cwd, '.claude', 'settings.local.json'),
  ];
  const overrides = new Map<string, SkillOverride>();
  const enabledPlugins = new Map<string, boolean>();
  const probes: FileProbe[] = [];
  for (const path of files) {
    const probe = emptyProbe(path);
    probes.push(probe);
    const read = await readFile(ctx, path, ctx.limits.maxJsonBytes);
    probe.found = read.found;
    if (read.text === undefined) continue;
    const rawOverrides = read.truncated ? undefined : extractTopLevelKey(read.text, 'skillOverrides');
    const rawPlugins = read.truncated ? undefined : extractTopLevelKey(read.text, 'enabledPlugins');
    // Neither key: fine for a JSON object, a problem for anything else.
    if (rawOverrides === undefined && rawPlugins === undefined) {
      if (!read.truncated && looksLikeObject(read.text)) probe.ok = true;
      else ctx.diags.add('settings-unreadable', path);
      continue;
    }
    const parsed = rawOverrides === undefined ? new Map() : parseSkillOverrides(rawOverrides);
    const plugins = rawPlugins === undefined ? [] : parseEnabledPlugins(rawPlugins);
    probe.ok = parsed !== undefined && plugins !== undefined;
    if (!probe.ok) ctx.diags.add('settings-unreadable', path);
    probe.entries = parsed?.size ?? 0;
    for (const [name, value] of parsed ?? []) overrides.set(name, value);
    for (const [id, enabled] of plugins ?? []) enabledPlugins.set(id, enabled);
  }
  return { overrides, enabledPlugins, probes };
}

/** Reads a JSON object file; records a diagnostic when it exists but is not one. */
async function readObject(
  ctx: Context,
  path: string,
  probe: FileProbe,
  code: 'lock-unreadable' | 'plugin-metadata-unreadable',
): Promise<Record<string, unknown> | undefined> {
  const read = await readFile(ctx, path, ctx.limits.maxJsonBytes);
  probe.found = read.found;
  if (read.text === undefined) return undefined;
  const value = read.truncated ? undefined : parseJson(read.text);
  if (!isRecord(value)) {
    ctx.diags.add(code, path);
    return undefined;
  }
  probe.ok = true;
  if (typeof value.version === 'number') probe.formatVersion = value.version;
  return value;
}

/** A name that can be used as one path segment. */
export function isSegment(value: string): boolean {
  return value !== '' && value !== '.' && value !== '..' && !/[/\\\0]/.test(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value.length <= 1000 ? value : null;
}

/** `{version, plugins: {"<plugin>@<marketplace>": [install] | install}}`, tolerantly. */
export async function readInstalledPlugins(
  ctx: Context,
  configDir: string,
): Promise<Registry & { probe: FileProbe }> {
  const path = ctx.fs.join(configDir, 'plugins', 'installed_plugins.json');
  const probe = emptyProbe(path);
  const doc = await readObject(ctx, path, probe, 'plugin-metadata-unreadable');
  const plugins: RegistryPlugin[] = [];
  if (doc && isRecord(doc.plugins)) {
    for (const [key, value] of Object.entries(doc.plugins).sort(([a], [b]) => byString(a, b))) {
      const at = key.lastIndexOf('@');
      const name = at > 0 ? key.slice(0, at) : key;
      const marketplace = at > 0 ? key.slice(at + 1) : null;
      const raw: unknown[] = Array.isArray(value) ? value : [value];
      describeEntries(probe, raw);
      const installations = raw.filter(isRecord).map((entry): Installation => {
        const installPath = text(entry.installPath);
        return {
          scope: text(entry.scope),
          installPath: installPath !== null && isLocalAbsolute(installPath) ? installPath : null,
          version: text(entry.version),
          installedAt: parseTime(entry.installedAt),
        };
      });
      if (name !== '' && installations.length > 0) plugins.push({ name, marketplace, installations });
    }
  }
  return { present: doc !== undefined, plugins, probe };
}

/** Marketplace name to GitHub `owner/repo`. */
export async function readMarketplaces(
  ctx: Context,
  configDir: string,
): Promise<{ repos: Map<string, string>; probe: FileProbe }> {
  const path = ctx.fs.join(configDir, 'plugins', 'known_marketplaces.json');
  const probe = emptyProbe(path);
  const doc = await readObject(ctx, path, probe, 'plugin-metadata-unreadable');
  const repos = new Map<string, string>();
  const values = Object.entries(doc ?? {});
  describeEntries(
    probe,
    values.map(([, value]) => value),
  );
  for (const [name, value] of values) {
    if (!isRecord(value) || !isRecord(value.source)) continue;
    const { repo, url } = value.source;
    const found = value.source.source === 'github' ? ownerRepo(repo) : githubRepo(url);
    if (found) repos.set(name, found);
  }
  return { repos, probe };
}

/** skills.sh lock: only the source repo and install time per skill. */
export async function readLocks(ctx: Context, candidates: readonly string[]): Promise<LockData> {
  const entries = new Map<string, LockEntry>();
  const probes: FileProbe[] = [];
  let present = false;
  for (const path of candidates) {
    const probe = emptyProbe(path);
    probes.push(probe);
    const doc = await readObject(ctx, path, probe, 'lock-unreadable');
    if (!doc) continue;
    present = true;
    const skills: [string, unknown][] = Array.isArray(doc.skills)
      ? (doc.skills as unknown[]).flatMap((item): [string, unknown][] =>
          isRecord(item) && typeof item.name === 'string' ? [[item.name, item]] : [],
        )
      : Object.entries(isRecord(doc.skills) ? doc.skills : {});
    describeEntries(
      probe,
      skills.map(([, value]) => value),
    );
    for (const [name, value] of skills) {
      if (!isRecord(value) || entries.has(name)) continue;
      const fromGithub = value.sourceType === undefined || value.sourceType === 'github';
      entries.set(name, {
        repo: (fromGithub ? ownerRepo(value.source) : null) ?? githubRepo(value.sourceUrl),
        installedAt: parseTime(value.installedAt),
      });
    }
  }
  return { present, entries, probes };
}
