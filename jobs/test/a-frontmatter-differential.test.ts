// Differential test of spec 4.4 / 13.2: the protocol parser must agree with the `yaml` package on real
// public SKILL.md files. Runs only when FRONTMATTER_CORPUS_DIR names a directory, for example one made by
// `pnpm --filter @keeprate/jobs exec tsx src/catalog/corpus.ts --out <dir>`.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseSkillFile, skillDescriptionFallback } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const corpus = process.env.FRONTMATTER_CORPUS_DIR;

interface Expected {
  name: string;
  description: string;
  whenToUse: string;
  disableModelInvocation: boolean;
}

/** What the four fields should be according to `yaml`; undefined when there is no block it can parse. */
function withYaml(markdown: string, folder: string): Expected | undefined {
  const lines = markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const delimiter = (line: string) => line.trimEnd() === '---';
  if (!delimiter(lines[0] ?? '')) return undefined;
  const close = lines.findIndex((line, i) => i > 0 && delimiter(line));
  if (close < 0) return undefined;
  const block = lines.slice(1, close).join('\n');
  let typed: unknown;
  let strings: Record<string, unknown>;
  try {
    typed = parse(block, { logLevel: 'silent' });
    // Failsafe keeps every scalar as written, so "version: 1.0" stays "1.0".
    strings = (parse(block, { schema: 'failsafe', logLevel: 'silent' }) ?? {}) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (typed !== null && (typeof typed !== 'object' || Array.isArray(typed))) return undefined;
  const fields = (typed ?? {}) as Record<string, unknown>;
  const text = (key: string): string => {
    if (fields[key] === null || typeof fields[key] === 'object') return '';
    const value = strings[key];
    return typeof value === 'string' ? value.trim() : '';
  };
  return {
    name: text('name') || folder,
    description: text('description') || skillDescriptionFallback(lines.slice(close + 1).join('\n')),
    whenToUse: text('when_to_use'),
    disableModelInvocation: fields['disable-model-invocation'] === true,
  };
}

function skillFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

describe.skipIf(!corpus)('frontmatter differential on the public corpus', () => {
  it('agrees with yaml wherever yaml parses the frontmatter', () => {
    const files = skillFiles(corpus as string);
    expect(files.length).toBeGreaterThan(0);
    let compared = 0;
    const mismatches: string[] = [];
    for (const file of files) {
      const markdown = readFileSync(file, 'utf8');
      // corpus.ts names each folder "<number>-<skill folder>".
      const folder = basename(dirname(file)).replace(/^\d+-/, '');
      const expected = withYaml(markdown, folder);
      if (!expected) continue;
      compared++;
      const actual = parseSkillFile(markdown, folder);
      for (const key of Object.keys(expected) as (keyof Expected)[]) {
        if (actual[key] !== expected[key]) {
          const show = (value: unknown) => JSON.stringify(value).slice(0, 120);
          mismatches.push(`${file} ${key}: parser ${show(actual[key])} yaml ${show(expected[key])}`);
        }
      }
    }
    console.log(
      `frontmatter differential: ${compared} of ${files.length} files compared, ${mismatches.length} differences`,
    );
    expect(mismatches).toEqual([]);
  });
});
