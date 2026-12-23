#!/usr/bin/env node
/**
 * Post-deploy smoke test (spec 13.2).
 *
 *   node scripts/smoke-api.mjs staging      GET checks, CORS, then share -> whoami -> forget with the built CLI
 *   node scripts/smoke-api.mjs production   GET checks only. Never submits anything.
 *
 * The staging round trip uses one synthetic skill in a temporary HOME, and always deletes what it stored.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2];
if (target !== 'staging' && target !== 'production') {
  console.error('Usage: node scripts/smoke-api.mjs staging|production');
  process.exit(2);
}

const origins = JSON.parse(readFileSync(path.join(root, 'config/origins.json'), 'utf8'))[target];
if (origins.api.includes('CF_SUBDOMAIN')) {
  console.error('Replace CF_SUBDOMAIN in config/origins.json first (docs/HUMAN_TASKS.md).');
  process.exit(1);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`ok   ${message}`);
}

const get = (url, init = {}) =>
  fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000), ...init });

async function health() {
  let response;
  for (let attempt = 0; attempt < 6; attempt++) {
    response = await get(`${origins.api}/v1/health`).catch(() => undefined);
    if (response?.ok) break;
    await sleep(10_000);
  }
  assert(response?.status === 200, 'GET /v1/health answers 200');
  assert((await response.json()).ok === true, 'health body is ok');
  assert(response.headers.get('cache-control') === 'no-store', 'Cache-Control is no-store');
  assert(response.headers.get('x-content-type-options') === 'nosniff', 'nosniff is set');
  assert(response.headers.get('referrer-policy') === 'no-referrer', 'Referrer-Policy is no-referrer');
}

async function unauthenticated() {
  const response = await get(`${origins.api}/v1/snapshot`);
  assert(response.status === 401, 'GET /v1/snapshot without a secret answers 401');
}

async function cors() {
  const preflight = (origin) =>
    get(`${origins.api}/v1/snapshot`, {
      method: 'OPTIONS',
      headers: { origin, 'access-control-request-method': 'DELETE' },
    });
  const allowed = await preflight(origins.site);
  assert(allowed.headers.get('access-control-allow-origin') === origins.site, 'CORS allows the site origin');
  const denied = await preflight(`${origins.site}.evil.example`);
  assert(denied.headers.get('access-control-allow-origin') === null, 'CORS rejects a look-alike origin');
}

async function roundTrip() {
  const manifest = await get(`${origins.site}/data/v1/manifest.json`).catch(() => undefined);
  if (!manifest?.ok) {
    console.log(
      '::warning::Staging data is not published yet; run publish.yml with target=staging. Skipped.',
    );
    return;
  }

  const work = mkdtempSync(path.join(os.tmpdir(), 'kr-smoke-'));
  const claude = path.join(work, 'claude');
  const skill = path.join(claude, 'skills', 'kr-smoke-fixture');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    path.join(skill, 'SKILL.md'),
    '---\nname: kr-smoke-fixture\ndescription: Synthetic skill for the staging smoke test.\n---\nFixture.\n',
  );
  const env = {
    PATH: process.env.PATH,
    HOME: path.join(work, 'home'),
    USERPROFILE: path.join(work, 'home'),
    APPDATA: path.join(work, 'config'),
    LOCALAPPDATA: path.join(work, 'cache'),
    XDG_CONFIG_HOME: path.join(work, 'config'),
    XDG_CACHE_HOME: path.join(work, 'cache'),
    CLAUDE_CONFIG_DIR: claude,
    KEEPRATE_SITE: origins.site,
    KEEPRATE_API: origins.api,
    NO_COLOR: '1',
  };
  const cli = path.join(root, 'packages/cli/dist/keeprate.mjs');
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      env,
      cwd: work,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: 120_000,
    });

  try {
    const hash = run('share', '--dry-run', '--json').match(/\b[0-9a-f]{64}\b/)?.[0];
    assert(hash !== undefined, 'share --dry-run prints the payload sha256');
    try {
      run('share', '--confirm', hash.slice(0, 16));
      assert(true, 'share submits to staging');
      run('whoami', '--remote');
      assert(true, 'whoami --remote reads the snapshot back');
    } finally {
      run('forget');
    }
    assert(true, 'forget deletes the snapshot');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  await health();
  await unauthenticated();
  if (target === 'staging') {
    await cors();
    await roundTrip();
  }
} catch (error) {
  console.error(`FAIL ${error.message}`);
  process.exitCode = 1;
}
