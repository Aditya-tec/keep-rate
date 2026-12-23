import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { parseFrontmatter } from '../src';

const corpus = fileURLToPath(new URL('./fixtures/frontmatter-corpus/', import.meta.url));
const files = readdirSync(corpus)
  .filter((file) => file.endsWith('.md'))
  .sort();

/** The block between the delimiters, every line newline-terminated (as it is in the file). */
function blockOf(markdown: string): string {
  const lines = markdown.split('\n');
  const close = lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line));
  return `${lines.slice(1, close).join('\n')}\n`;
}

function asText(value: unknown): string | undefined {
  if (value === null || value === undefined || typeof value === 'object') return undefined;
  return String(value);
}

function fromYaml(block: string) {
  const doc = (parse(block) ?? {}) as Record<string, unknown>;
  return {
    name: asText(doc.name),
    description: asText(doc.description),
    when_to_use: asText(doc.when_to_use),
    disabled: doc['disable-model-invocation'] === true,
  };
}

function fromUs(markdown: string) {
  const { ok, fields } = parseFrontmatter(markdown);
  expect(ok).toBe(true);
  return {
    name: fields.name,
    description: fields.description,
    when_to_use: fields.when_to_use,
    disabled: fields['disable-model-invocation'] === true,
  };
}

describe('differential: synthetic corpus vs the yaml package', () => {
  it('has about 40 files', () => {
    expect(files.length).toBeGreaterThanOrEqual(40);
  });

  // .gitattributes forces LF, so the CRLF / CR / BOM variants are derived here.
  const variants: [string, (text: string) => string][] = [
    ['LF', (text) => text],
    ['CRLF', (text) => text.replaceAll('\n', '\r\n')],
    ['CR', (text) => text.replaceAll('\n', '\r')],
    ['BOM + CRLF', (text) => `\uFEFF${text.replaceAll('\n', '\r\n')}`],
  ];

  describe.each(variants)('%s', (_name, transform) => {
    it.each(files)('%s', (file) => {
      const markdown = readFileSync(join(corpus, file), 'utf8').replaceAll('\r\n', '\n');
      expect(fromUs(transform(markdown))).toEqual(fromYaml(blockOf(markdown)));
    });
  });
});

describe('differential: values serialised by yaml in every scalar style', () => {
  const unit = fc.constantFrom(
    ...['a', 'b', 'Z', 'word', ' ', ' ', ' ', '  ', '\n', '\t', ':', ': ', '#', ' #', '-', '- ', '"', "'"],
    ...[
      '|',
      '>',
      '[',
      ']',
      '{',
      '}',
      '&',
      '*',
      '!',
      '%',
      '@',
      '`',
      '\\',
      ',',
      '?',
      'é',
      '中',
      '🚀',
      '0',
      '.',
      '~',
    ],
    ...['\u0001', '\u00a0', '\u2028'],
  );
  const value = fc.string({ unit, maxLength: 60 });
  const styles = ['PLAIN', 'QUOTE_DOUBLE', 'QUOTE_SINGLE', 'BLOCK_LITERAL', 'BLOCK_FOLDED'] as const;

  it('reads what yaml reads', async () => {
    await fc.assert(
      fc.property(
        value,
        value,
        value,
        fc.boolean(),
        fc.constantFrom(...styles),
        fc.integer({ min: 8, max: 80 }),
        (name, description, whenToUse, disabled, style, lineWidth) => {
          const block = stringify(
            { name, description, when_to_use: whenToUse, 'disable-model-invocation': disabled },
            { defaultStringType: style, defaultKeyType: 'PLAIN', lineWidth, minContentWidth: 0 },
          );
          let expected: ReturnType<typeof fromYaml>;
          try {
            expected = fromYaml(block);
          } catch {
            return; // yaml cannot re-read its own output: nothing to compare against
          }
          expect(fromUs(`---\n${block}---\nbody\n`)).toEqual(expected);
        },
      ),
      { numRuns: Number(process.env.KR_FUZZ_RUNS ?? 3000) },
    );
  });
});
