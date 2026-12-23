import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseFrontmatter, parseSkillFile, skillDescriptionFallback } from '../src';

const doc = (block: string, body = 'Body.\n') => `---\n${block}---\n${body}`;
const fields = (block: string) => parseFrontmatter(doc(block)).fields;
const codes = (block: string) => parseFrontmatter(doc(block)).warnings.map((w) => w.code);

describe('parseFrontmatter: document handling', () => {
  it('reads the four fields and returns the body', () => {
    const result = parseFrontmatter(
      doc('name: a\ndescription: b\nwhen_to_use: c\ndisable-model-invocation: true\n', 'one\ntwo\n'),
    );
    expect(result).toEqual({
      ok: true,
      fields: { name: 'a', description: 'b', when_to_use: 'c', 'disable-model-invocation': true },
      warnings: [],
      body: 'one\ntwo\n',
    });
  });

  it('accepts an empty block', () => {
    expect(parseFrontmatter('---\n---\nx')).toEqual({ ok: true, fields: {}, warnings: [], body: 'x' });
  });

  it('reports a missing block and keeps the whole text as body', () => {
    for (const text of ['', '# Title\n', ' ---\nname: a\n---\n', '\n---\nname: a\n---\n', '----\n']) {
      const result = parseFrontmatter(text);
      expect(result.ok).toBe(false);
      expect(result.warnings).toEqual([{ code: 'no_frontmatter', line: 1 }]);
      expect(result.body).toBe(text);
    }
  });

  it('reports an unterminated block', () => {
    const result = parseFrontmatter('---\nname: a\n');
    expect(result).toMatchObject({ ok: false, fields: {}, body: 'name: a\n' });
    expect(result.warnings).toEqual([{ code: 'unterminated_frontmatter', line: 1 }]);
  });

  it('only reads the first 64 KiB', () => {
    const head = doc('name: a\n', 'x'.repeat(100_000));
    const result = parseFrontmatter(head);
    expect(result.fields.name).toBe('a');
    expect(result.body.length).toBeLessThan(64 * 1024);
    expect(result.warnings).toEqual([{ code: 'input_truncated', line: 1 }]);
    const late = parseFrontmatter(doc(`x: ${'y'.repeat(70_000)}\nname: a\n`));
    expect(late.ok).toBe(false);
    expect(late.warnings.map((w) => w.code)).toEqual(['input_truncated', 'unterminated_frontmatter']);
  });

  it('gives line numbers in file terms', () => {
    expect(parseFrontmatter(doc('name: a\nnonsense\n')).warnings).toEqual([
      { code: 'invalid_line', line: 3 },
    ]);
  });
});

describe('parseFrontmatter: continuation lines', () => {
  it('ends a plain scalar at a comment', () => {
    expect(fields('description: a\n  b\n  # note\nname: n\n')).toEqual({ description: 'a b', name: 'n' });
    expect(fields('description: a\n  b # note\nname: n\n')).toEqual({ description: 'a b', name: 'n' });
  });

  it('skips blank lines inside an ignored nested value', () => {
    expect(fields('x: &a\n  k: 1\n\n  j: 2\nname: n\n')).toEqual({ name: 'n' });
  });

  it('folds empty lines after an escaped line break like the yaml package', () => {
    expect(fields('name: "a\\\n\n  b"\n').name).toBe('a b');
    expect(fields('name: "a\\\n\n\n  b"\n').name).toBe('a\nb');
  });
});

describe('parseFrontmatter: lenient handling of input that is not valid YAML', () => {
  it('keeps an unquoted value containing ": "', () => {
    expect(fields('description: Use when: the user asks\n').description).toBe('Use when: the user asks');
    expect(codes('description: Use when: the user asks\n')).toEqual(['ambiguous_colon']);
    expect(codes('description: ends with:\n')).toEqual(['ambiguous_colon']);
    expect(codes('description: a\n  continued: here\n')).toEqual(['ambiguous_colon']);
  });

  it('keeps text that starts like a collection or an indicator', () => {
    expect(fields('name: [beta] tool\n').name).toBe('[beta] tool');
    expect(codes('name: [beta] tool\n')).toEqual(['trailing_content']);
    expect(fields('name: [unclosed\n').name).toBe('[unclosed');
    expect(codes('name: {unclosed\n')).toEqual(['unterminated_flow']);
    expect(fields('name: @scope/x\n').name).toBe('@scope/x');
    for (const value of ['@x', '`x`', '%x', '- x']) {
      expect(codes(`name: ${value}\n`)).toEqual(['unsupported_syntax']);
      expect(fields(`name: ${value}\n`).name).toBe(value);
    }
    expect(fields('description: > quoted like markdown\n').description).toBe('> quoted like markdown');
    expect(codes('description: |nonsense\n')).toEqual(['invalid_block_header']);
  });

  it('falls back to the line text for broken quoting and reads the following keys', () => {
    const open = 'name: "never closed\ndescription: d\n';
    expect(fields(open)).toEqual({ name: '"never closed', description: 'd' });
    expect(codes(open)).toEqual(['unterminated_string']);
    expect(fields('name: "a" and "b"\n').name).toBe('"a" and "b"');
    expect(codes('name: "a" and "b"\n')).toEqual(['trailing_content']);
    expect(codes('name: "a"# glued comment\n')).toEqual(['trailing_content']);
    for (const block of ["name: 'x\n", 'name: "x\\\n', 'name: "x\\\n\n', 'name: "x\n\n']) {
      expect(codes(block)).toContain('unterminated_string');
    }
  });

  it('keeps invalid escapes literally', () => {
    for (const bad of ['\\q', '\\x4', '\\uZZZZ', '\\U00110000', '\\x']) {
      expect(fields(`name: "a${bad}z"\n`).name).toBe(`a${bad}z`);
      expect(codes(`name: "a${bad}z"\n`)).toEqual(['invalid_escape']);
    }
    expect(fields('name: "\\constructor"\n').name).toBe('\\constructor');
  });

  it('never evaluates tags, anchors or aliases', () => {
    for (const value of ['!!str x', '&a x', '*a', '!custom\n  nested: 1']) {
      const block = `description: ${value}\nname: n\n`;
      expect(fields(block)).toEqual({ name: 'n' });
      expect(codes(block)).toEqual(['unsupported_syntax']);
    }
  });

  it('reports lines that are not "key: value"', () => {
    for (const line of [
      'just text',
      'name:glued',
      '"unterminated key',
      '"k"x: 1',
      ': no key',
      '[a]: 1',
      'a #b: c',
    ]) {
      expect(codes(`${line}\n`)).toEqual(['invalid_line']);
    }
  });

  it('lets the last duplicate win', () => {
    expect(fields('name: a\nname: b\n').name).toBe('b');
    expect(codes('name: a\nname: b\n')).toEqual(['duplicate_key']);
    expect(fields('name: a\nname: [x]\n')).toEqual({});
    expect(fields('disable-model-invocation: true\ndisable-model-invocation: maybe\n')).toEqual({});
  });
});

