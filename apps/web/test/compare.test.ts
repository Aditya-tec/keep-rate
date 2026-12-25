// "Compare with a friend": what the form and the address may put into a comparison.
import { encodeReceipt, parseShareQuery } from '@keeprate/protocol';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compareUrl, fromFields, fromReceiptLink, parseVersus, setupView } from '../src/lib/compare';

const SITE = 'https://site.example';
const PAIR = { key: 'hoarder', band: 'r2' } as const;
const FIRST = { i: 34, e: 28, u: 6, t: 2100, f: 137 };

describe('vs= in the address', () => {
  it('takes four whole numbers, clamped like the first setup', () => {
    expect(parseVersus('12,10,8,300')).toEqual({ i: 12, e: 10, u: 8, t: 300 });
    expect(parseVersus('5,50,9,1')).toEqual({ i: 5, e: 5, u: 5, t: 1 });
    expect(parseVersus('999999999,999999999,1,999999999')).toEqual({ i: 9999, e: 9999, u: 1, t: 10_000_000 });
  });

  it.each([
    null,
    '',
    '1',
    '1,2,3',
    '1,2,3,4,5',
    '1,2,3,',
    '-1,1,1,1',
    '1.5,1,1,1',
    '1e3,1,1,1',
    '0x10,1,1,1',
    ' 1,1,1,1',
    '١,1,1,1',
    '<script>alert(1)</script>,1,1,1',
    'javascript:alert(1)',
    '1&i=9,1,1,1',
    `${'9'.repeat(21)},1,1,1`,
    `1,1,1,1${'0'.repeat(100_000)}`,
  ])('rejects %j', (value) => {
    expect(parseVersus(value)).toBeUndefined();
  });
});

describe('a pasted receipt link', () => {
  const fragment = encodeReceipt({ v: 1, w: 30, i: 34, e: 28, u: 6, t: 2100, a: 'hoarder', f: 3, s: [] });
  const totals = { ok: true, numbers: { i: 34, e: 28, u: 6, t: 2100 } };

  it('gives its four totals, from the whole link or the part after #', () => {
    for (const text of [`${SITE}/r/#${fragment}`, `  #${fragment}\n`, fragment]) {
      expect(fromReceiptLink(text)).toEqual(totals);
    }
  });

  it('refuses anything else, and says so', () => {
    for (const text of [
      'hello',
      `${SITE}/r/`,
      `${SITE}/r/#${fragment.slice(0, 20)}`,
      'javascript:alert(1)',
    ]) {
      expect(fromReceiptLink(text)).toEqual({ ok: false, message: expect.stringContaining('whole receipt') });
    }
    expect(fromReceiptLink('#2.abc')).toEqual({
      ok: false,
      message: expect.stringContaining('newer version'),
    });
    expect(fromReceiptLink('x'.repeat(200_000)).ok).toBe(false);
  });
});

describe('typed numbers', () => {
  const typed = (installed: string, used: string, eligible = '', tokens = '') =>
    fromFields({ installed, used, eligible, tokens });

  it('needs installed and used; the rest is optional', () => {
    expect(typed('12', '8')).toEqual({ ok: true, numbers: { i: 12, e: 12, u: 8, t: 0 } });
    expect(typed(' 12 ', '8', '10', '300')).toEqual({ ok: true, numbers: { i: 12, e: 10, u: 8, t: 300 } });
    expect(typed('', '').ok).toBe(false);
  });

  it.each([
    ['12', ''],
    ['-1', '0'],
    ['1.5', '1'],
    ['10000', '1'],
    ['abc', '1'],
    ['12', '13'],
    ['12', '8', '13'],
    ['12', '8', '7'],
    ['12', '8', 'x'],
    ['12', '8', '10', '10000001'],
  ])('rejects %j', (...fields) => {
    const [installed = '', used = '', eligible = '', tokens = ''] = fields;
    expect(typed(installed, used, eligible, tokens)).toEqual({ ok: false, message: expect.any(String) });
  });
});

describe('the comparison', () => {
  it('works out the archetype and keep rate locally', () => {
    expect(setupView({ i: 34, e: 28, u: 6, t: 2100 })).toEqual({
      archetype: 'The Skill Hoarder',
      keep: '21%',
      rows: [
        ['Skills installed', '34'],
        ['Used in the last 30 days', '6'],
        ['Tokens per turn on unused', '≈2,100'],
      ],
    });
    expect(setupView({ i: 2, e: 0, u: 0, t: 0 })).toMatchObject({ archetype: 'The Fresh Start', keep: '—' });
    // Tokens left empty, with unused skills: unknown, not zero.
    expect(setupView({ i: 9, e: 9, u: 3, t: 0 }).rows[2]?.[1]).toBe('—');
    expect(setupView({ i: 9, e: 9, u: 9, t: 0 }).rows[2]?.[1]).toBe('≈0');
  });

  it('links with integers only, keeping the page and so its preview image', async () => {
    expect(compareUrl(SITE, PAIR, FIRST, { i: 12, e: 10, u: 8, t: 300 })).toBe(
      `${SITE}/c/hoarder/r2/?i=34&e=28&u=6&t=2100&f=137&vs=12,10,8,300`,
    );
    const numbers = fc
      .record({ i: fc.integer({ min: 0, max: 9999 }), t: fc.integer({ min: 0, max: 10_000_000 }) })
      .chain(({ i, t }) =>
        fc
          .integer({ min: 0, max: i })
          .chain((e) => fc.integer({ min: 0, max: e }).map((u) => ({ i, e, u, t }))),
      );
    await fc.assert(
      fc.property(numbers, numbers, (first, second) => {
        const url = new URL(compareUrl(SITE, PAIR, first, second));
        expect(url.search).toMatch(/^\?i=\d+&e=\d+&u=\d+&t=\d+&vs=\d+,\d+,\d+,\d+$/);
        expect(parseShareQuery(url.searchParams)).toEqual(first);
        expect(parseVersus(url.searchParams.get('vs'))).toEqual(second);
      }),
    );
  });
});
