import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { extractTopLevelKey, parseSkillOverrides, parseSkillUsage } from '../src';

describe('extractTopLevelKey', () => {
  it('returns the raw text of one top-level value', () => {
    const text = '{"a":{"skillUsage":1},"skillUsage" : {"x":[1,"}"]} ,"z":true}';
    expect(extractTopLevelKey(text, 'skillUsage')).toBe('{"x":[1,"}"]}');
    expect(extractTopLevelKey(text, 'z')).toBe('true');
    expect(extractTopLevelKey(text, 'x')).toBeUndefined();
  });

  it('tolerates a BOM and whitespace, and lets the last duplicate win', () => {
    expect(extractTopLevelKey('\uFEFF \r\n\t{ "k" : -1.5e+3 , "k" : null }\n ', 'k')).toBe('null');
    expect(extractTopLevelKey('{}', 'k')).toBeUndefined();
    expect(extractTopLevelKey(' {  } ', 'k')).toBeUndefined();
    expect(extractTopLevelKey('{"k":"a\\"b\\\\"}', 'k')).toBe('"a\\"b\\\\"');
  });

  it('compares decoded keys', () => {
    expect(extractTopLevelKey('{"skill\\u0055sage":1}', 'skillUsage')).toBe('1');
    expect(extractTopLevelKey('{"a\\"b":2}', 'a"b')).toBe('2');
    expect(extractTopLevelKey('{"bad\\q":2,"k":1}', 'k')).toBe('1');
  });

  it.each([
    '',
    ' ',
    '[]',
    '"x"',
    '{',
    '{"a"',
    '{"a":',
    '{"a":1',
    '{"a":1,',
    '{"a":1,}',
    '{"a" 1}',
    '{a:1}',
    '{"a":01}',
    '{"a":tru}',
    '{"a":1 "b":2}',
    '{"a":1}x',
    '{"a":1}}',
    '{"a',
    '{"a":"',
    '{"a":{',
    '{"a":[}',
    '{"a":{"b":"}',
    '{"a":]}',
    '{"a":}',
  ])('returns undefined for malformed %j', (text) => {
    expect(extractTopLevelKey(text, 'a')).toBeUndefined();
  });

  it('matches JSON.parse on valid JSON', async () => {
    const key = fc.oneof(fc.constantFrom('a', 'b', 'k', '__proto__', 'é"\\\n'), fc.string({ maxLength: 4 }));
    const value = fc.jsonValue({ maxDepth: 3, stringUnit: 'binary' });
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(key, value), { maxLength: 6 }),
        key,
        fc.constantFrom(0, 1, 2, '\t'),
        fc.boolean(),
        (entries, wanted, indent, bom) => {
          // Built by hand so that duplicate keys occur.
          const members = entries.map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v, null, indent)}`);
          const text = `${bom ? '\uFEFF' : ''} {${members.join(',\n')}}\n`;
          const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
          for (const name of [wanted, ...entries.map(([k]) => k)]) {
            const slice = extractTopLevelKey(text, name);
            if (Object.hasOwn(parsed, name)) expect(JSON.parse(slice!)).toEqual(parsed[name]);
            else expect(slice).toBeUndefined();
          }
        },
      ),
      { numRuns: 500 },
    );
  });

  it('matches JSON.parse on fc.json() documents', async () => {
    await fc.assert(
      fc.property(fc.json({ depthSize: 'medium' }), (text) => {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          expect(extractTopLevelKey(text, 'a')).toBeUndefined();
          return;
        }
        for (const [name, v] of Object.entries(parsed)) {
          expect(JSON.parse(extractTopLevelKey(text, name)!)).toEqual(v);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('never throws on arbitrary strings', async () => {
    const unit = fc.constantFrom(
      '{',
      '}',
      '[',
      ']',
      '"',
      '\\',
      ':',
      ',',
      ' ',
      'a',
      '1',
      '-',
      'e',
      '.',
      'true',
      '\uFEFF',
    );
    await fc.assert(
      fc.property(fc.oneof(fc.string({ unit, maxLength: 40 }), fc.string({ unit: 'binary' })), (text) => {
        const slice = extractTopLevelKey(text, 'a');
        expect(slice === undefined || typeof slice === 'string').toBe(true);
      }),
      { numRuns: 3000 },
    );
  });
});

describe('parseSkillUsage', () => {
  it('keeps valid entries and drops invalid ones', () => {
    const raw = JSON.stringify({
      ok: { usageCount: 3, lastUsedAt: 1_766_000_000_000, extra: 'ignored' },
      zero: { usageCount: 0, lastUsedAt: 0 },
      negative: { usageCount: -1, lastUsedAt: 1 },
      fraction: { usageCount: 1.5, lastUsedAt: 1 },
      text: { usageCount: '1', lastUsedAt: 1 },
      noDate: { usageCount: 1 },
      badDate: { usageCount: 1, lastUsedAt: -5 },
      nothing: null,
      number: 4,
    });
    expect([...parseSkillUsage(raw)!]).toEqual([
      ['ok', { usageCount: 3, lastUsedAt: 1_766_000_000_000 }],
      ['zero', { usageCount: 0, lastUsedAt: 0 }],
    ]);
  });

  it('treats hostile names as ordinary keys', () => {
    const usage = parseSkillUsage('{"__proto__":{"usageCount":1,"lastUsedAt":2}}')!;
    expect(usage.get('__proto__')).toEqual({ usageCount: 1, lastUsedAt: 2 });
    expect(({} as Record<string, unknown>).usageCount).toBeUndefined();
  });

  it('returns undefined when there is no object', () => {
    for (const raw of [undefined, '', '{', '[]', 'null', '3']) {
      expect(parseSkillUsage(raw)).toBeUndefined();
      expect(parseSkillOverrides(raw)).toBeUndefined();
    }
  });
});

describe('parseSkillOverrides', () => {
  it('accepts the four documented values only', () => {
    const raw = '{"a":"on","b":"name-only","c":"user-invocable-only","d":"off","e":"ON","f":true}';
    expect([...parseSkillOverrides(raw)!]).toEqual([
      ['a', 'on'],
      ['b', 'name-only'],
      ['c', 'user-invocable-only'],
      ['d', 'off'],
    ]);
  });
});
