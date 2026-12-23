// Spec 4.4: a small, dependency-free reader for SKILL.md frontmatter. It understands the block-mapping
// subset of YAML that skill files use and extracts four fields. It never evaluates tags, anchors or
// aliases, never recurses into nested collections and never throws.
//
// Where the input is not valid YAML (an unquoted "Use when: x" is common) it stays lenient, keeps the
// text of the line and records a warning.
import { FRONTMATTER_MAX_CHARS } from './constants';

export interface FrontmatterFields {
  name?: string;
  description?: string;
  when_to_use?: string;
  'disable-model-invocation'?: boolean;
}

export type FrontmatterWarningCode =
  | 'ambiguous_colon'
  | 'duplicate_key'
  | 'input_truncated'
  | 'invalid_block_header'
  | 'invalid_escape'
  | 'invalid_line'
  | 'no_frontmatter'
  | 'not_boolean'
  | 'trailing_content'
  | 'unsupported_syntax'
  | 'unterminated_flow'
  | 'unterminated_frontmatter'
  | 'unterminated_string';

/** `line` is 1-based within the file. Warnings never contain input text. */
export interface FrontmatterWarning {
  code: FrontmatterWarningCode;
  line: number;
}

export interface FrontmatterResult {
  /** True when a complete `---` block was found and read. */
  ok: boolean;
  fields: FrontmatterFields;
  warnings: FrontmatterWarning[];
  /** The text after the closing delimiter, line endings normalised to "\n". */
  body: string;
}

export interface SkillFileMeta {
  name: string;
  description: string;
  whenToUse: string;
  disableModelInvocation: boolean;
  hasFrontmatter: boolean;
  warnings: FrontmatterWarning[];
}

/** 'string' = quoted or block scalar, 'plain' = unquoted scalar, 'other' = anything that is not a string. */
type Kind = 'string' | 'plain' | 'other' | 'empty';

interface Value {
  kind: Kind;
  text: string;
  /** Index of the first line that does not belong to this value. */
  next: number;
}

interface Context {
  lines: string[];
  warn: (code: FrontmatterWarningCode, index: number) => void;
}

const ESCAPES: Record<string, string> = {
  '0': '\0',
  a: '\x07',
  b: '\b',
  t: '\t',
  '\t': '\t',
  n: '\n',
  v: '\v',
  f: '\f',
  r: '\r',
  e: '\x1b',
  ' ': ' ',
  '"': '"',
  '/': '/',
  '\\': '\\',
  N: '\x85',
  _: '\xa0',
  L: '\u2028',
  P: '\u2029',
};
const HEX_ESCAPES: Record<string, number> = { x: 2, u: 4, U: 8 };

