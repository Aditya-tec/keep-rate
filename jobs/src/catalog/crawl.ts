// The network half of the crawler (spec 8.1 steps 1-5). Repository content is only ever read as text:
// nothing is cloned or executed.
import { createHash } from 'node:crypto';
import { fingerprintSync, isValidSkillId, parseSkillFile, sanitizeName } from '@keeprate/protocol';
import { fetchWithRetry, type RetryOptions, readCapped } from '../lib/fetch';
import { type GitHubClient, GitHubError, GitHubRateLimitError } from '../lib/github';
import { limiter } from '../lib/limit';
import { DISCOVERED_REPO_MAX_SKILLS, LISTED_REPO_MAX_SKILLS } from './build';
import { declaredSkillPaths, isPluginName, joinPath, parseMarketplace, pluginSkillDirs } from './marketplace';
import { sanitizeDescription } from './sanitize';
import type { Sources } from './sources';
import type { CrawlState, FileState, TreeFile } from './state';
import type { CrawledRepo, FoundSkill, PluginRef, RepoMeta, RepoRole } from './types';

export const SKILL_FILE_CAP = 256 * 1024;
const JSON_FILE_CAP = 1024 * 1024;
const RAW_CONCURRENCY = 8;
const REPO_CONCURRENCY = 4;
const WARNING_LIMIT = 500;
const SEARCH_PAGES = 10; // GitHub returns at most 1000 results per query.
const MARKETPLACE_FILE = '.claude-plugin/marketplace.json';
const PLUGIN_FILE = '.claude-plugin/plugin.json';

export interface CrawlStats {
  reposTargeted: number;
  reposCrawled: number;
  skippedForks: number;
  skippedBlocked: number;
  skippedTruncated: number;
  skippedErrors: number;
  skills: number;
  invalidIds: number;
  tooLarge: number;
  fileErrors: number;
  staleFiles: number;
  cachedFiles: number;
  fetchedFiles: number;
  /** Skills beyond the per-repository limit, never fetched. */
  skippedOverCap: number;
  plugins: number;
  unresolvedPlugins: number;
}

export interface CrawlResult {
  repos: CrawledRepo[];
  pluginRefs: (PluginRef & { byFolder: boolean })[];
  stats: CrawlStats;
  warnings: string[];
}

export interface CrawlOptions {
  github: GitHubClient;
  sources: Sources;
  blocklist: ReadonlySet<string>;
  state: CrawlState;
  /** Smoke runs: only the first N listed repositories, no discovery, no external plugin repositories. */
  limitRepos?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  sleep?: RetryOptions['sleep'];
  log?: ((message: string) => void) | undefined;
  /** Dates the first sighting of a skill. */
  now?: Date | undefined;
}

interface Target {
  name: string;
  role: RepoRole;
  /** Named by a human (sources.yaml or a marketplace), so a fork is not skipped. */
  listed: boolean;
  /** Named in sources.yaml. */
  inSources?: boolean;
  meta?: RepoMeta;
}

interface Crawled extends CrawledRepo {
  files: TreeFile[];
  /** Lowercased names this repository was asked for under (differs after a rename). */
  askedAs: string;
}

interface ApiRepo {
  full_name: string;
  stargazers_count?: number;
  created_at: string;
  fork?: boolean;
  default_branch: string;
  license?: { spdx_id?: string | null } | null;
}

export function toMeta(repo: ApiRepo): RepoMeta {
  const spdx = repo.license?.spdx_id;
  return {
    repo: repo.full_name.toLowerCase(),
    stars: repo.stargazers_count ?? 0,
    createdAt: repo.created_at,
    ...(spdx && spdx !== 'NOASSERTION' && /^[A-Za-z0-9.+-]{1,64}$/.test(spdx) ? { license: spdx } : {}),
    defaultBranch: repo.default_branch,
    fork: repo.fork === true,
  };
}

const hash = (data: Uint8Array): Uint8Array => createHash('sha256').update(data).digest();
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
/** Untrusted text made safe for logs and the report. */
const shown = (text: string) => sanitizeName(text);

