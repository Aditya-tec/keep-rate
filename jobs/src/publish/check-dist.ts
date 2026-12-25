// pnpm check-dist: spec 8.2 step 9 on apps/web/dist. Fails on anything that would route pages through a
// Worker (SR-31), on file and size budgets, on inline scripts or styles in built HTML and on a build without
// its security headers (SR-17).
// Above 15,000 files it only warns (ADR-022): `sitedata` leaves the newest badges out to stay under that, so
// that a flood of badges cannot stop publishing. The hard limit stays.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMain, runMain, scriptArgs } from '../lib/main';
import { REPO_ROOT } from '../lib/paths';

export const MAX_FILES = 19_000;
/** `sitedata` keeps badges under this; past it, move them to a second Pages project (docs/RUNBOOK.md). */
export const BADGE_RUNBOOK_FILES = 15_000;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_CATALOG_BYTES = 10 * 1024 * 1024;
const CATALOG = 'data/v1/catalog.json';

export interface Tag {
  name: string;
  attrs: Array<[string, string]>;
  /** Raw text of script, style and similar elements. */
  content?: string;
}

const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes']);
/** Raw text in HTML, but ordinary elements inside <svg> and <math>. */
const ESCAPABLE_TEXT = new Set(['title', 'textarea']);
const SPACE = /[\t\n\f\r ]/;

/** The start tags of a document. Tolerant: unfinished constructs run to the end of input. */
export function startTags(html: string): Tag[] {
  const tags: Tag[] = [];
  const lower = html.toLowerCase();
  const end = html.length;
  const skipPast = (mark: string, from: number) => {
    const at = html.indexOf(mark, from);
    return at < 0 ? end : at + mark.length;
  };
  let foreign = 0;
  let i = 0;

  while (i < end) {
    const open = html.indexOf('<', i);
    if (open < 0) break;
    i = open + 1;
    if (html.startsWith('!--', i)) {
      // "<!-->" and "<!--->" are complete comments.
      i = skipPast('-->', i + 1);
      continue;
    }
    if (html.startsWith('![CDATA[', i) && foreign > 0) {
      i = skipPast(']]>', i);
      continue;
    }
    const first = html[i] ?? '';
    if (first === '!' || first === '?') {
      i = skipPast('>', i);
      continue;
    }
    if (first === '/') {
      const closing = /^\/(svg|math)[\t\n\f\r />]/.exec(lower.slice(i, i + 7));
      if (closing) foreign = Math.max(0, foreign - 1);
      i = skipPast('>', i);
      continue;
    }
    if (!/[A-Za-z]/.test(first)) continue;

    let j = i;
    while (j < end && !SPACE.test(html[j] as string) && html[j] !== '/' && html[j] !== '>') j++;
    const tag: Tag = { name: lower.slice(i, j), attrs: [] };
    let selfClosing = false;
    while (j < end) {
      while (j < end && (SPACE.test(html[j] as string) || html[j] === '/')) {
        selfClosing = html[j] === '/';
        j++;
      }
      if (j >= end || html[j] === '>') break;
      selfClosing = false;
      const nameStart = j;
      j++;
      while (j < end && !SPACE.test(html[j] as string) && !'/>='.includes(html[j] as string)) j++;
      const name = lower.slice(nameStart, j);
      while (j < end && SPACE.test(html[j] as string)) j++;
      let value = '';
      if (html[j] === '=') {
        j++;
        while (j < end && SPACE.test(html[j] as string)) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, j + 1);
          value = html.slice(j + 1, close < 0 ? end : close);
          j = close < 0 ? end : close + 1;
        } else {
          const start = j;
          while (j < end && !SPACE.test(html[j] as string) && html[j] !== '>') j++;
          value = html.slice(start, j);
        }
      }
      tag.attrs.push([name, value]);
    }
    i = j + 1;
    tags.push(tag);

    if ((tag.name === 'svg' || tag.name === 'math') && !selfClosing) foreign++;
    if (RAW_TEXT.has(tag.name) || (foreign === 0 && ESCAPABLE_TEXT.has(tag.name))) {
      const closing = new RegExp(`</${tag.name}[\\t\\n\\f\\r />]`, 'g');
      closing.lastIndex = i;
      const found = closing.exec(lower);
      const stop = found ? found.index : end;
      tag.content = html.slice(i, stop);
      i = stop;
    }
  }
  return tags;
}

