import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ARCHETYPE_KEYS,
  ARCHETYPES,
  archetypeFor,
  BANDS,
  bandRangeLabel,
  DESCRIPTION_CAP,
  isArchetypeKey,
  isBand,
  lockKey,
  namesShardPath,
  pluginKey,
  reachablePairs,
  skillsShardPath,
  skillsShardPathSync,
  tokensEstimate,
  wilson,
} from '../src';
import * as constants from '../src/constants';

describe('constants', () => {
  it('match spec 4.1', () => {
    expect({ ...constants }).toMatchObject({
      PROTOCOL_VERSION: 1,
      WINDOW_DAYS: 30,
      MIN_SKILL_AGE_DAYS: 14,
      MIN_ACTIVE_DAYS: 5,
      MIN_OBSERVED_DAYS: 14,
      PUBLISH_MIN_N: 25,
      PUBLISH_MIN_NETS: 10,
      PROGRESS_MIN_N: 5,
      DISTRIBUTION_MIN_TOTAL: 200,
      PROBATION_DAYS: 2,
      RETENTION_DAYS: 120,
      MAX_PAYLOAD_BYTES: 32768,
      MAX_SKILLS_IN_PAYLOAD: 400,
      POW_DEFAULT_BITS: 22,
      SUBMIT_THROTTLE_MINUTES: 10,
      RECEIPT_MAX_ITEMS: 60,
      BADGE_MIN_N: 5,
      FOUNDING_MAX: 1000,
      DESCRIPTION_CAP: 1536,
      SCHEMA_VERSION: 1,
      PAYLOAD_VERSION: 1,
      RECEIPT_VERSION: 1,
    });
  });
});

describe('wilson', () => {
  it('handles n = 0 and known values', () => {
    expect(wilson(0, 0)).toEqual({ lower: 0, upper: 1, p: 0 });
    expect(wilson(1, -1)).toEqual({ lower: 0, upper: 1, p: 0 });
    const half = wilson(50, 100);
    expect(half.p).toBe(0.5);
    expect(half.lower).toBeCloseTo(0.4038, 4);
    expect(half.upper).toBeCloseTo(0.5962, 4);
    expect(wilson(5, 5).upper).toBe(1);
    expect(wilson(0, 5).lower).toBe(0);
    expect(wilson(9, 5).p).toBe(1);
    expect(wilson(-1, 5).p).toBe(0);
  });

  it('keeps 0 <= lower <= p <= upper <= 1', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.nat(1_000_000), (n, k) => {
        const { lower, upper, p } = wilson(k % (n + 1), n);
        expect(lower).toBeGreaterThanOrEqual(0);
        expect(lower).toBeLessThanOrEqual(p);
        expect(p).toBeLessThanOrEqual(upper);
        expect(upper).toBeLessThanOrEqual(1);
      }),
      { numRuns: 1000 },
    );
  });

  it('narrows as n grows for a fixed p', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.nat(1000),
        fc.integer({ min: 2, max: 50 }),
        (n, k, factor) => {
          const keepers = k % (n + 1);
          const small = wilson(keepers, n);
          const large = wilson(keepers * factor, n * factor);
          expect(large.upper - large.lower).toBeLessThan(small.upper - small.lower);
        },
      ),
    );
  });
});