describe('parseFrontmatter: values that are not strings', () => {
  it('omits collections, nulls and nested maps', () => {
    for (const block of [
      'name: [a, b]\n',
      'name: {a: b}\n',
      'name: ~\n',
      'name: NULL\n',
      'name:\n',
      'name:\n# only a comment\n',
      'name:\n  nested: x\n',
      'name:\n  - x\n  - y\n',
      'name:\n- x\n- y\n',
      'name:\n  [a]\n',
      'name: # nothing\n',
    ]) {
      expect(fields(block)).toEqual({});
    }
    expect(fields('name:\n\ndescription: d\n')).toEqual({ description: 'd' });
  });

  it('reads booleans only from plain true / false', () => {
    const read = (value: string) =>
      fields(`disable-model-invocation: ${value}\n`)['disable-model-invocation'];
    expect([read('true'), read('TRUE'), read('false'), read('False')]).toEqual([true, true, false, false]);
    for (const value of ['yes', '"true"', '|\n  true', '[true]']) {
      expect(read(value)).toBeUndefined();
      expect(codes(`disable-model-invocation: ${value}\n`)).toEqual(['not_boolean']);
    }
    expect(codes('disable-model-invocation:\n')).toEqual([]);
  });

  it('handles flow collections with escapes across lines', () => {
    expect(fields('x: ["a\\"]", \'b]\',\n  [c]] # ok\nname: n\n')).toEqual({ name: 'n' });
  });
});

describe('parseFrontmatter: robustness', () => {
  const unit = fc.constantFrom(
    ...['-', '---', '\n', ' ', '  ', ':', ': ', '"', "'", '|', '>', '+', '2', '#', '[', ']', '{', '}', ','],
    ...['&', '*', '!', '\\', '\r', '\t', 'a', 'name', 'description', '\uFEFF', 'x41', '\u0000', '🚀'],
  );

  it('never throws', () => {
    return fc.assert(
      fc.property(fc.oneof(fc.string({ unit, maxLength: 80 }), fc.string({ unit: 'binary' })), (text) => {
        for (const input of [text, `---\n${text}\n---\n${text}`, `---\nname: ${text}`]) {
          const result = parseFrontmatter(input);
          for (const value of Object.values(result.fields))
            expect(['string', 'boolean']).toContain(typeof value);
          parseSkillFile(input, 'folder');
        }
      }),
      { numRuns: 3000 },
    );
  });

  it.each([
    `name: a${' '.repeat(60_000)}b\n`,
    `name: ${' #'.repeat(30_000)}\n`,
    `name: "${'\\'.repeat(60_000)}\n`,
    `${' '.repeat(60_000)}name: a\n`,
    'k: "\n'.repeat(3000),
    `name: ${'['.repeat(60_000)}\n`,
    `name:\n${'  x\n'.repeat(10_000)}`,
  ])('stays fast on pathological input %#', (block) => {
    const start = performance.now();
    parseFrontmatter(doc(block));
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('name and description fallbacks', () => {
  it('uses the first non-empty body line', () => {
    expect(skillDescriptionFallback('\n  \n  # Title  \nmore')).toBe('# Title');
    expect(skillDescriptionFallback('\n \n')).toBe('');
  });

  it('parseSkillFile applies the spec 4.3 rules', () => {
    expect(parseSkillFile('no frontmatter here\nmore', 'folder')).toEqual({
      name: 'folder',
      description: 'no frontmatter here',
      whenToUse: '',
      disableModelInvocation: false,
      hasFrontmatter: false,
      warnings: [{ code: 'no_frontmatter', line: 1 }],
    });
    expect(parseSkillFile(doc('name: ""\ndescription: ""\n', '\nFallback.\n'), 'dir')).toMatchObject({
      name: 'dir',
      description: 'Fallback.',
      hasFrontmatter: true,
    });
    const full = doc('name: n\ndescription: |\n  d\nwhen_to_use: >\n  w\ndisable-model-invocation: true\n');
    expect(parseSkillFile(full, 'dir')).toMatchObject({
      name: 'n',
      description: 'd',
      whenToUse: 'w',
      disableModelInvocation: true,
    });
  });
});
