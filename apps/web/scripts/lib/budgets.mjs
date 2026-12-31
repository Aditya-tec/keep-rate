// JavaScript and request budgets per page (spec 9.1, 9.5), measured on the build output.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';

const KB = 1024;

/** [label, test on the route, max JS bytes, max requests or undefined] */
export const BUDGETS = [
  ['/', (route) => route === '/', 10 * KB, 7],
  ['/r/', (route) => route === '/r/', 60 * KB, undefined],
  ['/c/', (route) => route.startsWith('/c/'), 15 * KB, undefined],
  ['/leaderboard/', (route) => route.startsWith('/leaderboard/'), 0, 5],
  ['/s/ (shell)', (route) => route === '/s/', 10 * KB, undefined],
  ['/s/<slug>/', (route) => route.startsWith('/s/') && route !== '/s/', 5 * KB, undefined],
  ['/badges/', (route) => route === '/badges/', 20 * KB, undefined],
  ['/try/', (route) => route === '/try/', 150 * KB, undefined],
  ['static pages', () => true, 0, undefined],
];

const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.{1,2}\/[^"']+\.js)["']/g;
/** A worker is started from a URL held in a string (/try/), not imported. */
const WORKER = /["'`]\/(_astro\/[^"'`\s]+\.js)["'`]/g;

/** The entry scripts of a page and everything they import, as dist-relative paths. */
function scriptGraph(dist, entries) {
  const seen = new Set();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(join(dist, file), 'utf8');
    for (const [, specifier] of code.matchAll(IMPORT)) {
      queue.push(posix.join(dirname(file).replaceAll('\\', '/'), specifier));
    }
    for (const [, path] of code.matchAll(WORKER)) queue.push(path);
  }
  return seen;
}

/** Fonts and images a stylesheet pulls in: each is a request of its own. */
function cssAssets(dist, href) {
  const css = readFileSync(join(dist, href.replace(/^\//, '')), 'utf8');
  return [...css.matchAll(/url\(\s*["']?(?!data:)([^"')]+)/g)].map(([, url]) => url);
}

/** Everything the browser fetches to load the page (not counting data fetched by scripts). */
export function measurePage(dist, htmlFile) {
  const html = readFileSync(join(dist, htmlFile), 'utf8');
  const entries = [];
  const others = new Set();
  for (const [tag, name] of html.matchAll(/<(script|link|img)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)) {
    const attribute = (key) => tag.match(new RegExp(`\\s${key}="([^"]*)"`, 'i'))?.[1];
    const element = name.toLowerCase();
    const url = attribute(element === 'link' ? 'href' : 'src');
    if (url === undefined) continue;
    if (element === 'script') entries.push(url.replace(/^\//, ''));
    else if (element === 'img' || /stylesheet|icon|preload/.test(attribute('rel') ?? '')) {
      others.add(url);
      if (attribute('rel') === 'stylesheet') for (const asset of cssAssets(dist, url)) others.add(asset);
    }
  }
  const scripts = scriptGraph(dist, entries);
  const bytes = [...scripts].reduce((sum, file) => sum + statSync(join(dist, file)).size, 0);
  return { bytes, requests: 1 + others.size + scripts.size };
}

export function htmlFiles(dist, relative = '') {
  return readdirSync(join(dist, relative), { withFileTypes: true }).flatMap((entry) => {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return htmlFiles(dist, path);
    return entry.name.endsWith('.html') ? [path] : [];
  });
}

/** Per budget group: the heaviest page, plus every page over its budget. */
export function checkBudgets(dist) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error(`${dist} has no index.html: build first`);
  const groups = new Map();
  const errors = [];
  for (const file of htmlFiles(dist)) {
    const route = `/${file.replace(/(^|\/)index\.html$/, '$1')}`;
    const [label, , maxBytes, maxRequests] = BUDGETS.find(([, test]) => test(route));
    const { bytes, requests } = measurePage(dist, file);
    const group = groups.get(label) ?? { label, pages: 0, bytes: 0, requests: 0, maxBytes, maxRequests };
    group.pages += 1;
    group.bytes = Math.max(group.bytes, bytes);
    group.requests = Math.max(group.requests, requests);
    groups.set(label, group);
    if (bytes > maxBytes) errors.push(`${route}: ${bytes} bytes of JavaScript (budget ${maxBytes})`);
    if (maxRequests !== undefined && requests > maxRequests) {
      errors.push(`${route}: ${requests} requests (budget ${maxRequests})`);
    }
  }
  return { groups: BUDGETS.map(([label]) => groups.get(label)).filter(Boolean), errors };
}
