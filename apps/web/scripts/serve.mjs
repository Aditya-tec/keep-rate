// A tiny static server for local runs and e2e: serves dist/ the way Cloudflare Pages would (directory
// indexes, 404.html) and applies dist/_headers, so the CSP can be tested before deploying.
//
//   node scripts/serve.mjs [--port 4327] [--dir dist]
//
// Plain HTTP only, so `upgrade-insecure-requests` and HSTS are left out (WebKit would upgrade localhost).
// Until config/origins.json has the real workers.dev subdomain, its CF_SUBDOMAIN placeholder (not a valid
// CSP host) is replaced here. A deployed site is tested as served.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const argument = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
};
const webRoot = fileURLToPath(new URL('..', import.meta.url));
const root = resolve(webRoot, argument('dir', 'dist'));
const port = Number(argument('port', '4327'));

if (!existsSync(join(root, 'index.html'))) {
  console.error(`No site in ${root}. Run "pnpm --filter @keeprate/web run build" first.`);
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.sig': 'text/plain; charset=utf-8',
};

/** `_headers`: a path pattern line, then indented "Name: value" or "! Name" lines. */
function parseHeaders(text) {
  const rules = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
      rules.push({ match: new RegExp(`^${escaped}$`), lines: [] });
    } else rules.at(-1)?.lines.push(trimmed);
  }
  return rules;
}

const headersFile = join(root, '_headers');
const rules = existsSync(headersFile) ? parseHeaders(readFileSync(headersFile, 'utf8')) : [];

function headersFor(path) {
  const result = new Map();
  for (const rule of rules.filter((r) => r.match.test(path))) {
    for (const line of rule.lines) {
      if (line.startsWith('! ')) {
        result.delete(line.slice(2).trim().toLowerCase());
        continue;
      }
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const name = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      const previous = result.get(name.toLowerCase());
      result.set(name.toLowerCase(), [name, previous ? `${previous[1]}, ${value}` : value]);
    }
  }
  result.delete('strict-transport-security');
  const csp = result.get('content-security-policy');
  if (csp) {
    csp[1] = csp[1].replace(/;\s*upgrade-insecure-requests/, '').replaceAll('CF_SUBDOMAIN', 'cf-subdomain');
  }
  return Object.fromEntries(result.values());
}

const isFile = (file) => existsSync(file) && statSync(file).isFile();

createServer((request, response) => {
  let path;
  try {
    path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  const send = (status, file, extra = {}) => {
    response.writeHead(status, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      ...headersFor(path),
      ...extra,
    });
    response.end(request.method === 'HEAD' ? undefined : readFileSync(file));
  };

  const target = resolve(root, `.${path}`);
  const inside = target === root || target.startsWith(root + sep);
  if (inside && path !== '/_headers') {
    if (path.endsWith('/') && isFile(join(target, 'index.html')))
      return send(200, join(target, 'index.html'));
    if (!path.endsWith('/') && isFile(target)) return send(200, target);
    if (!path.endsWith('/') && isFile(join(target, 'index.html'))) {
      response.writeHead(308, { Location: `${path}/` }).end();
      return;
    }
  }
  send(404, join(root, '404.html'));
}).listen(port, '127.0.0.1', () => console.log(`Serving ${root} on http://127.0.0.1:${port}`));
