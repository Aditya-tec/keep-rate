// Crawl state: ETags, tree listings and parsed files. Losing it only costs extra requests (spec 8.1 step 1).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonIfExists, writeJson } from '../lib/files';
import { REPO_ROOT } from '../lib/paths';
import type { RepoMeta } from './types';

export interface TreeFile {
  path: string;
  sha: string;
  size: number;
}

export interface RepoState {
  etag?: string;
  meta?: RepoMeta;
  treeEtag?: string;
  files?: TreeFile[];
  truncated?: boolean;
}

export interface FileState {
  sha: string;
  /** Sanitised. */
  name: string;
  /** Sanitised, capped. */
  description: string;
  fp: string;
}

/** The sticky canonical choice for one fingerprint (ADR-022). */
export interface CanonicalMemory {
  /** What the last build chose. */
  id: string;
  /** Every ID that has been chosen, the first one first: it gets its place back when it returns. */
  history: string[];
}

export interface CrawlState {
  version: 1;
  /** Cached parse results are only valid for the parser that produced them. */
  parserStamp: string;
  repos: Record<string, RepoState>;
  /** repo, then skill directory. */
  files: Record<string, Record<string, FileState>>;
  /** Keyed by fingerprint. */
  canonical?: Record<string, CanonicalMemory>;
  /** Skill ID to [fingerprint, the day it was first seen with it]. */
  firstSeen?: Record<string, [string, string]>;
}

/** Changes whenever the code that derives names, descriptions or fingerprints changes. */
export function parserStamp(): string {
  const hash = createHash('sha256');
  const sources = [
    ...['frontmatter.ts', 'text.ts', 'sanitize.ts'].map((f) =>
      join(REPO_ROOT, 'packages', 'protocol', 'src', f),
    ),
    join(REPO_ROOT, 'jobs', 'src', 'catalog', 'sanitize.ts'),
  ];
  for (const file of sources) hash.update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  return hash.digest('hex').slice(0, 16);
}

export function emptyState(stamp: string = parserStamp()): CrawlState {
  return { version: 1, parserStamp: stamp, repos: {}, files: {} };
}

export function loadState(file: string, stamp: string = parserStamp()): CrawlState {
  const state = readJsonIfExists<CrawlState>(file);
  if (state?.version !== 1 || !state.repos) return emptyState(stamp);
  if (state.parserStamp !== stamp) return { ...state, parserStamp: stamp, files: {} };
  return { ...state, files: state.files ?? {} };
}

export function saveState(file: string, state: CrawlState): void {
  writeJson(file, state);
}