const DATA_SCRIPTS = new Set(['application/ld+json', 'application/json']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'data']);

/** A URL attribute as the browser would read its scheme. */
function normalisedUrl(value: string): string {
  return (
    value
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/&#(\d+);?/g, (_, dec: string) => String.fromCharCode(Number(dec)))
      .replace(/&colon;/g, ':')
      .replace(/&(tab|newline);/gi, '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: browsers ignore these inside a scheme
      .replace(/[\x00-\x20]/g, '')
      .toLowerCase()
  );
}

/** What the CSP would block, or what would need 'unsafe-inline' (spec 9.4). Never quotes the content. */
export function inlineViolations(html: string): string[] {
  const problems: string[] = [];
  for (const tag of startTags(html)) {
    if (tag.name === 'style') problems.push('<style> block');
    if (tag.name === 'script') {
      const type =
        tag.attrs
          .find(([name]) => name === 'type')?.[1]
          .trim()
          .toLowerCase() ?? '';
      const external = tag.attrs.some(([name, value]) => name === 'src' && value.trim() !== '');
      const content = tag.content?.trim() ?? '';
      if (DATA_SCRIPTS.has(type)) {
        // A data block is not executed, but it must really be data.
        try {
          JSON.parse(content);
        } catch {
          problems.push('data <script> that is not JSON');
        }
      } else if (!external && content !== '') {
        problems.push('inline <script>');
      }
    }
    for (const [name, value] of tag.attrs) {
      if (name.length > 2 && name.startsWith('on')) problems.push(`event handler attribute on <${tag.name}>`);
      if (name === 'style') problems.push(`style attribute on <${tag.name}>`);
      if (URL_ATTRS.has(name)) {
        const url = normalisedUrl(value);
        // A data: image is inert; anywhere else a data: URL is a document or script of its own.
        const image = tag.name === 'img' && url.startsWith('data:image/');
        const scheme = ['javascript:', 'vbscript:', 'data:'].find((s) => url.startsWith(s));
        if (scheme && !image) problems.push(`${scheme} URL on <${tag.name}>`);
      }
    }
  }
  return problems;
}

export interface DistReport {
  errors: string[];
  warnings: string[];
  files: number;
  badges: number;
  html: number;
  bytes: number;
  largest: { path: string; bytes: number };
}

function* walk(root: string, relative = ''): Generator<{ path: string; directory: boolean }> {
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    const directory = entry.isDirectory();
    yield { path, directory };
    if (directory) yield* walk(root, path);
  }
}

/** File-count rules, separate so the thresholds can be tested without thousands of files. */
export function countProblems(files: number, badges: number): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (files >= MAX_FILES) errors.push(`${files} files (must be fewer than ${MAX_FILES})`);
  else if (files > BADGE_RUNBOOK_FILES) {
    warnings.push(
      `${files} files, over ${BADGE_RUNBOOK_FILES} (${badges} badges): see "Badge file budget" in docs/RUNBOOK.md`,
    );
  }
  return { errors, warnings };
}

/** The Content-Security-Policy lines of the rule for exactly `path` in a _headers file. */
function policyFor(headers: string, path: string): string {
  const policies: string[] = [];
  let inside = false;
  for (const line of headers.split(/\r?\n/)) {
    if (/^\s/.test(line)) {
      const [name = '', ...value] = line.trim().split(':');
      if (inside && name.toLowerCase() === 'content-security-policy') policies.push(value.join(':'));
    } else if (line !== '' && !line.startsWith('#')) {
      inside = line.trim() === path;
    }
  }
  return policies.join(',');
}

/**
 * Cloudflare serves a build without `_headers`, or with a rule that matches nothing, without a word. `/try/`
 * also needs its own two rules, the second of which goes by the name of the built worker.
 */
