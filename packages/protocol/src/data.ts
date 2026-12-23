// Shapes and key formats of the public data files (spec 4.5), shared by jobs (writers) and CLI/web.
import { toHex, utf8Encode } from './encoding';
import { type HashFn, sha256, sha256Sync } from './sha256';

export interface CatalogEntry {
  id: string;
  /** Display name, sanitised, at most 64 characters. */
  n: string;
  /** 32-hex fingerprint. */
  fp: string;
  /** owner/repo */
  r: string;
  /** path of the skill directory */
  p: string;
  /** plugin key */
  pl?: string;
  /** stars */
  st: number;
  /** SPDX licence id */
  lic?: string;
}

export interface Catalog {
  schema: 1;
  generatedAt: string;
  entries: CatalogEntry[];
  /** pluginKey() to id */
  plugins: Record<string, string>;
  /** lockKey() to id */
  locks: Record<string, string>;
}

export interface RemoteConfig {
  schema: 1;
  submissionsPaused: boolean;
  powBits: number;
  minClientVersion: string;
  message: string | null;
}

/** names/<2-hex>.json: fp8 to display name. */
export type NamesShard = Record<string, string>;

export function pluginKey(marketplaceRepo: string, plugin: string, skill: string): string {
  return `${marketplaceRepo.toLowerCase()}|${plugin}|${skill}`;
}

export function lockKey(repo: string, skillName: string): string {
  return `${repo.toLowerCase()}|${skillName}`;
}

/** Sharded by the first byte of fp8. */
export function namesShardPath(fp8: string): string {
  return `names/${fp8.slice(0, 2)}.json`;
}

function skillsPath(digest: Uint8Array): string {
  return `skills/${toHex(digest.subarray(0, 1))}.json`;
}

/** Sharded by the first byte of SHA-256(id). */
export async function skillsShardPath(id: string): Promise<string> {
  return skillsPath(await sha256(utf8Encode(id)));
}

export function skillsShardPathSync(id: string, hash: HashFn = sha256Sync): string {
  return skillsPath(hash(utf8Encode(id)));
}
