// The `skills` column (ADR-023): one array `[id, u, c, e, m]` per skill instead of an object, which is about
// a third smaller. The jobs' aggregation SQL reads these positions ($[0] to $[3]), so change both together.
import type { Flag, MatchMethod, PayloadSkill, UseCountBucket } from '@keeprate/protocol';

/** Storage codes of the match method `m`. Stored rows depend on them: only ever add new ones. */
export const METHOD_CODES: Readonly<Record<MatchMethod, number>> = { fp: 0, lock: 1, plugin: 2 };

const METHODS = Object.fromEntries(
  Object.entries(METHOD_CODES).map(([method, code]) => [code, method as MatchMethod]),
);

export type PackedSkill = [id: string, u: Flag, c: UseCountBucket, e: Flag, m: number];

/** The column value for validated skills. */
export function packSkills(skills: readonly PayloadSkill[]): string {
  return JSON.stringify(skills.map(({ id, u, c, e, m }): PackedSkill => [id, u, c, e, METHOD_CODES[m]]));
}

/** The public shape again, as `GET /v1/snapshot` returns it. */
export function unpackSkills(column: string): PayloadSkill[] {
  return (JSON.parse(column) as PackedSkill[]).map(([id, u, c, e, code]) => ({
    id,
    u,
    c,
    e,
    m: METHODS[code] as MatchMethod,
  }));
}
