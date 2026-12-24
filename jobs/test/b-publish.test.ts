import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadOrigins } from '../src/lib/origins';
import {
  checkDist,
  main as checkDistMain,
  countProblems,
  inlineViolations,
  MAX_CATALOG_BYTES,
  MAX_FILE_BYTES,
  startTags,
} from '../src/publish/check-dist';
import {
  headerLimitErrors,
  main as headersMain,
  MAX_LINE_CHARS,
  renderHeaders,
} from '../src/publish/headers';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'kr-pub-'));
  for (const method of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, method).mockImplementation(() => {});
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('_headers', () => {
  it.each(['production', 'staging'] as const)('renders %s', (env) => {
    const { api } = loadOrigins(env);
    const text = renderHeaders(env, api);
    expect(text).toContain(`connect-src 'self' ${api};`);
    expect(text).not.toContain('{{');
    expect(text.includes('X-Robots-Tag: noindex')).toBe(env === 'staging');
    // No blank line is left behind, and /badge/* comes after /* so it can unset CORP.
    expect(text.split('\n').slice(0, -1)).not.toContain('');
    expect(text.split('\n').filter((l) => l.startsWith('/'))).toEqual([
      '/*',
      '/badge/*',
      '/shields/*',
      '/data/v1/*',
    ]);
    expect(text).toMatch(
      /\/badge\/\*\n {2}! Cross-Origin-Resource-Policy\n {2}Cross-Origin-Resource-Policy: cross-origin/,
    );
    expect(headerLimitErrors(text)).toEqual([]);
    expect(text).toMatch(/Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self';/);
    expect(text).not.toContain('unsafe-inline');
  });

  it('rejects an origin that could inject directives', () => {
    for (const bad of [
      'https://a.test/; script-src *',
      'https://a.test\nX: y',
      "https://a.test 'unsafe-inline'",
    ]) {
      expect(() => renderHeaders('production', bad)).toThrow(/origin/);
    }
  });

  it('reports the Cloudflare limits', () => {
    const many = Array.from({ length: 101 }, (_, i) => `/p${i}\n  A: b`).join('\n');
    expect(headerLimitErrors(many)).toEqual([expect.stringContaining('101 rules')]);
    expect(headerLimitErrors(`/*\n  A: ${'x'.repeat(MAX_LINE_CHARS)}`)).toEqual([
      expect.stringContaining('line 2'),
    ]);
  });

  it('writes the file for KR_ENV', async () => {
    const out = join(dir, 'headers', '_headers');
    await headersMain({ KR_ENV: 'staging' }, out);
    expect(readFileSync(out, 'utf8')).toContain('noindex');
    await expect(headersMain({ KR_ENV: 'qa' }, out)).rejects.toThrow(/KR_ENV/);
  });
});

const PAGE = `<!DOCTYPE html><html lang="en"><head><title>x</title>
<link rel="stylesheet" href="/a.css"><script type="module" src="/a.js"></script>
<script type="application/ld+json">{"@type":"SoftwareApplication"}</script></head>
<body><!-- <script>alert(1)</script> --><a href="/x" data-onclick="y" title="onclick=1 style=2 > <style>">ok</a>
<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><textarea><style></textarea><svg><title>t</title><path d="M0"/></svg></body></html>`;

let sites = 0;
/** A minimal valid dist, plus extra files (`path: content`). */
function dist(files: Record<string, string> = {}): string {
  const root = join(dir, `site-${sites++}`, 'dist');
  const all = {
    'index.html': PAGE,
    'data/v1/catalog.json': '{}',
    'badge/o/functions/a.svg': '<svg/>',
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe('inline script and style check', () => {
  it('accepts external scripts, data blocks and text that only looks like markup', () => {
    expect(inlineViolations(PAGE)).toEqual([]);
  });

  it.each([
    ['<script>alert(1)</script>', 'inline <script>'],
    ['<SCRIPT type="module">import "/x.js"</SCRIPT >', 'inline <script>'],
    ['<script type="speculationrules">{}</script>', 'inline <script>'],
    ['<script src="">x()</script>', 'inline <script>'],
    ['<script type="application/ld+json">alert(1)</script>', 'data <script> that is not JSON'],
    ['<style>p{}</style>', '<style> block'],
    ['<svg><style>p{}</style></svg>', '<style> block'],
    ['<svg><title><script>x()</script></title></svg>', 'inline <script>'],
    ['<p style="color:red">x</p>', 'style attribute on <p>'],
    ['<p/style=a>x</p>', 'style attribute on <p>'],
    ["<img src=x onerror='alert(1)'>", 'event handler attribute on <img>'],
    ['<body ONLOAD = go()>', 'event handler attribute on <body>'],
    ['<a href="  JavaScript:alert(1)">x</a>', 'javascript: URL on <a>'],
    ['<a href="java&#x73;cript&colon;alert(1)">x</a>', 'javascript: URL on <a>'],
    ['<a href="VBScript:x">y</a>', 'vbscript: URL on <a>'],
    ['<iframe src="data:text/html,x"></iframe>', 'data: URL on <iframe>'],
    ['<a href="data:image/svg+xml,x">y</a>', 'data: URL on <a>'],
    ['<!--><script>x()</script>', 'inline <script>'],
  ])('flags %s', (html, problem) => {
    expect(inlineViolations(`<main>${html}</main>`)).toContain(problem);
  });

  it('accepts a data: image', () => {
    expect(inlineViolations('<img src="data:image/png;base64,AA==" alt="">')).toEqual([]);
  });

  it('copes with unfinished markup', () => {
    for (const html of [
      '<',
      '<a b="c',
      '<!-- x',
      '<!DOCTYPE',
      '</p',
      '<script>x',
      '<svg><![CDATA[<style>',
      '< p>',
    ]) {
      expect(() => startTags(html)).not.toThrow();
    }
    expect(startTags('<svg><![CDATA[<style>]]></svg><br/>').map((t) => t.name)).toEqual(['svg', 'br']);
  });
});

describe('check-dist', () => {
  it('passes a clean build and reports totals', async () => {
    const root = dist();
    const report = checkDist(root);
    expect(report).toMatchObject({ errors: [], warnings: [], files: 3, badges: 1, html: 1 });
    expect(report.largest.path).toBe('index.html');
    expect(await checkDistMain([root])).toBe(0);
  });

  it.each([['_worker.js'], ['_routes.json'], ['functions/api.js'], ['_worker.js/index.js']])(
    'fails on %s (SR-31)',
    async (path) => {
      const root = dist({ [path]: 'x' });
      expect(checkDist(root).errors).toContainEqual(expect.stringContaining('SR-31'));
      expect(await checkDistMain([root])).toBe(1);
    },
  );

  it('fails on a functions folder next to dist', () => {
    const root = dist();
    mkdirSync(join(dirname(root), 'functions'));
    expect(checkDist(root).errors).toEqual(['SR-31: apps/web/functions/ exists']);
  });

  it('fails on inline code in any page, without quoting it', () => {
    const errors = checkDist(dist({ 's/a/index.html': '<p style="x">secret</p>' })).errors;
    expect(errors).toEqual(['SR-17: s/a/index.html: style attribute on <p>']);
  });

  it('enforces the file and catalog size limits', () => {
    const root = dist({ 'big.bin': '' });
    truncateSync(join(root, 'big.bin'), MAX_FILE_BYTES);
    truncateSync(join(root, 'data/v1/catalog.json'), MAX_CATALOG_BYTES);
    expect(checkDist(root).errors).toEqual(
      expect.arrayContaining([expect.stringContaining('big.bin'), expect.stringContaining('limit 10 MB')]),
    );
  });

  it('fails when the site was not built', () => {
    expect(checkDist(join(dir, 'nowhere')).errors).toHaveLength(1);
    const empty = join(dir, 'empty', 'dist');
    mkdirSync(empty, { recursive: true });
    expect(checkDist(empty).errors).toEqual(['data/v1/catalog.json is missing', 'no HTML files in dist']);
  });

  it('prints only the first errors', async () => {
    const pages = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`p${i}.html`, '<style></style>']));
    expect(await checkDistMain([dist(pages)])).toBe(1);
    expect(console.error).toHaveBeenCalledWith('... 10 more errors');
  });

  it('warns or fails on the file count', () => {
    expect(countProblems(15_000, 9000)).toEqual({ errors: [], warnings: [] });
    // Over the runbook threshold is a warning, badges or not (ADR-022): only the hard limit fails.
    expect(countProblems(15_001, 100)).toEqual({ errors: [], warnings: [expect.stringContaining('badge')] });
    expect(countProblems(18_999, 9000).errors).toEqual([]);
    expect(countProblems(19_000, 0).errors).toHaveLength(1);
  });
});