function headerProblems(dist: string, paths: readonly string[]): string[] {
  const file = join(dist, '_headers');
  if (!existsSync(file)) return ['SR-17: _headers is missing: no page would have a Content-Security-Policy'];
  const headers = readFileSync(file, 'utf8');
  const problems: string[] = [];
  const require = (path: string, directive: string) => {
    if (!policyFor(headers, path).includes(directive)) {
      problems.push(`SR-17: _headers: ${path} has no Content-Security-Policy with ${directive}`);
    }
  };
  require('/*', "default-src 'none'");
  if (paths.includes('try/index.html')) {
    require('/try/*', "require-trusted-types-for 'script'");
    require('/_astro/scan.worker*', "default-src 'none'");
    if (!paths.some((path) => path.startsWith('_astro/scan.worker'))) {
      problems.push(
        'SR-17: no built file matches /_astro/scan.worker*: the worker would have no rule of its own',
      );
    }
  }
  return problems;
}

export function checkDist(dist: string): DistReport {
  const report: DistReport = {
    errors: [],
    warnings: [],
    files: 0,
    badges: 0,
    html: 0,
    bytes: 0,
    largest: { path: '', bytes: 0 },
  };
  if (!existsSync(dist)) {
    report.errors.push(`${dist} does not exist: build the site first`);
    return report;
  }
  // wrangler also picks up a functions/ directory next to the folder it uploads.
  if (existsSync(join(dirname(dist), 'functions'))) report.errors.push('SR-31: apps/web/functions/ exists');

  let catalog = false;
  const paths: string[] = [];
  for (const { path, directory } of walk(dist)) {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
    // Nested "functions" folders are legitimate: a repository may be called that.
    if (
      name === '_worker.js' ||
      name === '_routes.json' ||
      (directory && path.toLowerCase() === 'functions')
    ) {
      report.errors.push(`SR-31: ${path} must not be uploaded`);
    }
    if (directory) continue;
    paths.push(path);
    const { size } = statSync(join(dist, path));
    report.files += 1;
    report.bytes += size;
    if (path.startsWith('badge/')) report.badges += 1;
    if (size > report.largest.bytes) report.largest = { path, bytes: size };
    if (size >= MAX_FILE_BYTES) report.errors.push(`${path} is ${size} bytes (limit 25 MiB)`);
    if (path === CATALOG) {
      catalog = true;
      if (size >= MAX_CATALOG_BYTES) report.errors.push(`${path} is ${size} bytes (limit 10 MB)`);
    }
    if (name.endsWith('.html')) {
      report.html += 1;
      const problems = new Set(inlineViolations(readFileSync(join(dist, path), 'utf8')));
      for (const problem of problems) report.errors.push(`SR-17: ${path}: ${problem}`);
    }
  }
  if (!catalog) report.errors.push(`${CATALOG} is missing`);
  if (report.html === 0) report.errors.push('no HTML files in dist');
  report.errors.push(...headerProblems(dist, paths));
  const counted = countProblems(report.files, report.badges);
  report.errors.push(...counted.errors);
  report.warnings.push(...counted.warnings);
  return report;
}

const SHOWN_ERRORS = 50;

export async function main(argv: readonly string[] = scriptArgs()): Promise<number> {
  const report = checkDist(argv[0] ?? join(REPO_ROOT, 'apps', 'web', 'dist'));
  console.log(
    `check-dist: ${report.files} files (${report.badges} badges, ${report.html} HTML), ` +
      `${(report.bytes / 1024 / 1024).toFixed(1)} MiB, largest ${report.largest.path} (${report.largest.bytes} bytes)`,
  );
  for (const warning of report.warnings) console.warn(`warning: ${warning}`);
  for (const error of report.errors.slice(0, SHOWN_ERRORS)) console.error(`error: ${error}`);
  if (report.errors.length > SHOWN_ERRORS)
    console.error(`... ${report.errors.length - SHOWN_ERRORS} more errors`);
  return report.errors.length > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) runMain(() => main());
