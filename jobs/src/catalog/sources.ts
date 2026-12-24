// catalog/sources.yaml and catalog/blocklist.yaml (spec 8.1).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { REPO_ROOT } from '../lib/paths';

export interface Sources {
  repos: { repo: string; role: 'author' | 'aggregator' }[];
  marketplaces: string[];
  searches: string[];
  maxRepos: number;
}

export const SOURCES_FILE = join(REPO_ROOT, 'catalog', 'sources.yaml');
export const BLOCKLIST_FILE = join(REPO_ROOT, 'catalog', 'blocklist.yaml');

const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export function isRepoName(value: unknown): value is string {
  return typeof value === 'string' && REPO_NAME.test(value) && !/\/\.\.?$/.test(value);
}

function repoName(value: unknown, where: string): string {
  if (!isRepoName(value)) throw new Error(`${where}: "${String(value)}" is not an owner/repo name`);
  return value;
}

export function parseSources(text: string): Sources {
  const doc = (parse(text) ?? {}) as {
    repos?: { repo?: unknown; role?: unknown }[];
    marketplaces?: unknown[];
    discovery?: { github_search?: unknown[]; max_repos?: unknown };
  };
  const repos = (doc.repos ?? []).map((entry) => {
    const repo = repoName(entry?.repo, 'sources.yaml');
    if (entry.role !== 'author' && entry.role !== 'aggregator') {
      throw new Error(`sources.yaml: ${repo} needs role "author" or "aggregator"`);
    }
    return { repo, role: entry.role as 'author' | 'aggregator' };
  });
  const maxRepos = doc.discovery?.max_repos ?? 0;
  if (!Number.isInteger(maxRepos) || (maxRepos as number) < 0) {
    throw new Error('sources.yaml: discovery.max_repos must be a non-negative integer');
  }
  return {
    repos,
    marketplaces: (doc.marketplaces ?? []).map((r) => repoName(r, 'sources.yaml marketplaces')),
    searches: (doc.discovery?.github_search ?? []).map(String),
    maxRepos: maxRepos as number,
  };
}

/** Lowercased owner/repo names that must never be listed. A malformed entry fails the run. */
export function parseBlocklist(text: string): Set<string> {
  const doc = (parse(text) ?? {}) as { repos?: { repo?: unknown }[] };
  return new Set((doc.repos ?? []).map((entry) => repoName(entry?.repo, 'blocklist.yaml').toLowerCase()));
}

export function loadSources(file: string = SOURCES_FILE): Sources {
  return parseSources(readFileSync(file, 'utf8'));
}

export function loadBlocklist(file: string = BLOCKLIST_FILE): Set<string> {
  return parseBlocklist(readFileSync(file, 'utf8'));
}
