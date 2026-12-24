// .claude-plugin/marketplace.json and plugin.json (spec 8.1 step 5). All input is untrusted.
import { isRepoName } from './sources';

export interface PluginSource {
  /** Another GitHub repository; undefined means the marketplace repository itself. */
  repo?: string;
  /** Plugin directory inside that repository; "" is its root. */
  path: string;
}

export interface MarketplacePlugin {
  name: string;
  source: PluginSource;
  /** Explicit skill paths relative to the plugin directory, when declared. */
  skills: string[];
}

const PLUGIN_NAME = /^[^|\p{Cc}\p{Cf}]{1,100}$/u;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** "owner/repo" from that shorthand or a github.com URL; undefined for anything else. */
export function githubRepo(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const url = /^(?:https?:\/\/(?:www\.)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])(.+)$/.exec(value);
  const name = (url ? (url[1] as string) : value).replace(/\/+$/, '').replace(/\.git$/, '');
  return isRepoName(name) ? name : undefined;
}

/** A repository-relative path without "./", or undefined when it would leave the repository. */
export function relativePath(value: string): string | undefined {
  if (value.startsWith('/') || value.includes('\\') || value.includes('://')) return undefined;
  const parts = value.split('/').filter((part) => part !== '' && part !== '.');
  return parts.includes('..') ? undefined : parts.join('/');
}

export function joinPath(...parts: string[]): string {
  return parts.filter((part) => part !== '').join('/');
}

export function pluginSource(source: unknown, pluginRoot = ''): PluginSource | undefined {
  if (typeof source === 'string') {
    // metadata.pluginRoot applies to bare names; "./x" is already relative to the marketplace root.
    const path = relativePath(source.startsWith('.') ? source : joinPath(pluginRoot, source));
    return path === undefined ? undefined : { path };
  }
  if (!isObject(source)) return undefined;
  const repo = githubRepo(source.source === 'github' ? source.repo : source.url);
  if (!repo) return undefined;
  if (source.source === 'github' || source.source === 'url') return { repo, path: '' };
  if (source.source !== 'git-subdir' || typeof source.path !== 'string') return undefined;
  const path = relativePath(source.path);
  return path === undefined ? undefined : { repo, path };
}

/** The `skills` field of a marketplace entry or plugin.json: one path or a list of paths. */
export function declaredSkillPaths(value: unknown): string[] {
  const list = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  return list
    .filter((item): item is string => typeof item === 'string')
    .map(relativePath)
    .filter((item): item is string => item !== undefined);
}

export function isPluginName(value: unknown): value is string {
  return typeof value === 'string' && PLUGIN_NAME.test(value);
}

/** Plugins of a marketplace.json; `skipped` counts entries with an unusable name or source. */
export function parseMarketplace(json: unknown): { plugins: MarketplacePlugin[]; skipped: number } {
  if (!isObject(json) || !Array.isArray(json.plugins)) return { plugins: [], skipped: 0 };
  const root = isObject(json.metadata) ? json.metadata.pluginRoot : undefined;
  const pluginRoot = typeof root === 'string' ? (relativePath(root) ?? '') : '';
  const plugins: MarketplacePlugin[] = [];
  let skipped = 0;
  for (const entry of json.plugins as unknown[]) {
    const source = isObject(entry) ? pluginSource(entry.source, pluginRoot) : undefined;
    if (!isObject(entry) || !isPluginName(entry.name) || !source) {
      skipped++;
      continue;
    }
    plugins.push({ name: entry.name, source, skills: declaredSkillPaths(entry.skills) });
  }
  return { plugins, skipped };
}

/**
 * The skill directories of a plugin among the repository's skill directories: the declared paths (a skill
 * directory, or a directory of them), else `skills/*`, else the plugin root when it is itself a skill.
 */
export function pluginSkillDirs(
  skillDirs: readonly string[],
  pluginDir: string,
  declared: readonly string[],
): string[] {
  const parent = (dir: string) => dir.slice(0, Math.max(0, dir.lastIndexOf('/')));
  const under = (base: string) =>
    skillDirs.filter((dir) => dir === base || (dir !== '' && parent(dir) === base));
  const bases =
    declared.length > 0 ? declared.map((p) => joinPath(pluginDir, p)) : [joinPath(pluginDir, 'skills')];
  const found = new Set(bases.flatMap(under));
  if (found.size === 0 && skillDirs.includes(pluginDir)) found.add(pluginDir);
  return [...found].sort();
}
