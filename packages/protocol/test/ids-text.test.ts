import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  capCombiningMarks,
  fingerprint,
  fingerprintSync,
  fp8,
  isValidSkillId,
  norm,
  parseSkillFile,
  parseSkillId,
  SKILL_ID_REGEX,
  sanitizeName,
  slugForId,
  slugForIdSync,
  slugSegment,
} from '../src';

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('skill ids', () => {
  it('uses the exact regex of spec 4.2', () => {
    expect(SKILL_ID_REGEX.source.replaceAll('\\/', '/')).toBe(
      '^gh:[a-z0-9](?:[a-z0-9-]{0,38})/[a-z0-9._-]{1,100}:[A-Za-z0-9._/-]{1,200}$',
    );
  });

  it.each([
    'gh:anthropics/skills:skills/frontend-design',
    'gh:a/b:c',
    'gh:o-1/r_e.po:Path/With.Dots/..hidden/x..y',
  ])('accepts %s', (id) => {
    expect(isValidSkillId(id)).toBe(true);
  });

  it.each([
    'gh:Owner/repo:p',
    'gh:owner/Repo:p',
    'gh:-owner/repo:p',
    'gh:owner/repo:',
    'gh:owner/repo',
    'gh:owner/.:p',
    'gh:owner/..:p',
    'gh:owner/repo:..',
    'gh:owner/repo:a/../b',
    'gh:owner/repo:/a',
    'gh:owner/repo:a//b',
    'gh:owner/repo:a b',
    'gh:owner/repo:a\n',
    'gh:owner/repo:a:b',
    'npm:owner/repo:a',
    '',
  ])('rejects %j', (id) => {
    expect(isValidSkillId(id)).toBe(false);
    expect(parseSkillId(id)).toBeUndefined();
  });

  it('rejects non-strings', () => {
    for (const value of [undefined, null, 1, {}, ['gh:a/b:c']]) expect(isValidSkillId(value)).toBe(false);
  });

  it('splits into parts', () => {
    expect(parseSkillId('gh:o/r:a/b')).toEqual({ owner: 'o', repo: 'r', path: 'a/b' });
  });
});

describe('slugs', () => {
  it('is owner/repo/last-segment plus 6 hex of sha256(id)', async () => {
    const id = 'gh:anthropics/skills:skills/Frontend-Design';
    const expected = `anthropics/skills/frontend-design-${sha(id).slice(0, 6)}`;
    expect(await slugForId(id)).toBe(expected);
    expect(slugForIdSync(id)).toBe(expected);
    expect(slugForIdSync(id, (d) => createHash('sha256').update(d).digest())).toBe(expected);
  });

  it('ignores a trailing slash when picking the last segment', () => {
    expect(slugForIdSync('gh:o/r:a/b/')).toMatch(/^o\/r\/b-[0-9a-f]{6}$/);
  });

  it('only uses [a-z0-9._/-]', async () => {
    expect(slugSegment('A b!ç')).toBe('a-b--');
    await fc.assert(
      fc.property(fc.stringMatching(/^gh:[a-z0-9]{1,8}\/[a-z0-9._-]{1,8}:[A-Za-z0-9._/-]{1,30}$/), (id) => {
        fc.pre(isValidSkillId(id));
        const slug = slugForIdSync(id);
        expect(slug).toMatch(/^[a-z0-9._/-]+$/);
        expect(slug.split('/')).not.toContain('..');
      }),
    );
  });

  it('throws on an invalid id', async () => {
    expect(() => slugForIdSync('gh:o/r:../x')).toThrow(TypeError);
    await expect(slugForId('nope')).rejects.toThrow(TypeError);
  });
});

describe('text normalisation and fingerprint', () => {
  it('applies NFC, line endings, BOM, trim, whitespace collapse and lowercase', () => {
    expect(norm('\uFEFF  Cafe\u0301\r\n\t WORLD \r ')).toBe('café world');
    expect(norm('a\uFEFFb')).toBe('a b');
  });

  it('is SHA-256("kr-fp-v1\\n" + norm(name) + "\\n" + norm(description))[0..16]', async () => {
    const expected = sha('kr-fp-v1\nmy skill\ndoes things').slice(0, 32);
    expect(await fingerprint(' My  Skill', 'Does\nthings ')).toBe(expected);
    expect(fingerprintSync(' My  Skill', 'Does\nthings ')).toBe(expected);
    expect(fp8(expected)).toBe(expected.slice(0, 16));
  });

  it('sync and async agree', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.string(), async (name, description) => {
        const value = fingerprintSync(name, description);
        expect(value).toMatch(/^[0-9a-f]{32}$/);
        expect(await fingerprint(name, description)).toBe(value);
      }),
    );
  });
});

describe('runs of combining marks (ADR-023)', () => {
  // Two canonical classes, in the order NFC has to swap: the quadratic case.
  const reorder = (n: number) => '\u0301'.repeat(n / 2) + '\u0316'.repeat(n / 2);

  it('are capped at 30, and shorter text is untouched', () => {
    const thirty = `a${'\u0316'.repeat(30)}b${'\u093f'.repeat(30)}`;
    expect(capCombiningMarks(thirty)).toBe(thirty);
    expect(capCombiningMarks(`a${'\u0316'.repeat(31)}b${'\u0316'.repeat(90)}c`)).toBe(
      `a${'\u0316'.repeat(30)}b${'\u0316'.repeat(30)}c`,
    );
    // Only pathological text normalises (and so fingerprints) differently than plain NFC would.
    expect(norm(thirty)).toBe(thirty.normalize('NFC').toLowerCase());
    expect(norm(`x${'\u0316'.repeat(31)}`)).toBe(`x${'\u0316'.repeat(30)}`);
  });

  it('cannot stall parsing, sanitising or fingerprinting a 64K-mark SKILL.md', () => {
    const file = `---\nname: a${reorder(32_000)}\ndescription: b${reorder(32_000)}\n---\n`;
    const start = performance.now();
    const meta = parseSkillFile(file, 'folder');
    const shown = sanitizeName(meta.name);
    sanitizeName(meta.description);
    const fp = fingerprintSync(meta.name, meta.description);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(Array.from(shown).length).toBeLessThanOrEqual(3);
    expect(fp).toMatch(/^[0-9a-f]{32}$/);
  });

  it('are capped after invisible characters are stripped, so they cannot be smuggled past', () => {
    const joined = `a${`${'\u0301'.repeat(30)}\u200b${'\u0316'.repeat(30)}\u200b`.repeat(1000)}`;
    const start = performance.now();
    sanitizeName(joined);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