// YAML white space is only space and tab; String.prototype.trim would remove too much.
function isWhite(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

function skipWhite(line: string, from: number): number {
  let i = from;
  while (isWhite(line[i])) i++;
  return i;
}

// Loops rather than regexes: /[ \t]+$/ is quadratic on long runs of white space.
function trimEndWhite(text: string): string {
  let end = text.length;
  while (end > 0 && isWhite(text[end - 1])) end--;
  return text.slice(0, end);
}

function trimWhite(text: string): string {
  return trimEndWhite(text.slice(skipWhite(text, 0)));
}

function indentOf(line: string): number {
  let i = 0;
  while (line[i] === ' ') i++;
  return i;
}

function isBlank(line: string): boolean {
  return skipWhite(line, 0) === line.length;
}

function isSequenceItem(content: string): boolean {
  return content[0] === '-' && (content.length === 1 || isWhite(content[1]));
}

/** Cuts a trailing comment: "#" at the start or after white space. */
function stripComment(text: string): { text: string; commented: boolean } {
  for (let at = text.indexOf('#'); at >= 0; at = text.indexOf('#', at + 1)) {
    if (at === 0 || isWhite(text[at - 1])) return { text: trimEndWhite(text.slice(0, at)), commented: true };
  }
  return { text: trimEndWhite(text), commented: false };
}

function isCommentOrEmpty(rest: string): boolean {
  const at = skipWhite(rest, 0);
  return at === rest.length || (rest[at] === '#' && at > 0);
}

/** Recognises "key:" or "key: value" (the colon must be followed by white space or end of line). */
function splitKey(content: string): { key: string; rest: string } | undefined {
  const first = content[0];
  if (first === '"' || first === "'") {
    const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*:(?![^ \t])/.exec(content);
    if (!quoted) return undefined;
    return { key: (quoted[1] as string).slice(1, -1), rest: content.slice(quoted[0].length) };
  }
  if (first === '[' || first === '{' || first === '#') return undefined;
  for (let at = content.indexOf(':'); at >= 0; at = content.indexOf(':', at + 1)) {
    if (at + 1 < content.length && !isWhite(content[at + 1])) continue;
    const key = trimEndWhite(content.slice(0, at));
    if (key === '' || stripComment(key).commented) return undefined;
    return { key, rest: content.slice(at + 1) };
  }
  return undefined;
}

/** Index of the first line at or after `from` that is indented no deeper than `indent` and not blank. */
function skipNested(lines: string[], from: number, indent: number, sequenceAtIndent: boolean): number {
  let i = from;
  for (; i < lines.length; i++) {
    const line = lines[i] as string;
    if (isBlank(line)) continue;
    const depth = indentOf(line);
    if (depth > indent) continue;
    if (sequenceAtIndent && depth === indent && isSequenceItem(line.slice(depth))) continue;
    break;
  }
  return i;
}

function decodeEscape(line: string, at: number): { text: string; length: number } | undefined {
  const letter = line[at + 1] as string;
  if (Object.hasOwn(ESCAPES, letter)) return { text: ESCAPES[letter] as string, length: 2 };
  if (!Object.hasOwn(HEX_ESCAPES, letter)) return undefined;
  const digits = HEX_ESCAPES[letter] as number;
  const hex = line.slice(at + 2, at + 2 + digits);
  if (hex.length !== digits || !/^[0-9a-fA-F]+$/.test(hex)) return undefined;
  const code = Number.parseInt(hex, 16);
  if (code > 0x10ffff) return undefined;
  return { text: String.fromCodePoint(code), length: digits + 2 };
}

interface Quoted {
  value: string;
  /** Line holding the closing quote, and the text after it. */
  end: number;
  rest: string;
}

/** Reads a single- or double-quoted flow scalar, applying YAML line folding. */
function readQuoted(context: Context, start: number, column: number): Quoted | undefined {
  const { lines } = context;
  let index = start;
  let line = lines[index] as string;
  const quote = line[column] as string;
  let at = column + 1;
  let out = '';
  let pending = ''; // literal white space, dropped if a line break follows

  // Moves to the next line with content, returning how many empty lines were skipped.
  const nextLine = (): number | undefined => {
    let empty = 0;
    for (;;) {
      index++;
      if (index >= lines.length) return undefined;
      line = lines[index] as string;
      at = skipWhite(line, 0);
      if (at < line.length) return empty;
      empty++;
    }
  };

  for (;;) {
    if (at >= line.length) {
      pending = '';
      const empty = nextLine();
      if (empty === undefined) return undefined;
      out += empty > 0 ? '\n'.repeat(empty) : ' ';
      continue;
    }
    const ch = line[at] as string;
    if (ch === quote) {
      if (quote === "'" && line[at + 1] === "'") {
        out += `${pending}'`;
        pending = '';
        at += 2;
        continue;
      }
      return { value: out + pending, end: index, rest: line.slice(at + 1) };
    }
    if (ch === '\\' && quote === '"') {
      if (at + 1 === line.length) {
        // Escaped line break: join without a space, keeping the white space before the backslash.
        out += pending;
        pending = '';
        const empty = nextLine();
        if (empty === undefined) return undefined;
        // Empty lines after it fold as in the `yaml` package: one gives a space, k give k-1 newlines.
        if (empty > 0) out += empty === 1 ? ' ' : '\n'.repeat(empty - 1);
        continue;
      }
      const escaped = decodeEscape(line, at);
      if (!escaped) context.warn('invalid_escape', index);
      out += pending + (escaped ? escaped.text : ch);
      pending = '';
      at += escaped ? escaped.length : 1;
      continue;
    }
    if (isWhite(ch)) pending += ch;
    else {
      out += pending + ch;
      pending = '';
    }
    at++;
  }
}

/** Finds the end of a [..] or {..} collection. Its content is never interpreted. */
function readFlow(lines: string[], start: number, column: number): { end: number; rest: string } | undefined {
  let depth = 0;
  let quote = '';
  let previous = '';
  for (let index = start; index < lines.length; index++) {
    const line = lines[index] as string;
    for (let at = index === start ? column : 0; at < line.length; at++) {
      const ch = line[at] as string;
      if (quote !== '') {
        if (ch === '\\' && quote === '"') at++;
        else if (ch === quote) quote = '';
        continue;
      }
      if (isWhite(ch)) continue;
      // A quote only opens a string at the start of an entry ("[don't]" is plain text).
      if ((ch === '"' || ch === "'") && '[{,:'.includes(previous)) quote = ch;
      else if (ch === '[' || ch === '{') depth++;
      else if (ch === ']' || ch === '}') {
        depth--;
        if (depth === 0) return { end: index, rest: line.slice(at + 1) };
      }
      previous = ch;
    }
  }
  return undefined;
}

const BLOCK_HEADER = /^[|>](?:([1-9])([+-])?|([+-])([1-9])?)?(?:[ \t]+(?:#.*)?)?$/;

function fold(lines: string[]): string {
  let out = '';
  let empty = 0;
  let started = false;
  let previousIndented = false;
  for (const line of lines) {
    if (line === '') {
      empty++;
      continue;
    }
    const indented = isWhite(line[0]);
    if (!started) out += '\n'.repeat(empty);
    else if (previousIndented || indented) out += '\n'.repeat(empty + 1);
    else out += empty > 0 ? '\n'.repeat(empty) : ' ';
    out += line;
    empty = 0;
    started = true;
    previousIndented = indented;
  }
  return out;
}

/** Reads a "|" or ">" block scalar whose header is on line `start`. */
function readBlock(lines: string[], start: number, header: RegExpExecArray, parentIndent: number): Value {
  const folded = header[0].startsWith('>');
  const explicit = Number(header[1] ?? header[4] ?? 0);
  const chomp = header[2] ?? header[3] ?? '';
  let indent = explicit > 0 ? parentIndent + explicit : -1;
  const content: string[] = [];
  let index = start + 1;
  for (; index < lines.length; index++) {
    const line = lines[index] as string;
    const depth = indentOf(line);
    if (indent < 0) {
      // Only spaces make a line empty here: a tab beyond the indentation is content.
      if (depth === line.length || (depth <= parentIndent && isBlank(line))) {
        content.push('');
        continue;
      }
      if (depth <= parentIndent) break;
      indent = depth;
    }
    if (depth < indent && !isBlank(line)) break;
    content.push(line.slice(indent));
  }
  // With an explicit indentation a block of nothing but spaces is empty, as in the `yaml` package.
  if (content.every((line) => indentOf(line) === line.length)) content.fill('');
  let length = content.length;
  while (length > 0 && content[length - 1] === '') length--;
  const trailing = content.length - length;
  const kept = content.slice(0, length);
  let text = folded ? fold(kept) : kept.join('\n');
  if (chomp === '+') text += '\n'.repeat(length > 0 ? trailing + 1 : trailing);
  else if (chomp !== '-' && length > 0) text += '\n';
  return { kind: 'string', text, next: index };
}

/** Reads an unquoted scalar, including indented continuation lines. */
function readPlain(context: Context, start: number, column: number, parentIndent: number): Value {
  const { lines } = context;
  const first = stripComment((lines[start] as string).slice(column));
  const colon = /:(?![^ \t])/;
  let ambiguous = colon.test(first.text);
  const parts = [first.text];
  let next = start + 1;
  if (!first.commented) {
    let empty = 0;
    for (let index = start + 1; index < lines.length; index++) {
      const line = lines[index] as string;
      if (isBlank(line)) {
        empty++;
        continue;
      }
      if (indentOf(line) <= parentIndent) break;
      const trimmed = trimWhite(line);
      if (trimmed.startsWith('#')) break;
      const piece = stripComment(trimmed);
      ambiguous ||= colon.test(piece.text);
      parts.push(empty > 0 ? '\n'.repeat(empty) : ' ', piece.text);
      empty = 0;
      next = index + 1;
      if (piece.commented) break;
    }
  }
  if (ambiguous) context.warn('ambiguous_colon', start);
  return { kind: 'plain', text: parts.join(''), next };
}

/** Reads the scalar or collection starting at lines[start][column]. */
function readInline(context: Context, start: number, column: number, parentIndent: number): Value {
  const { lines, warn } = context;
  const rest = (lines[start] as string).slice(column);
  const first = rest[0] as string;

  if (first === '"' || first === "'") {
    const quoted = readQuoted(context, start, column);
    if (!quoted) warn('unterminated_string', start);
    else if (!isCommentOrEmpty(quoted.rest)) warn('trailing_content', quoted.end);
    else return { kind: 'string', text: quoted.value, next: quoted.end + 1 };
  } else if (first === '|' || first === '>') {
    const header = BLOCK_HEADER.exec(rest);
    if (header) return readBlock(lines, start, header, parentIndent);
    warn('invalid_block_header', start);
  } else if (first === '[' || first === '{') {
    const flow = readFlow(lines, start, column);
    if (!flow) warn('unterminated_flow', start);
    else if (!isCommentOrEmpty(flow.rest)) warn('trailing_content', flow.end);
    else return { kind: 'other', text: '', next: flow.end + 1 };
  } else if (first === '&' || first === '*' || first === '!') {
    warn('unsupported_syntax', start);
    return { kind: 'other', text: '', next: skipNested(lines, start + 1, parentIndent, false) };
  } else if (first === '@' || first === '`' || first === '%' || isSequenceItem(rest)) {
    warn('unsupported_syntax', start);
  }
  return readPlain(context, start, column, parentIndent);
}

/** Reads the value of a "key:" line that has nothing after the colon. */
function readNested(context: Context, start: number, parentIndent: number): Value {
  const { lines } = context;
  let index = start + 1;
  while (index < lines.length) {
    const trimmed = trimWhite(lines[index] as string);
    if (trimmed !== '' && !trimmed.startsWith('#')) break;
    index++;
  }
  const line = lines[index];
  const nothing: Value = { kind: 'empty', text: '', next: start + 1 };
  if (line === undefined) return nothing;
  const depth = indentOf(line);
  const content = line.slice(depth);
  const sequence = isSequenceItem(content);
  if (depth < parentIndent || (depth === parentIndent && !sequence)) return nothing;
  if (sequence || splitKey(content)) {
    return { kind: 'other', text: '', next: skipNested(lines, index, parentIndent, true) };
  }
  return readInline(context, index, skipWhite(line, depth), parentIndent);
}

function assign(context: Context, fields: FrontmatterFields, key: string, value: Value, at: number): void {
  if (key === 'name' || key === 'description' || key === 'when_to_use') {
    const isNull = value.kind === 'plain' && /^(?:~|null|Null|NULL)?$/.test(value.text);
    if ((value.kind === 'plain' && !isNull) || value.kind === 'string') fields[key] = value.text;
    else delete fields[key];
  } else if (key === 'disable-model-invocation') {
    if (value.kind === 'plain' && /^(?:true|True|TRUE)$/.test(value.text)) fields[key] = true;
    else if (value.kind === 'plain' && /^(?:false|False|FALSE)$/.test(value.text)) fields[key] = false;
    else {
      delete fields[key];
      if (value.kind !== 'empty') context.warn('not_boolean', at);
    }
  }
}

function readMapping(context: Context): FrontmatterFields {
  const { lines, warn } = context;
  const fields: FrontmatterFields = {};
  const seen = new Set<string>();
  let baseIndent = -1;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] as string;
    const trimmed = trimWhite(line);
    if (trimmed === '' || trimmed.startsWith('#')) {
      index++;
      continue;
    }
    const depth = indentOf(line);
    if (baseIndent < 0) baseIndent = depth;
    const content = line.slice(depth);
    // Deeper lines and "- item" lines continue a value that has already been consumed or ignored.
    if (depth > baseIndent || isSequenceItem(content)) {
      index++;
      continue;
    }
    const entry = splitKey(content);
    if (!entry) {
      warn('invalid_line', index);
      index++;
      continue;
    }
    const column = skipWhite(line, line.length - entry.rest.length);
    const value =
      column >= line.length || line[column] === '#'
        ? readNested(context, index, depth)
        : readInline(context, index, column, depth);
    if (seen.has(entry.key)) warn('duplicate_key', index);
    seen.add(entry.key);
    assign(context, fields, entry.key, value, index);
    index = value.next;
  }
  return fields;
}

function isDelimiter(line: string): boolean {
  return line.startsWith('---') && trimEndWhite(line) === '---';
}

export function parseFrontmatter(input: string): FrontmatterResult {
  const warnings: FrontmatterWarning[] = [];
  let text = input;
  if (text.length > FRONTMATTER_MAX_CHARS) {
    text = text.slice(0, FRONTMATTER_MAX_CHARS);
    warnings.push({ code: 'input_truncated', line: 1 });
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n?/g, '\n');

  const lines = text.split('\n');
  const fail = (code: FrontmatterWarningCode, body: string): FrontmatterResult => {
    warnings.push({ code, line: 1 });
    return { ok: false, fields: {}, warnings, body };
  };
  if (!isDelimiter(lines[0] as string)) return fail('no_frontmatter', text);
  let close = 1;
  while (close < lines.length && !isDelimiter(lines[close] as string)) close++;
  if (close === lines.length) return fail('unterminated_frontmatter', lines.slice(1).join('\n'));

  const context: Context = {
    lines: lines.slice(1, close),
    // +2: lines are 1-based and the block starts after the opening delimiter.
    warn: (code, index) => warnings.push({ code, line: index + 2 }),
  };
  const fields = readMapping(context);
  return { ok: true, fields, warnings, body: lines.slice(close + 1).join('\n') };
}

/** The first non-empty line of the body, trimmed. Claude Code's fallback when there is no description. */
export function skillDescriptionFallback(body: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return '';
}

/**
 * Name and description exactly as both the catalog crawler and the CLI must derive them (spec 4.3):
 * frontmatter `name`, else the folder name; frontmatter `description`, else the first body line.
 */
export function parseSkillFile(markdown: string, folderName: string): SkillFileMeta {
  const { ok, fields, warnings, body } = parseFrontmatter(markdown);
  return {
    name: fields.name?.trim() || folderName,
    description: fields.description?.trim() || skillDescriptionFallback(body),
    whenToUse: fields.when_to_use?.trim() ?? '',
    disableModelInvocation: fields['disable-model-invocation'] === true,
    hasFrontmatter: ok,
    warnings,
  };
}