describe('archetypes', () => {
  const of = (installed: number, eligible: number, used: number) => {
    const { key, band } = archetypeFor({ installed, eligible, used });
    return `${key} ${band}`;
  };

  it('applies the rules of spec 4.11 in order', () => {
    expect(of(40, 2, 2)).toBe('fresh na');
    expect(of(40, 30, 0)).toBe('ghost r0');
    expect(of(5, 5, 3)).toBe('minimalist r6');
    expect(of(20, 20, 10)).toBe('power r5');
    expect(of(6, 5, 3)).toBe('curator r6');
    expect(of(19, 10, 7)).toBe('curator r7');
    expect(of(15, 9, 2)).toBe('hoarder r2');
    expect(of(34, 28, 6)).toBe('hoarder r2');
    expect(of(15, 8, 2)).toBe('collector r2');
    expect(of(14, 14, 1)).toBe('collector r0');
    expect(of(19, 19, 10)).toBe('collector r5');
    expect(of(10, 10, 10)).toBe('curator r9');
    expect(archetypeFor({ installed: 34, eligible: 28, used: 6 }).label).toBe('The Skill Hoarder');
  });

  it('tolerates inconsistent numbers', () => {
    expect(of(-1, 5, 5)).toBe('fresh na');
    expect(of(4, 100, 100)).toBe('minimalist r9');
    expect(of(Number.NaN, 3, 1)).toBe('fresh na');
    expect(of(10.9, 10, 99)).toBe('curator r9');
  });

  it('has exactly these reachable pairs', () => {
    expect(reachablePairs().map((p) => `${p.key} ${p.band}`)).toEqual([
      'fresh na',
      'ghost r0',
      'minimalist r6',
      'minimalist r7',
      'minimalist r8',
      'minimalist r9',
      'power r5',
      'power r6',
      'power r7',
      'power r8',
      'power r9',
      'curator r6',
      'curator r7',
      'curator r8',
      'curator r9',
      'hoarder r0',
      'hoarder r1',
      'hoarder r2',
      'collector r0',
      'collector r1',
      'collector r2',
      'collector r3',
      'collector r4',
      'collector r5',
    ]);
    expect(reachablePairs()).toBe(reachablePairs());
  });

  it('never returns a pair outside the reachable set, even for large numbers', async () => {
    const reachable = new Set(reachablePairs().map((p) => `${p.key} ${p.band}`));
    await fc.assert(
      fc.property(fc.nat(10_000), fc.nat(10_000), fc.nat(10_000), (installed, a, b) => {
        const eligible = a % (installed + 1);
        expect(reachable.has(of(installed, eligible, b % (eligible + 1)))).toBe(true);
      }),
      { numRuns: 3000 },
    );
  });

  it('labels keys and bands', () => {
    expect(ARCHETYPE_KEYS).toHaveLength(7);
    expect(ARCHETYPES.ghost).toBe('The Ghost Town');
    expect(isArchetypeKey('power')).toBe(true);
    expect(isArchetypeKey('constructor')).toBe(false);
    expect(isArchetypeKey(1)).toBe(false);
    expect(BANDS.every(isBand)).toBe(true);
    expect(isBand('r10')).toBe(false);
    expect([bandRangeLabel('na'), bandRangeLabel('r2'), bandRangeLabel('r9')]).toEqual([
      undefined,
      '20–29%',
      '90–100%',
    ]);
  });
});

describe('tokensEstimate', () => {
  const base = { name: 'abcd', description: 'x'.repeat(100) };

  it('follows spec 4.12', () => {
    expect(tokensEstimate(base)).toBe(Math.ceil((4 + 100 + 24) / 4));
    expect(tokensEstimate({ ...base, whenToUse: 'y'.repeat(10) })).toBe(Math.ceil((4 + 111 + 24) / 4));
    expect(tokensEstimate({ ...base, whenToUse: '', override: 'on' })).toBe(32);
    expect(tokensEstimate({ name: 'abcd', description: 'x'.repeat(5000) })).toBe(
      Math.ceil((4 + DESCRIPTION_CAP + 24) / 4),
    );
  });

  it('counts hidden skills as free and name-only skills by name', () => {
    expect(tokensEstimate({ ...base, disableModelInvocation: true })).toBe(0);
    expect(tokensEstimate({ ...base, override: 'user-invocable-only' })).toBe(0);
    expect(tokensEstimate({ ...base, override: 'off' })).toBe(0);
    expect(tokensEstimate({ ...base, override: 'name-only' })).toBe(7);
  });
});

describe('public data keys', () => {
  it('builds plugin and lock keys with a lowercased repo', () => {
    expect(pluginKey('Owner/Repo', 'Plug', 'Skill')).toBe('owner/repo|Plug|Skill');
    expect(lockKey('Owner/Repo', 'Skill')).toBe('owner/repo|Skill');
  });

  it('shards names by fp8 and skills by sha256(id)', async () => {
    expect(namesShardPath('9f2c1a0b7d3e4f51')).toBe('names/9f.json');
    const expected = `skills/${createHash('sha256').update('gh:a/b:c').digest('hex').slice(0, 2)}.json`;
    expect(await skillsShardPath('gh:a/b:c')).toBe(expected);
    expect(skillsShardPathSync('gh:a/b:c')).toBe(expected);
  });
});
