import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  bucketActive,
  bucketObserved,
  bucketUnmatched,
  bucketUseCount,
  buildPayload,
  canonicalPayloadJson,
  compareVersions,
  isClientId,
  MAX_PAYLOAD_BYTES,
  type PayloadInput,
  type PayloadSkillInput,
  type PayloadV1,
  parseClientId,
  payloadHash,
  payloadHashSync,
  payloadJsonSchema,
  sha256Sync,
  skillsSignature,
  toHex,
  utf8Encode,
  validatePayload,
} from '../src';

const example = (): PayloadV1 => ({
  v: 1,
  client: 'cli/1.0.0',
  window: 30,
  observed: 30,
  active: 10,
  sources: 15,
  totals: { installed: 34, eligible: 28, used: 6 },
  unmatched: 10,
  skills: [
    { id: 'gh:anthropics/skills:skills/frontend-design', u: 1, c: 3, e: 1, m: 'plugin' },
    { id: 'gh:example/repo:skills/pdf-wizard', u: 0, c: 0, e: 1, m: 'fp' },
  ],
});

describe('validatePayload', () => {
  it('accepts the spec example and returns a canonical copy', () => {
    const input = example();
    const result = validatePayload(input, { clientHeader: 'cli/1.0.0' });
    expect(result).toEqual({ ok: true, value: input });
    expect(result.ok && result.value).not.toBe(input);
  });

  const mutations: [string, (p: any) => unknown, string, string][] = [
    ['not an object', () => null, '$', 'type'],
    ['array', () => [], '$', 'type'],
    ['string', () => 'x', '$', 'type'],
    ['unknown key', (p) => ({ ...p, secretKey: 'kr1_zzz' }), '$', 'unknown_key'],
    [
      '__proto__ key',
      // A literal "__proto__" key: only parsing text can create one.
      (p) => JSON.parse(JSON.stringify(p).replace(/^\{/, '{"__proto__":1,')),
      '$',
      'unknown_key',
    ],
    ['missing key', ({ active, ...p }) => p, 'active', 'missing'],
    ['bad version', (p) => ({ ...p, v: 2 }), 'v', 'value'],
    ['version type', (p) => ({ ...p, v: '1' }), 'v', 'type'],
    ['client type', (p) => ({ ...p, client: 1 }), 'client', 'type'],
    ['client pattern', (p) => ({ ...p, client: 'curl/1.0.0' }), 'client', 'pattern'],
    ['client too long', (p) => ({ ...p, client: `cli/1.0.${'1'.repeat(40)}` }), 'client', 'pattern'],
    ['window', (p) => ({ ...p, window: 7 }), 'window', 'value'],
    ['observed', (p) => ({ ...p, observed: 15 }), 'observed', 'value'],
    ['active', (p) => ({ ...p, active: 2 }), 'active', 'value'],
    ['sources type', (p) => ({ ...p, sources: 1.5 }), 'sources', 'type'],
    ['sources range', (p) => ({ ...p, sources: 16 }), 'sources', 'range'],
    ['totals type', (p) => ({ ...p, totals: 3 }), 'totals', 'type'],
    ['totals unknown', (p) => ({ ...p, totals: { ...p.totals, x: 1 } }), 'totals', 'unknown_key'],
    ['totals missing', (p) => ({ ...p, totals: { installed: 1, eligible: 1 } }), 'totals.used', 'missing'],
    [
      'total too big',
      (p) => ({ ...p, totals: { ...p.totals, installed: 1000 } }),
      'totals.installed',
      'range',
    ],
    ['total negative', (p) => ({ ...p, totals: { ...p.totals, used: -1 } }), 'totals.used', 'range'],
    [
      'eligible > installed',
      (p) => ({ ...p, totals: { installed: 1, eligible: 2, used: 1 } }),
      'totals.eligible',
      'invariant',
    ],
    [
      'used > eligible',
      (p) => ({ ...p, totals: { installed: 3, eligible: 2, used: 3 } }),
      'totals.used',
      'invariant',
    ],
    [
      'sum(u) > used',
      (p) => ({ ...p, totals: { installed: 3, eligible: 2, used: 0 } }),
      'totals.used',
      'invariant',
    ],
    ['unmatched', (p) => ({ ...p, unmatched: 3 }), 'unmatched', 'value'],
    ['skills type', (p) => ({ ...p, skills: {} }), 'skills', 'type'],
    ['too many skills', (p) => ({ ...p, skills: Array(401).fill(p.skills[0]) }), 'skills', 'too_many'],
    ['skill type', (p) => ({ ...p, skills: [1] }), 'skills[0]', 'type'],
    ['sparse skills', (p) => ({ ...p, skills: Array(1) }), 'skills[0]', 'type'],
    ['skill unknown', (p) => ({ ...p, skills: [{ ...p.skills[0], name: 'x' }] }), 'skills[0]', 'unknown_key'],
    ['id type', (p) => ({ ...p, skills: [{ ...p.skills[0], id: 1 }] }), 'skills[0].id', 'type'],
    [
      'id pattern',
      (p) => ({ ...p, skills: [{ ...p.skills[0], id: 'gh:a/b:..' }] }),
      'skills[0].id',
      'pattern',
    ],
    ['duplicate id', (p) => ({ ...p, skills: [p.skills[1], p.skills[1]] }), 'skills[1].id', 'duplicate'],
    ['u', (p) => ({ ...p, skills: [{ ...p.skills[0], u: 2 }] }), 'skills[0].u', 'value'],
    ['c', (p) => ({ ...p, skills: [{ ...p.skills[0], c: 5 }] }), 'skills[0].c', 'value'],
    ['e', (p) => ({ ...p, skills: [{ ...p.skills[0], e: true }] }), 'skills[0].e', 'type'],
    ['m', (p) => ({ ...p, skills: [{ ...p.skills[0], m: 'fuzzy' }] }), 'skills[0].m', 'value'],
    [
      'throwing getter',
      (p) =>
        Object.defineProperty({ ...p }, 'v', {
          enumerable: true,
          get: () => {
            throw new Error('x');
          },
        }),
      '$',
      'type',
    ],
  ];

  it.each(mutations)('rejects %s', (_name, mutate, path, code) => {
    expect(validatePayload(mutate(example()))).toEqual({ ok: false, path, code });
  });

  it('checks the client header when given', () => {
    for (const clientHeader of ['cli/1.0.1', '', null]) {
      expect(validatePayload(example(), { clientHeader })).toEqual({
        ok: false,
        path: 'client',
        code: 'client_mismatch',
      });
    }
    expect(validatePayload(example(), { clientHeader: undefined }).ok).toBe(true);
  });

  it('never echoes input values and never throws', async () => {
    const marker = 'CANARY-zzqj';
    await fc.assert(
      fc.property(fc.anything(), (value) => {
        for (const input of [value, { ...example(), [marker]: value }, { ...example(), client: marker }]) {
          const result = validatePayload(input);
          if (!result.ok) expect(JSON.stringify(result)).not.toContain(marker);
        }
      }),
      { numRuns: 1000 },
    );
  });
});

describe('buckets', () => {
  it('matches the table in spec 4.8', () => {
    expect([0, 6, 6.9, 7, 13, 14, 29, 30, 400].map(bucketObserved)).toEqual([0, 0, 0, 7, 7, 14, 14, 30, 30]);
    expect([0, 1, 4, 5, 9, 10, 19, 20, 99].map(bucketActive)).toEqual([0, 1, 1, 5, 5, 10, 10, 20, 20]);
    expect([0, 1, 4, 5, 9, 10, 19, 20, 99].map(bucketUnmatched)).toEqual([0, 1, 1, 5, 5, 10, 10, 20, 20]);
    expect([0, 1, 2, 3, 9, 10, 29, 30, 1e9].map(bucketUseCount)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it('puts unusable input in the lowest bucket', () => {
    for (const fn of [bucketObserved, bucketActive, bucketUnmatched, bucketUseCount]) {
      expect([fn(Number.NaN), fn(-5)]).toEqual([0, 0]);
    }
  });

  it('is monotonic', async () => {
    const n = fc.oneof(fc.integer({ min: -5, max: 100 }), fc.double({ noNaN: true }));
    await fc.assert(
      fc.property(n, n, (a, b) => {
        const [low, high] = a <= b ? [a, b] : [b, a];
        for (const fn of [bucketObserved, bucketActive, bucketUnmatched, bucketUseCount]) {
          expect(fn(low)).toBeLessThanOrEqual(fn(high));
        }
      }),
    );
  });
});

const count = fc.oneof(fc.integer({ min: -5, max: 1500 }), fc.constantFrom(Number.NaN, 2.5, Infinity));

const skillInput = (path: fc.Arbitrary<string>): fc.Arbitrary<PayloadSkillInput> =>
  fc.record({
    id: fc.oneof(
      path.map((p) => `gh:owner/repo:${p}`),
      fc.constantFrom('private-skill', 'gh:a/b:..'),
    ),
    used: fc.boolean(),
    uses: fc.nat(100),
    eligible: fc.boolean(),
    method: fc.constantFrom('plugin' as const, 'lock' as const, 'fp' as const),
  });

const inputArbitrary = (skills: fc.Arbitrary<PayloadSkillInput[]>): fc.Arbitrary<PayloadInput> =>
  fc.record({
    client: fc.constantFrom('cli/1.0.0', 'web/12.3.45'),
    observedDays: count,
    activeDays: count,
    sources: count,
    totals: fc.record({ installed: count, eligible: count, used: count }),
    unmatched: count,
    skills,
  });

function expectValid(payload: PayloadV1) {
  expect(validatePayload(payload, { clientHeader: payload.client })).toEqual({ ok: true, value: payload });
  const { installed, eligible, used } = payload.totals;
  expect(used).toBeLessThanOrEqual(eligible);
  expect(eligible).toBeLessThanOrEqual(installed);
  expect(payload.skills.filter((s) => s.u === 1 && s.e === 1).length).toBeLessThanOrEqual(used);
  expect(utf8Encode(canonicalPayloadJson(payload)).length).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
}

describe('buildPayload', () => {
  it('always produces a payload that satisfies the invariants', async () => {
    const skills = fc.array(skillInput(fc.stringMatching(/^[a-z]{1,2}$/)), { maxLength: 60 });
    await fc.assert(
      fc.property(inputArbitrary(skills), (input) => {
        const payload = buildPayload(input);
        expectValid(payload);
        // No string other than client, m values and catalog IDs.
        const strings: string[] = [];
        JSON.stringify(payload, (_key, value) => {
          if (typeof value === 'string') strings.push(value);
          return value;
        });
        for (const s of strings) expect(s).toMatch(/^(cli\/|web\/|gh:|plugin$|lock$|fp$)/);
      }),
      { numRuns: 500 },
    );
  });

  const base: PayloadInput = {
    client: 'cli/1.0.0',
    observedDays: 30,
    activeDays: 12,
    sources: 3,
    totals: { installed: 10, eligible: 8, used: 2 },
    unmatched: 2,
    skills: [],
  };
  const skill = (path: string, extra: Partial<PayloadSkillInput> = {}): PayloadSkillInput => ({
    id: `gh:owner/repo:${path}`,
    used: false,
    uses: 0,
    eligible: true,
    method: 'fp',
    ...extra,
  });

  it('sorts, drops invalid IDs and merges duplicates', () => {
    const payload = buildPayload({
      ...base,
      skills: [
        skill('b', { uses: 1, used: true, eligible: false, method: 'lock' }),
        skill('a'),
        { ...skill('x'), id: 'my private skill' },
        skill('b', { uses: 40, method: 'plugin' }),
      ],
    });
    expect(payload.skills).toEqual([
      { id: 'gh:owner/repo:a', u: 0, c: 0, e: 1, m: 'fp' },
      { id: 'gh:owner/repo:b', u: 1, c: 4, e: 1, m: 'plugin' },
    ]);
    expect(payload).toMatchObject({ observed: 30, active: 10, unmatched: 1, sources: 3 });
  });

  it('clamps totals and raises them to cover the skill list', () => {
    const used = ['a', 'b', 'c'].map((p) => skill(p, { used: true }));
    const payload = buildPayload({ ...base, totals: { installed: 1, eligible: 9, used: 0 }, skills: used });
    expect(payload.totals).toEqual({ installed: 3, eligible: 3, used: 3 });
    const big = buildPayload({
      ...base,
      totals: { installed: 5000, eligible: 4000, used: 3000 },
      sources: 99,
    });
    expect(big.totals).toEqual({ installed: 999, eligible: 999, used: 999 });
    expect(big.sources).toBe(15);
  });

  it('caps at 400 skills, dropping ineligible first and never looking at usage', () => {
    const many = Array.from({ length: 450 }, (_, i) =>
      skill(`s${String(i).padStart(3, '0')}`, { eligible: i >= 100, used: i % 2 === 0, uses: i % 40 }),
    );
    const payload = buildPayload({ ...base, skills: many });
    expectValid(payload);
    expect(payload.skills).toHaveLength(400);
    expect(payload.skills.filter((s) => s.e === 1)).toHaveLength(350);
    const flipped = buildPayload({ ...base, skills: many.map((s) => ({ ...s, used: !s.used })) });
    expect(flipped.skills.map((s) => s.id)).toEqual(payload.skills.map((s) => s.id));
  });

  it('stays within 32 KiB with long IDs', () => {
    const long = Array.from({ length: 400 }, (_, i) => skill(`${'d'.repeat(180)}${i}`));
    const payload = buildPayload({ ...base, skills: long });
    expectValid(payload);
    expect(payload.skills.length).toBeLessThan(400);
    const size = utf8Encode(canonicalPayloadJson(payload)).length;
    expect(size).toBeGreaterThan(MAX_PAYLOAD_BYTES - 300);
  });

  it('rejects a bad client id', () => {
    expect(() => buildPayload({ ...base, client: 'keeprate 1.0' })).toThrow(TypeError);
  });
});

describe('canonical form and hashes', () => {
  it('has a fixed key order whatever the object order', () => {
    const shuffled = JSON.parse(
      '{"skills":[{"m":"fp","e":1,"c":0,"u":0,"id":"gh:a/b:c"}],"unmatched":0,"totals":{"used":0,"eligible":1,"installed":1},"sources":1,"active":1,"observed":7,"window":30,"client":"cli/1.0.0","v":1}',
    ) as PayloadV1;
    const canonical =
      '{"v":1,"client":"cli/1.0.0","window":30,"observed":7,"active":1,"sources":1,"totals":{"installed":1,"eligible":1,"used":0},"unmatched":0,"skills":[{"id":"gh:a/b:c","u":0,"c":0,"e":1,"m":"fp"}]}';
    expect(canonicalPayloadJson(shuffled)).toBe(canonical);
    const validated = validatePayload(shuffled);
    expect(validated.ok && JSON.stringify(validated.value)).toBe(canonical);
  });

  it('hashes the canonical bytes', async () => {
    const expected = toHex(sha256Sync(utf8Encode(canonicalPayloadJson(example()))));
    expect(await payloadHash(example())).toBe(expected);
    expect(payloadHashSync(example())).toBe(expected);
  });

  it('signs a skill set independent of order', async () => {
    const signature = await skillsSignature(['gh:b/b:b', 'gh:a/a:a']);
    expect(signature).toBe(toHex(sha256Sync(utf8Encode('gh:a/a:a\ngh:b/b:b'))).slice(0, 16));
    expect(await skillsSignature(new Set(['gh:a/a:a', 'gh:b/b:b']))).toBe(signature);
  });
});

describe('client ids and versions', () => {
  it('parses client ids', () => {
    expect(parseClientId('cli/1.2.3')).toEqual({ kind: 'cli', version: '1.2.3' });
    expect(parseClientId('web/10.0.0')).toEqual({ kind: 'web', version: '10.0.0' });
    expect(parseClientId('cli/1.2')).toBeUndefined();
    expect(isClientId(null)).toBe(false);
  });

  it('compares versions numerically', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0', '1.0.0')).toBeUndefined();
    expect(compareVersions('1.0.0', 'latest')).toBeUndefined();
  });
});

// Just enough JSON Schema to check the contract file against the validator.
function accepts(schema: any, value: any): boolean {
  if ('const' in schema) return value === schema.const;
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === 'integer')
    return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum;
  if (schema.type === 'string') {
    return (
      typeof value === 'string' &&
      value.length <= (schema.maxLength ?? Infinity) &&
      new RegExp(schema.pattern).test(value)
    );
  }
  if (schema.type === 'array') {
    return (
      Array.isArray(value) && value.length <= schema.maxItems && value.every((v) => accepts(schema.items, v))
    );
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    schema.required.every((k: string) => Object.hasOwn(value, k)) &&
    Object.entries(value).every(
      ([k, v]) => Object.hasOwn(schema.properties, k) && accepts(schema.properties[k], v),
    )
  );
}

describe('contract: payload JSON schema', () => {
  const golden = JSON.parse(readFileSync(new URL('./golden/payload.schema.json', import.meta.url), 'utf8'));

  it('equals the golden copy (changing it needs a PAYLOAD_VERSION bump)', () => {
    expect(payloadJsonSchema()).toEqual(golden);
  });

  it('accepts what the builder produces and rejects what only shape can reject', async () => {
    const skills = fc.array(skillInput(fc.stringMatching(/^[a-z]{1,3}$/)), { maxLength: 20 });
    await fc.assert(
      fc.property(inputArbitrary(skills), (input) => {
        expect(accepts(golden, buildPayload(input))).toBe(true);
      }),
    );
    expect(accepts(golden, example())).toBe(true);
    for (const bad of [
      { ...example(), extra: 1 },
      { ...example(), window: 14 },
      { ...example(), sources: 99 },
      { ...example(), skills: [{ ...example().skills[0], id: 'x' }] },
    ]) {
      expect(accepts(golden, bad)).toBe(false);
      expect(validatePayload(bad).ok).toBe(false);
    }
  });
});
