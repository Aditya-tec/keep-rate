// Checks on the built site (SR-17, SR-26, SR-31, budgets). Skipped until dist/ exists.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkBudgets, htmlFiles } from '../scripts/lib/budgets.mjs';
import { securityTxtContent } from '../scripts/lib/security-txt.mjs';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const built = existsSync(join(dist, 'index.html'));
const read = (file: string) => readFileSync(join(dist, file), 'utf8');

/** Start tags with their attributes, skipping over quoted values so that text inside them is not a tag. */
function tags(html: string): { name: string; attributes: Map<string, string>; end: number }[] {
  const found = [];
  const pattern = /<([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    const attributes = new Map<string, string>();
    for (const [, name = '', quoted, single, bare] of (match[2] ?? '').matchAll(
      /([^\s"'=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
    )) {
      attributes.set(name.toLowerCase(), quoted ?? single ?? bare ?? '');
    }
    found.push({ name: (match[1] ?? '').toLowerCase(), attributes, end: pattern.lastIndex });
  }
  return found;
}

describe('security.txt', () => {
  it('expires one year after it is written', () => {
    expect(securityTxtContent(new Date('2026-12-24T10:20:30.400Z'))).toContain(
      'Expires: 2027-12-24T10:20:30Z\n',
    );
  });

  it('has a committed copy that is still valid', () => {
    const source = readFileSync(new URL('../public/.well-known/security.txt', import.meta.url), 'utf8');
    const expires = Date.parse(source.match(/^Expires: (.+)$/m)?.[1] ?? '');
    expect(expires - Date.now()).toBeGreaterThan(30 * 86_400_000);
  });
});

describe.skipIf(!built)('dist', () => {
  const pages = built ? htmlFiles(dist) : [];

  it('emits no inline scripts, styles or event handlers (SR-17)', () => {
    const problems: string[] = [];
    for (const file of pages) {
      const html = read(file);
      for (const { name, attributes, end } of tags(html)) {
        if (name === 'style') problems.push(`${file}: <style>`);
        for (const attribute of attributes.keys()) {
          if (attribute === 'style' || /^on./.test(attribute))
            problems.push(`${file}: ${attribute} on <${name}>`);
        }
        if (name !== 'script') continue;
        const body = html.slice(end, html.indexOf('</script>', end)).trim();
        // ld+json is a data block: the browser never runs it, so the CSP does not apply.
        if (attributes.get('type') === 'application/ld+json') JSON.parse(body);
        else if (!attributes.get('src')?.startsWith('/_astro/') || body !== '')
          problems.push(`${file}: inline <script>`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('loads nothing from other origins', () => {
    const problems: string[] = [];
    for (const file of pages) {
      for (const { name, attributes } of tags(read(file))) {
        const loads =
          name === 'link' && !/canonical|license/.test(attributes.get('rel') ?? '')
            ? attributes.get('href')
            : ['script', 'img', 'iframe', 'source'].includes(name)
              ? attributes.get('src')
              : undefined;
        if (loads && !/^\/(?!\/)/.test(loads)) problems.push(`${file}: ${loads}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('uploads nothing that would run a Worker (SR-31)', () => {
    const names = readdirSync(dist);
    expect(names).not.toContain('_worker.js');
    expect(names).not.toContain('_routes.json');
    expect(names).not.toContain('functions');
  });

  it('writes a fresh security.txt (SR-26)', () => {
    const expires = Date.parse(read('.well-known/security.txt').match(/^Expires: (.+)$/m)?.[1] ?? '');
    expect(expires - Date.now()).toBeGreaterThan(300 * 86_400_000);
  });

  it('stays within the JavaScript and request budgets', () => {
    expect(checkBudgets(dist).errors).toEqual([]);
  });
});

describe.skipIf(!built)('dist styles', () => {
  // A minifier once folded `animation-timeline` into the shorthand; browsers then drop the whole declaration.
  it('keeps scroll timelines out of the animation shorthand', () => {
    const css = readdirSync(join(dist, '_astro'))
      .filter((name) => name.endsWith('.css'))
      .map((name) => read(join('_astro', name)))
      .join('');
    expect(css).toContain('animation-timeline:var(--on-view)');
    expect(css).not.toMatch(/animation:[^;}]*(view|scroll)\(/);
  });
});
