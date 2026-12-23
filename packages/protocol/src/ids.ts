import { SKILL_ID_REGEX } from './constants';
import { toHex, utf8Encode } from './encoding';
import { type HashFn, sha256, sha256Sync } from './sha256';

export interface SkillIdParts {
  owner: string;
  repo: string;
  path: string;
}

/** Splits a catalog ID (`gh:<owner>/<repo>:<path>`). Returns undefined when the ID is not valid. */
export function parseSkillId(id: unknown): SkillIdParts | undefined {
  if (typeof id !== 'string' || !SKILL_ID_REGEX.test(id)) return undefined;
  const second = id.indexOf(':', 3);
  const slash = id.indexOf('/');
  const owner = id.slice(3, slash);
  const repo = id.slice(slash + 1, second);
  const path = id.slice(second + 1);
  if (repo === '.' || repo === '..') return undefined;
  if (path.startsWith('/') || path.includes('//') || path.split('/').includes('..')) return undefined;
  return { owner, repo, path };
}

export function isValidSkillId(id: unknown): id is string {
  return parseSkillId(id) !== undefined;
}

/** Lowercases one slug segment and replaces anything outside [a-z0-9._-] with "-". */
export function slugSegment(segment: string): string {
  return segment.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

function slugFrom(id: string, digest: Uint8Array): string {
  const parts = parseSkillId(id) as SkillIdParts;
  const segments = parts.path.split('/').filter((s) => s !== '');
  const last = segments[segments.length - 1] as string;
  return `${slugSegment(parts.owner)}/${slugSegment(parts.repo)}/${slugSegment(last)}-${toHex(digest.subarray(0, 3))}`;
}

function assertSkillId(id: string): void {
  if (!isValidSkillId(id)) throw new TypeError('invalid skill id');
}

/** `<owner>/<repo>/<lastPathSegment>-<6 hex of sha256(id)>`. Throws TypeError on an invalid ID. */
export function slugForIdSync(id: string, hash: HashFn = sha256Sync): string {
  assertSkillId(id);
  return slugFrom(id, hash(utf8Encode(id)));
}

export async function slugForId(id: string): Promise<string> {
  assertSkillId(id);
  return slugFrom(id, await sha256(utf8Encode(id)));
}
