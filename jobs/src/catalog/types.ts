import { join } from 'node:path';
import { JOBS_DIR } from '../lib/paths';

/** Output directory of `catalog` and `catalog:fetch-live` (docs/CONTRACTS.md). */
export const CATALOG_OUT_DIR = join(JOBS_DIR, 'out', 'catalog');
/** Persisted crawl state (ETags, tree SHAs, parsed files); an Actions cache in CI. */
export const CRAWL_STATE_FILE = join(JOBS_DIR, '.cache', 'crawl-state.json');

export const CATALOG_JSON = 'catalog.json';
export const CATALOG_BLOOM = 'catalog-ids.bloom';
export const CATALOG_DETAILS = 'catalog-details.json';
export const CRAWL_REPORT = 'crawl-report.json';

/** catalog-details.json: a build input for skill pages, never served under /data/v1/. */
export interface CatalogDetails {
  schema: 1;
  generatedAt: string;
  /** Keyed by catalog ID. `description` is sanitised, at most 300 characters; render it as text only. */
  entries: Record<string, { description?: string; license?: string }>;
}

/** `author` repositories are preferred as canonical; `aggregator` ones only ever contribute aliases. */
export type RepoRole = 'author' | 'aggregator' | 'other';

export interface RepoMeta {
  /** owner/repo, lowercased. */
  repo: string;
  stars: number;
  /** ISO 8601. */
  createdAt: string;
  license?: string;
  defaultBranch: string;
  fork: boolean;
}

/** One SKILL.md that passed every check. */
export interface FoundSkill {
  id: string;
  /** owner/repo, lowercased. */
  repo: string;
  /** Skill directory inside the repository. */
  path: string;
  /** Frontmatter name (else folder name), as the CLI would derive it. */
  name: string;
  folder: string;
  fp: string;
  /** Sanitised, at most 300 characters. */
  description: string;
  /** Git blob SHA of SKILL.md, from the tree listing. */
  sha?: string;
  /** "YYYY-MM-DD" the crawler first saw this folder with this fingerprint. */
  firstSeen?: string;
}

export interface CrawledRepo {
  /** The listed name of a repository that has since been renamed. */
  formerName?: string;
  meta: RepoMeta;
  role: RepoRole;
  /** Named in sources.yaml. */
  listed?: boolean;
  /** Home of a listed marketplace, or a plugin source one of them names. */
  marketplace?: boolean;
  skills: FoundSkill[];
}

/** A skill as installed from a marketplace plugin: the parts of its `pluginKey`, and the copy it is. */
export interface PluginRef {
  marketplace: string;
  plugin: string;
  skill: string;
  skillId: string;
  /** The plugin name comes from the plugin's own plugin.json, not from the marketplace entry. */
  byManifest?: boolean;
}
