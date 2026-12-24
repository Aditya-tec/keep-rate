// Downloads public SKILL.md files from the seed repositories as the corpus of the frontmatter differential
// test (spec 4.4, 13.2): `tsx src/catalog/corpus.ts --out <new or empty directory>`. The files are
// third-party text: they stay outside the repository, and index.json records where each came from.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isValidSkillId } from '@keeprate/protocol';
import { fetchWithRetry, type RetryOptions, readCapped } from '../lib/fetch';
import { writeText } from '../lib/files';
import { createGitHub, GitHubError, GitHubRateLimitError } from '../lib/github';
import { limiter } from '../lib/limit';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { rawUrl, SKILL_FILE_CAP, toMeta } from './crawl';
import { loadBlocklist, loadSources } from './sources';

export interface CorpusEntry {
  /** Path below the corpus directory. */
  file: string;
  repo: string;
  path: string;
  /** SPDX ID from the repository metadata, or "unknown". */
  license: string;
  url: string;
}

export interface CorpusDeps {
  fetchImpl?: typeof fetch;
  sleep?: RetryOptions['sleep'];
  sourcesFile?: string;
  blocklistFile?: string;
  log?: (message: string) => void;
}

function positive(value: string | undefined, name: string): number {
  if (!value || !/^[1-9]\d*$/.test(value)) throw new Error(`${name} needs a positive integer`);
  return Number(value);
}

export function parseArgs(argv: readonly string[]): { out: string; max: number; perRepo: number } {
  let out: string | undefined;
  let max = 300;
  let perRepo = 30;
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--out') out = value;
    else if (flag === '--max') max = positive(value, '--max');
    else if (flag === '--per-repo') perRepo = positive(value, '--per-repo');
    else throw new Error('usage: corpus --out <dir> [--max N] [--per-repo N]');
  }
  if (!out) throw new Error('usage: corpus --out <dir> [--max N] [--per-repo N]');
  return { out: resolve(out), max, perRepo };
}

export async function main(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  deps: CorpusDeps = {},
): Promise<number> {
  const { out, max, perRepo } = parseArgs(argv);
  const log = deps.log ?? console.log;
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`${out} is not empty`);
  const blocklist = loadBlocklist(deps.blocklistFile);
  const github = createGitHub({
    token: env.CATALOG_GITHUB_TOKEN || undefined,
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    maxRateLimitWaitMs: 90_000,
  });
  const download = limiter(8);
  const index: CorpusEntry[] = [];

  for (const { repo } of loadSources(deps.sourcesFile).repos.filter((r) => r.role === 'author')) {
    if (index.length >= max) break;
    if (blocklist.has(repo.toLowerCase())) continue;
    try {
      const info = await github.request<Parameters<typeof toMeta>[0]>(`/repos/${repo}`);
      if (info.notModified) continue;
      const meta = toMeta(info.data);
      const tree = await github.request<{ tree: { path: string; mode: string; type: string }[] }>(
        `/repos/${meta.repo}/git/trees/${encodeURIComponent(meta.defaultBranch)}?recursive=1`,
      );
      if (tree.notModified) continue;
      const paths = tree.data.tree
        .filter((f) => f.type === 'blob' && f.mode !== '120000' && f.path.endsWith('/SKILL.md'))
        .map((f) => f.path)
        .filter((p) => isValidSkillId(`gh:${meta.repo}:${p.slice(0, -'/SKILL.md'.length)}`))
        .slice(0, Math.min(perRepo, max - index.length));
      const files = await Promise.all(
        paths.map((path) =>
          download(async () => {
            const url = rawUrl(meta, path);
            const response = await fetchWithRetry(url, {}, { fetchImpl: deps.fetchImpl, sleep: deps.sleep });
            if (!response.ok) return undefined;
            const bytes = await readCapped(response, SKILL_FILE_CAP);
            return bytes ? { path, url, bytes } : undefined;
          }),
        ),
      );
      for (const found of files) {
        if (!found) continue;
        const dir = found.path.slice(0, -'/SKILL.md'.length);
        const folder = dir.slice(dir.lastIndexOf('/') + 1).slice(0, 80);
        const file = `${String(index.length + 1).padStart(4, '0')}-${folder}/SKILL.md`;
        writeText(join(out, file), found.bytes);
        index.push({ file, repo: meta.repo, path: dir, license: meta.license ?? 'unknown', url: found.url });
      }
      log(`${meta.repo}: ${index.length} files so far`);
    } catch (error) {
      if (error instanceof GitHubRateLimitError) {
        log(`${error.message}; keeping what was downloaded`);
        break;
      }
      if (!(error instanceof GitHubError)) throw error;
      log(`${repo}: skipped (HTTP ${error.status})`);
    }
  }
  writeText(join(out, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  log(`${index.length} SKILL.md files in ${out}`);
  return index.length > 0 ? 0 : 1;
}

if (isMain(import.meta.url)) runMain(() => main(scriptArgs()));