export function rawUrl(meta: RepoMeta, path: string): string {
  return `https://raw.githubusercontent.com/${meta.repo}/${encodePath(meta.defaultBranch)}/${encodePath(path)}`;
}

type RawFile = { kind: 'ok'; text: string } | { kind: 'too_large' } | { kind: 'failed'; status: number };

/** What fetch throws when no answer arrives (connection failure or timeout). */
function isNetworkError(error: unknown): boolean {
  const { name, message } = error as Error;
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    (name === 'TypeError' && /fetch failed/i.test(message))
  );
}

export async function crawl(options: CrawlOptions): Promise<CrawlResult> {
  const { github, sources, blocklist, state, limitRepos } = options;
  const log = options.log ?? (() => {});
  const rawLimit = limiter(RAW_CONCURRENCY);
  const repoLimit = limiter(REPO_CONCURRENCY);
  const warnings: string[] = [];
  const warn = (message: string) => {
    if (warnings.length < WARNING_LIMIT) warnings.push(message);
  };
  const stats: CrawlStats = {
    reposTargeted: 0,
    reposCrawled: 0,
    skippedForks: 0,
    skippedBlocked: 0,
    skippedTruncated: 0,
    skippedErrors: 0,
    skills: 0,
    invalidIds: 0,
    tooLarge: 0,
    fileErrors: 0,
    staleFiles: 0,
    cachedFiles: 0,
    fetchedFiles: 0,
    skippedOverCap: 0,
    plugins: 0,
    unresolvedPlugins: 0,
  };
  const crawled = new Map<string, Crawled>(); // by canonical repo name
  const byAskedName = new Map<string, Crawled>();

  const raw = (meta: RepoMeta, path: string, cap: number): Promise<RawFile> =>
    rawLimit(async () => {
      try {
        const response = await fetchWithRetry(
          rawUrl(meta, path),
          { headers: { 'user-agent': 'keeprate-jobs' } },
          {
            fetchImpl: options.fetchImpl,
            sleep: options.sleep,
            retries: 5,
            baseDelayMs: 1000,
            maxDelayMs: 60_000,
          },
        );
        if (!response.ok) {
          await response.body?.cancel();
          return { kind: 'failed', status: response.status };
        }
        const bytes = await readCapped(response, cap);
        if (!bytes) return { kind: 'too_large' };
        // Invalid UTF-8 becomes replacement characters, as in the CLI (spec 5.6).
        return { kind: 'ok', text: new TextDecoder().decode(bytes) };
      } catch {
        return { kind: 'failed', status: 0 };
      }
    });

  const rawJson = async (meta: RepoMeta, path: string): Promise<unknown> => {
    const file = await raw(meta, path, JSON_FILE_CAP);
    if (file.kind !== 'ok') {
      warn(`${meta.repo}: could not read ${shown(path)}`);
      return undefined;
    }
    try {
      return JSON.parse(file.text.replace(/^\uFEFF/, ''));
    } catch {
      warn(`${meta.repo}: ${shown(path)} is not valid JSON`);
      return undefined;
    }
  };

  async function repoMeta(target: Target): Promise<RepoMeta> {
    if (target.meta) return target.meta;
    const key = target.name.toLowerCase();
    const cached = state.repos[key];
    try {
      const response = await github.request<ApiRepo>(`/repos/${target.name}`, {
        etag: cached?.meta ? cached.etag : undefined,
      });
      if (response.notModified) return cached?.meta as RepoMeta;
      const meta = toMeta(response.data);
      state.repos[key] = { ...cached, meta, ...(response.etag ? { etag: response.etag } : {}) };
      return meta;
    } catch (error) {
      // A server-side failure keeps what was known; a missing or blocked repository is dropped.
      if (cached?.meta && error instanceof GitHubError && error.status >= 500) return cached.meta;
      throw error;
    }
  }

  async function repoTree(key: string, meta: RepoMeta): Promise<{ files: TreeFile[]; truncated: boolean }> {
    const cached = state.repos[key];
    const known = cached?.files ? { files: cached.files, truncated: cached.truncated === true } : undefined;
    const path = `/repos/${meta.repo}/git/trees/${encodeURIComponent(meta.defaultBranch)}?recursive=1`;
    try {
      const response = await github.request<{
        truncated?: boolean;
        tree: { path: string; mode: string; type: string; sha: string; size?: number }[];
      }>(path, { etag: known ? cached?.treeEtag : undefined });
      if (response.notModified) return known as { files: TreeFile[]; truncated: boolean };
      const truncated = response.data.truncated === true;
      // Symlinks (mode 120000) hold a path, not a skill. Exact case for SKILL.md.
      const files = response.data.tree
        .filter(
          (item) =>
            item.type === 'blob' &&
            item.mode !== '120000' &&
            (item.path.endsWith('/SKILL.md') ||
              item.path === MARKETPLACE_FILE ||
              item.path.endsWith(PLUGIN_FILE)),
        )
        .map((item) => ({ path: item.path, sha: item.sha, size: item.size ?? 0 }));
      state.repos[key] = {
        ...state.repos[key],
        files: truncated ? [] : files,
        truncated,
        ...(response.etag ? { treeEtag: response.etag } : {}),
      };
      return { files, truncated };
    } catch (error) {
      if (known && error instanceof GitHubError && error.status >= 500) return known;
      throw error;
    }
  }

  const today = (options.now ?? new Date()).toISOString().slice(0, 10);
  state.firstSeen ??= {};
  const firstSeen = state.firstSeen;

  async function skillsOf(meta: RepoMeta, files: TreeFile[], cap: number): Promise<FoundSkill[]> {
    const previous = state.files[meta.repo] ?? {};
    const next: Record<string, FileState> = {};
    const all = files
      .filter((file) => file.path.endsWith('/SKILL.md'))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    if (all.length > cap) {
      stats.skippedOverCap += all.length - cap;
      warn(`${meta.repo}: ${all.length - cap} skills over the per-repository limit of ${cap} were left out`);
    }
    const results = await Promise.all(
      all.slice(0, cap).map(async (file): Promise<FoundSkill | undefined> => {
        const path = file.path.slice(0, -'/SKILL.md'.length);
        const id = `gh:${meta.repo}:${path}`;
        if (!isValidSkillId(id)) {
          stats.invalidIds++;
          warn(`${meta.repo}: skipped a skill folder whose path is not allowed in an ID: ${shown(path)}`);
          return undefined;
        }
        if (file.size > SKILL_FILE_CAP) {
          stats.tooLarge++;
          warn(`${meta.repo}: ${path}/SKILL.md is larger than ${SKILL_FILE_CAP} bytes`);
          return undefined;
        }
        const folder = path.slice(path.lastIndexOf('/') + 1);
        const cached = Object.hasOwn(previous, path) ? previous[path] : undefined;
        let entry = cached?.sha === file.sha ? cached : undefined;
        if (entry) stats.cachedFiles++;
        else {
          const content = await raw(meta, file.path, SKILL_FILE_CAP);
          if (content.kind === 'ok') {
            stats.fetchedFiles++;
            const parsed = parseSkillFile(content.text, folder);
            entry = {
              sha: file.sha,
              name: sanitizeName(parsed.name).trim() || sanitizeName(folder),
              description: sanitizeDescription(parsed.description),
              fp: fingerprintSync(parsed.name, parsed.description, hash),
            };
          } else if (content.kind === 'too_large') {
            stats.tooLarge++;
            return undefined;
          } else if (cached) {
            stats.staleFiles++;
            entry = cached;
          } else {
            stats.fileErrors++;
            warn(`${meta.repo}: ${path}/SKILL.md could not be fetched (HTTP ${content.status})`);
            return undefined;
          }
        }
        next[path] = entry;
        const { name, description, fp, sha } = entry;
        const seen = Object.hasOwn(firstSeen, id) ? firstSeen[id] : undefined;
        const since = seen?.[0] === fp ? seen[1] : today;
        firstSeen[id] = [fp, since];
        return { id, repo: meta.repo, path, folder, name, description, fp, sha, firstSeen: since };
      }),
    );
    state.files[meta.repo] = next;
    return results.filter((s): s is FoundSkill => s !== undefined).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  async function crawlRepo(target: Target): Promise<void> {
    const key = target.name.toLowerCase();
    if (byAskedName.has(key)) return;
    stats.reposTargeted++;
    if (blocklist.has(key)) {
      stats.skippedBlocked++;
      return;
    }
    try {
      const meta = await repoMeta(target);
      if (blocklist.has(meta.repo)) {
        stats.skippedBlocked++;
        return;
      }
      if (meta.fork && !target.listed) {
        stats.skippedForks++;
        return;
      }
      const existing = crawled.get(meta.repo);
      if (existing) {
        byAskedName.set(key, existing);
        return;
      }
      const tree = await repoTree(key, meta);
      if (tree.truncated) {
        stats.skippedTruncated++;
        warn(`${meta.repo}: the file tree is truncated; repository skipped`);
        return;
      }
      const entry: Crawled = {
        meta,
        role: target.role,
        ...(target.inSources ? { listed: true } : {}),
        askedAs: key,
        files: tree.files,
        skills: await skillsOf(
          meta,
          tree.files,
          target.listed ? LISTED_REPO_MAX_SKILLS : DISCOVERED_REPO_MAX_SKILLS,
        ),
      };
      // Two names can resolve to one repository while both are in flight.
      if (crawled.has(meta.repo)) return;
      crawled.set(meta.repo, entry);
      byAskedName.set(key, entry);
      byAskedName.set(meta.repo, entry);
      stats.reposCrawled++;
      stats.skills += entry.skills.length;
      log(`${meta.repo}: ${entry.skills.length} skills`);
    } catch (error) {
      // One broken repository is skipped; a bad token or an exhausted rate limit ends the run.
      if (error instanceof GitHubRateLimitError) throw error;
      const status = error instanceof GitHubError ? error.status : undefined;
      if (status === 401 || (status === undefined && !isNetworkError(error))) throw error;
      stats.skippedErrors++;
      warn(`${shown(target.name)}: skipped (${status === undefined ? 'network error' : `HTTP ${status}`})`);
    }
  }

  const crawlAll = (targets: Iterable<Target>) =>
    Promise.all([...targets].map((target) => repoLimit(() => crawlRepo(target))));

  async function discover(known: ReadonlySet<string>): Promise<Target[]> {
    const found = new Map<string, Target>();
    for (const search of sources.searches) {
      for (let page = 1; page <= SEARCH_PAGES && found.size < sources.maxRepos; page++) {
        const response = await github.request<{ items: ApiRepo[] }>(
          `/search/repositories?q=${encodeURIComponent(search)}&sort=stars&order=desc&per_page=100&page=${page}`,
        );
        if (response.notModified) break;
        for (const item of response.data.items) {
          const name = item.full_name.toLowerCase();
          if (known.has(name) || found.has(name) || found.size >= sources.maxRepos) continue;
          if (item.fork) stats.skippedForks++;
          else if (blocklist.has(name)) stats.skippedBlocked++;
          else found.set(name, { name: item.full_name, role: 'other', listed: false, meta: toMeta(item) });
        }
        if (response.data.items.length < 100) break;
      }
    }
    log(`discovery: ${found.size} repositories`);
    return [...found.values()];
  }

  // Listed repositories first, so their roles win over discovery.
  const listed = new Map<string, Target>();
  for (const { repo, role } of sources.repos)
    listed.set(repo.toLowerCase(), { name: repo, role, listed: true, inSources: true });
  const selected =
    limitRepos === undefined ? [...listed.values()] : [...listed.values()].slice(0, limitRepos);
  const targets = new Map(selected.map((t) => [t.name.toLowerCase(), t]));
  const marketplaces = sources.marketplaces.filter(
    (m) => limitRepos === undefined || targets.has(m.toLowerCase()),
  );
  for (const name of marketplaces) {
    if (!targets.has(name.toLowerCase()))
      targets.set(name.toLowerCase(), { name, role: 'other', listed: true, inSources: true });
  }
  await crawlAll(targets.values());

  // Marketplaces (step 5). Plugins can live in other repositories, which are crawled too, before discovery:
  // a repository a marketplace names is not a discovered one.
  const catalogs = [];
  for (const name of marketplaces) {
    const home = byAskedName.get(name.toLowerCase());
    if (!home) continue;
    if (!home.files.some((f) => f.path === MARKETPLACE_FILE)) {
      warn(`${name}: no ${MARKETPLACE_FILE}`);
      continue;
    }
    const { plugins, skipped } = parseMarketplace(await rawJson(home.meta, MARKETPLACE_FILE));
    if (skipped > 0) warn(`${name}: ${skipped} plugin entries have an unusable name or source`);
    home.marketplace = true;
    catalogs.push({ name, home, plugins });
  }
  if (limitRepos === undefined) {
    const external = new Map<string, Target>();
    for (const { plugins } of catalogs) {
      for (const { source } of plugins) {
        if (source.repo)
          external.set(source.repo.toLowerCase(), { name: source.repo, role: 'other', listed: true });
      }
    }
    await crawlAll(external.values());
    for (const name of external.keys()) {
      const repo = byAskedName.get(name);
      if (repo) repo.marketplace = true;
    }
    await crawlAll(await discover(new Set([...targets.keys(), ...external.keys(), ...crawled.keys()])));
  }

  const pluginRefs: CrawlResult['pluginRefs'] = [];
  for (const { name, home, plugins } of catalogs) {
    const marketplaceNames = new Set([name.toLowerCase(), home.meta.repo]);
    const entryNames = new Set(plugins.map((plugin) => plugin.name));
    await Promise.all(
      plugins.map(async (plugin) => {
        const repo = plugin.source.repo ? byAskedName.get(plugin.source.repo.toLowerCase()) : home;
        if (!repo) {
          stats.unresolvedPlugins++;
          return;
        }
        const dir = plugin.source.path;
        const manifestPath = joinPath(dir, PLUGIN_FILE);
        const manifest = repo.files.some((f) => f.path === manifestPath)
          ? ((await rawJson(repo.meta, manifestPath)) as { name?: unknown; skills?: unknown } | undefined)
          : undefined;
        // Paths in the marketplace entry are the whole set; plugin.json paths add to skills/.
        const extra = declaredSkillPaths(manifest?.skills);
        const declared =
          plugin.skills.length > 0 ? plugin.skills : extra.length > 0 ? ['skills', ...extra] : [];
        const dirs = pluginSkillDirs(
          repo.skills.map((s) => s.path),
          dir,
          declared,
        );
        if (dirs.length === 0) return;
        stats.plugins++;
        // The marketplace entry names the plugin. A name the plugin gives itself counts too, unless it is
        // another entry's name: that would take over the other plugin's keys.
        const pluginNames: { pluginName: string; byManifest?: true }[] = [{ pluginName: plugin.name }];
        if (isPluginName(manifest?.name) && !entryNames.has(manifest.name))
          pluginNames.push({ pluginName: manifest.name, byManifest: true });
        for (const skill of repo.skills.filter((s) => dirs.includes(s.path))) {
          for (const marketplace of marketplaceNames) {
            for (const { pluginName, byManifest } of pluginNames) {
              const ref = {
                marketplace,
                plugin: pluginName,
                skillId: skill.id,
                ...(byManifest ? { byManifest } : {}),
              };
              pluginRefs.push({ ...ref, skill: skill.name, byFolder: false });
              if (skill.folder !== skill.name)
                pluginRefs.push({ ...ref, skill: skill.folder, byFolder: true });
            }
          }
        }
      }),
    );
  }

  const repos = [...crawled.values()]
    .sort((a, b) => (a.meta.repo < b.meta.repo ? -1 : 1))
    .map(({ meta, role, listed, marketplace, skills, askedAs }) => ({
      meta,
      role,
      skills,
      ...(listed ? { listed } : {}),
      ...(marketplace ? { marketplace } : {}),
      ...(askedAs !== meta.repo ? { formerName: askedAs } : {}),
    }));
  return { repos, pluginRefs, stats, warnings };
}
