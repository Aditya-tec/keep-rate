import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { sanitizeMessage, sanitizeName } from '../src';

// Code points that must never reach a terminal, listed independently of the implementation.
const FORBIDDEN: [number, number][] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x061c, 0x061c],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2060],
  [0x2066, 0x2069],
  [0x2028, 0x2029],
  [0xd800, 0xdfff],
  [0xfeff, 0xfeff],
  [0x115f, 0x1160],
  [0x3164, 0x3164],
];
const isForbidden = (cp: number) => FORBIDDEN.some(([from, to]) => cp >= from && cp <= to);

const hostile = fc.string({
  unit: fc.oneof(
    fc.constantFrom(
      '\x1b',
      '[',
      ']',
      ';',
      '31',
      'm',
      '\x07',
      '\\',
      'P',
      '_',
      '\x9b',
      '\x9d',
      '\x90',
      '\x9c',
      ' ',
      'a',
    ),
    fc.constantFrom('\u202e', '\u2066', '\u200b', '\u200d', '\ufeff', '\u061c', '\u3164', '\ud800', '🚀'),
    // Combining marks, including pairs that compose with each other or with a letter, and Hangul jamo.
    fc.constantFrom(
      '\u0301',
      '\u0316',
      '\u093f',
      '\u094d',
      '\u0e48',
      '\u09c7',
      '\u09be',
      '\u1100',
      '\u1161',
      'e',
    ),
    fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }),
  ),
  maxLength: 150,
});

describe('sanitizeName', () => {
  it('removes whole escape sequences', () => {
    expect(sanitizeName('\x1b[31;1mred\x1b[0m')).toBe('red');
    expect(sanitizeName('\x9b2Jclear')).toBe('clear');
    expect(sanitizeName('a\x1b]0;title\x07b')).toBe('ab');
    expect(sanitizeName('a\x1b]8;;http://evil.invalid\x1b\\link\x1b]8;;\x1b\\b')).toBe('alinkb');
    expect(sanitizeName('a\x9d0;title\x9cb')).toBe('ab');
    expect(sanitizeName('a\x1bPdcs payload\x1b\\b\x1b_apc\x9c c')).toBe('ab c');
    expect(sanitizeName('a\x1bcreset\x1b(Bx')).toBe('aresetx');
    expect(sanitizeName('a\x1b]unterminated title')).toBe('a');
    expect(sanitizeName('a\x1b]x\x1b[31mb')).toBe('ab');
    expect(sanitizeName('a\x1bPx\x1b[31mb')).toBe('ab');
    expect(sanitizeName('end\x1b')).toBe('end');
  });

  it('strips controls, bidi and zero-width characters', () => {
    expect(sanitizeName('a\u0000b\nc\td\u007fe\u0085f')).toBe('abcdef');
    expect(sanitizeName('x\u202egnp.exe\u2066y\u200bz\ufeff\u200e')).toBe('xgnp.exeyz');
  });

  it('replaces other unprintable characters with "?"', () => {
    expect(sanitizeName('a\u00a0b\u2028c\ue000d\u0378')).toBe('a?b?c?d?');
    expect(sanitizeName('Cafe\u0301 中文 №1 + $ 🚀')).toBe('Café 中文 №1 + $ 🚀');
  });

  it('keeps the combining marks scripts need', () => {
    // Devanagari (virama and vowel signs), Thai (vowel plus tone mark), Tamil, and d with an acute.
    for (const name of ['हिन्दी कौशल', 'ที่นี่', 'தமிழ்', 'd\u0301']) {
      expect(sanitizeName(name)).toBe(name);
    }
  });

  it('cuts stacked marks to two and drops leading ones', () => {
    expect(sanitizeName('z\u0300\u0301\u0302\u0303\u0304x\u0327')).toBe('z\u0300\u0301x\u0327');
    expect(sanitizeName('a\u0e48\u0e48\u0e48b\u20dd\u20dd\u20dd')).toBe('a\u0e48\u0e48b\u20dd\u20dd');
    expect(sanitizeName('\u0301\u0302abc')).toBe('abc');
    expect(sanitizeName('\u200b\u0301')).toBe('');
  });

  it('truncates to 64 code points', () => {
    expect(Array.from(sanitizeName('🚀'.repeat(100)))).toHaveLength(64);
    expect(sanitizeName('x'.repeat(65))).toBe('x'.repeat(64));
  });

  it('never emits a forbidden code point', async () => {
    await fc.assert(
      fc.property(hostile, (input) => {
        const out = sanitizeName(input);
        const points = Array.from(out, (ch) => ch.codePointAt(0)!);
        expect(points.filter(isForbidden)).toEqual([]);
        expect(points.length).toBeLessThanOrEqual(64);
        expect(out).toMatch(/^[\p{L}\p{M}\p{N}\p{P}\p{S} ]*$/u);
        expect(out).not.toMatch(/^\p{M}|\p{M}{3}/u);
        expect(sanitizeName(out)).toBe(out);
      }),
      { numRuns: 3000 },
    );
  });

  it('stays fast on long hostile input', () => {
    const start = performance.now();
    for (const unit of ['\x1b]a', '\x9d', '\x1bPa', '\x90', '\x1b[1;', '\x1b ']) {
      sanitizeName(`${unit.repeat(50_000)}\x1bx`);
    }
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('sanitizeMessage', () => {
  it('keeps printable ASCII, at most 200 characters', () => {
    expect(sanitizeMessage('\x1b[31mPaused\x1b[0m until 5\u202e pm — é 🚀\n')).toBe(
      'Paused until 5 pm ? ? ?',
    );
    expect(sanitizeMessage('m'.repeat(300))).toHaveLength(200);
  });

  it('only ever returns printable ASCII', async () => {
    await fc.assert(
      fc.property(hostile, (input) => {
        expect(sanitizeMessage(input)).toMatch(/^[\x20-\x7e]{0,200}$/);
      }),
      { numRuns: 1000 },
    );
  });
});
