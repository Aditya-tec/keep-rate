// /try/ (spec 9.6): the browser report matches the CLI's for the same home, nothing is requested while it is
// made, nothing private leaves the page, and sharing sends exactly the bytes shown, only on click.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { lstat, readdir, readlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { analyze, buildReceipt, buildSharePayload, matchCatalog, toPublicReport } from '@keeprate/core';
import {
  bodyHash,
  type Catalog,
  canonicalPayloadJson,
  decodeReceipt,
  lockKey,
  parseSecret,
  pluginKey,
  publicInstallId,
  verifyPow,
} from '@keeprate/protocol';
import { type ClaudeHome, findCanaries, makeClaudeHome } from '@keeprate/testkit';
import { type BrowserContext, test as base, type Page } from '@playwright/test';
import publicKeys from '../../../jobs/keys/public-keys.json' with { type: 'json' };
import { optionsFor } from '../../../packages/core/test/helpers/home';
import { expect, expectAccessible, test } from './helpers';

test.describe.configure({ mode: 'parallel' });
// The other engines hand over links differently (Firefox follows them), and Playwright's WebKit port for
// Windows fails to read random files of a picked folder.
test.skip(({ browserName }) => browserName !== 'chromium', 'folder upload is exercised in Chromium');
// Reading a folder and the proof of work take a few seconds on a busy machine.
const SLOW = { timeout: 60_000 };

const PRIVATE_SKILL = 'acme-internal-runbook';
const FAKE_API = 'https://keeprate-api.cf-subdomain.workers.dev';

const homes: ClaudeHome[] = [];
async function makeHome(scenario: 'demo' | 'privacy-canaries'): Promise<ClaudeHome> {
  const home = await makeClaudeHome(scenario, { now: new Date() });
  homes.push(home);
  return home;
}
test.afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => home.cleanup()));
});

/** Loads the page and waits until its worker is running, so that no later request is part of loading. */
async function openTry(page: Page): Promise<void> {
  const worker = page.waitForEvent('worker');
  await page.goto('/try/');
  await worker;
  await expect(page.getByRole('button', { name: 'Show my report' })).toBeEnabled();
  await page.waitForLoadState('networkidle');
}

async function report(page: Page, home: ClaudeHome, options: { agents?: boolean } = {}): Promise<void> {
  await page.locator('#claude-dir').setInputFiles(home.cfgDir);
  await page.locator('#claude-json').setInputFiles(home.claudeJsonPath);
  await page.locator('#lock-file').setInputFiles(path.join(home.home, '.agents', '.skill-lock.json'));
  if (options.agents !== false)
    await page.locator('#agents-dir').setInputFiles(path.join(home.home, '.agents'));
  await page.getByRole('button', { name: 'Show my report' }).click();
  await expect(page.locator('#status')).toHaveText('Report ready. Nothing was sent.', SLOW);
}

const stat = (page: Page, name: string) => page.locator(`[data-stat="${name}"] .stat-value`);
const NOT_CONFIRMED = 'from ~/.agents (not confirmed in Claude Code)';
const includeBox = (page: Page) =>
  page.getByRole('checkbox', { name: 'These ~/.agents skills are also installed in Claude Code' });

/** Removes the links skills.sh made, so that in every browser those skills are found in ~/.agents only. */
async function removeSkillsShLinks(home: ClaudeHome): Promise<void> {
  const skills = path.join(home.cfgDir, 'skills');
  for (const name of await readdir(skills)) {
    const entry = path.join(skills, name);
    if ((await lstat(entry)).isSymbolicLink() && (await readlink(entry)).includes('.agents')) {
      await unlink(entry);
    }
  }
}

/** The consent screen shows exactly this snapshot and its hash. */
async function expectSnapshot(page: Page, json: string): Promise<void> {
  await expect(page.locator('#payload-hash')).toHaveText(createHash('sha256').update(json).digest('hex'));
  expect(JSON.parse((await page.locator('#payload').textContent()) as string)).toEqual(JSON.parse(json));
}

/** Records every request from now on and lets none through that is not a static file of the site. */
async function recordRequests(context: BrowserContext, origin: string): Promise<string[]> {
  const seen: string[] = [];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    seen.push(`${request.method()} ${url.href}`);
    const isStatic = url.origin === origin && request.method() === 'GET';
    if (isStatic) await route.fallback();
    else await route.abort();
  });
  return seen;
}

test('the report matches the CLI’s for the demo home, and nothing is requested while it is made', async ({
  page,
  context,
  baseURL,
}) => {
  const home = await makeHome('demo');
  const analysis = await analyze(optionsFor(home));
  const cli = toPublicReport(analysis);
  expect(cli.totals).toMatchObject({ installed: 34, eligible: 28, used: 6, unused: 22, tooNew: 6 });

  await openTry(page);
  await expectAccessible(page);
  const requests = await recordRequests(context, new URL(baseURL as string).origin);
  await report(page, home);

  await expect(stat(page, 'installed')).toHaveText('34');
  await expect(stat(page, 'used')).toHaveText('6');
  await expect(stat(page, 'unused')).toHaveText('22');
  await expect(stat(page, 'too-new')).toHaveText('6');
  await expect(page.locator('#report')).toContainText('(6 of 28 skills installed 14+ days)');
  await expect(page.locator('#report')).toContainText(`≈${cli.tokensWasted.toLocaleString('en-US')} tokens`);
  await expect(page.locator('#report')).toContainText(`You are: ${cli.archetype.label.toUpperCase()}`);
  // Where the browser leaves linked folders out of the upload (Chromium on Windows), the five skills.sh skills
  // come from ~/.agents and are marked. Either way the numbers above must hold.
  const notes = (await page.locator('#notes').textContent()) ?? '';
  if (process.platform === 'win32' || notes.includes('~/.agents')) {
    expect(notes).toContain('5 skills came from your ~/.agents folder');
    const marked = page.locator('#report th', { hasText: NOT_CONFIRMED }).locator('.skill-name');
    expect((await marked.allTextContents()).sort()).toEqual(
      ['frontend-polish', 'grill-me', 'refactor-ranger', 'schema-scout', 'type-tamer'].sort(),
    );
  }

  const rows = (name: string) =>
    page.getByRole('region', { name, exact: true }).locator('tbody th .skill-name');
  const names = (status: string) => cli.skills.filter((s) => s.status === status);
  await expect(rows('Used skills')).toHaveText(names('used').map((s) => s.invokeName));
  await expect(rows('Unused skills')).toHaveText(names('unused').map((s) => s.name));

  // The receipt is the CLI's receipt, fingerprints and all.
  const href = (await page.locator('#receipt-link').getAttribute('href')) as string;
  const receipt = decodeReceipt(new URL(href).hash);
  expect(receipt).toEqual({ ok: true, value: buildReceipt(analysis) });

  expect(requests, 'requests while the files were read').toEqual([]);
  await expectAccessible(page);
});

test('without the ~/.agents folder, linked skills are reported as not counted', async ({ page }) => {
  const home = await makeHome('demo');
  await openTry(page);
  await report(page, home, { agents: false });
  // Chromium does not follow the links skills.sh creates. A browser that does would count all 34.
  const installed = Number(await stat(page, 'installed').textContent());
  expect([29, 34]).toContain(installed);
  if (installed === 29) {
    await expect(page.locator('#notes')).toContainText('5 skills that skills.sh installed could not be read');
  }
});

test('the wrong folder is refused', async ({ page }) => {
  const home = await makeHome('demo');
  await openTry(page);
  await page.locator('#claude-dir').setInputFiles(home.home);
  await page.getByRole('button', { name: 'Show my report' }).click();
  await expect(page.locator('#problem')).toContainText('Choose the .claude folder itself');
  await expect(page.locator('#result')).toBeHidden();
});

// L1 of the /try/ review: connect-src alone let import(), a nested worker and a font request out.
base('the browser itself keeps the worker offline and markup out of the page', async ({ page, context }) => {
  const started = page.waitForEvent('worker');
  await page.goto('/try/');
  const worker = await started;
  const headers = (await page.request.get(worker.url())).headers();
  expect(headers['content-security-policy']).toContain(
    "default-src 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'; font-src 'none'",
  );

  // A marked request that is let out of the worker is answered here, and so counted.
  const reached: string[] = [];
  await context.route(
    (url) => url.search.startsWith('?leak-'),
    async (route) => {
      reached.push(new URL(route.request().url()).search);
      await route.fulfill({ contentType: 'text/javascript', body: '' });
    },
  );
  const refused = await worker.evaluate(async (script) => {
    const directives: string[] = [];
    // Held in a variable: there is no such module for the type checker to look for.
    const module = '/data/v1/stats.json?leak-import';
    self.addEventListener('securitypolicyviolation', (event) => directives.push(event.effectiveDirective));
    const attempts: (() => unknown)[] = [
      () => fetch('/data/v1/stats.json?leak-fetch'),
      () => import(module),
      () => new Worker(`${script}?leak-worker`),
      () => new FontFace('leak', 'url(/favicon.svg?leak-font)').load(),
    ];
    for (const attempt of attempts) {
      try {
        await Promise.race([attempt(), new Promise((resolve) => setTimeout(resolve, 2000))]);
      } catch {
        // Refused, as intended.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    return directives.map((directive) => directive.replace(/-(?:elem|attr)$/, ''));
  }, worker.url());
  expect(reached, 'requests the worker got out').toEqual([]);
  expect(refused).toEqual(expect.arrayContaining(['connect-src', 'script-src', 'worker-src', 'font-src']));

  const injected = await page.evaluate(() => {
    try {
      document.body.insertAdjacentHTML('beforeend', '<b>x</b>');
      return 'allowed';
    } catch {
      return 'blocked';
    }
  });
  expect(injected).toBe('blocked');
});

interface Sent {
  method: string;
  headers: Record<string, string>;
  body: string;
  /** The requests that had been answered when this one arrived. */
  answeredBefore: string[];
}

/**
 * Serves signed test data (with a throwaway key put into the page's script in place of the real public key)
 * and answers for the API, so that no real request leaves and nothing real is signed.
 */
async function stubServices(
  page: Page,
  origin: string,
  catalog: Catalog,
  options: { apiStatus?: number; powBits?: number; postDelayMs?: number } = {},
) {
  // 1 bit is below the floor on purpose: the page must still solve 16.
  const { apiStatus = 200, powBits = 1, postDelayMs = 0 } = options;
  const answered: string[] = [];
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const testKey = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString(
    'base64',
  );
  const files: Record<string, string> = {
    'config.json': JSON.stringify({
      schema: 1,
      submissionsPaused: false,
      powBits,
      minClientVersion: '1.0.0',
      message: null,
    }),
    'catalog.json': JSON.stringify(catalog),
  };
  const state = { env: 'production' as 'production' | 'staging', api: FAKE_API, sent: [] as Sent[] };

  await page.route('**/_astro/*.js', async (route) => {
    const response = await route.fetch();
    let body = await response.text();
    for (const ring of [publicKeys.production, publicKeys.staging]) {
      body = body.replaceAll(ring.current.publicKey, testKey);
    }
    await route.fulfill({ response, body });
  });
  await page.route(
    (url) => url.pathname === '/try/',
    async (route) => {
      const response = await route.fetch();
      let body = await response.text();
      const served = /data-api="([^"]*)"/.exec(body)?.[1] as string;
      state.env = /data-env="staging"/.test(body) ? 'staging' : 'production';
      if (/cf_subdomain/i.test(served)) body = body.replace(served, FAKE_API);
      else state.api = served;
      await route.fulfill({ response, body });
    },
  );
  await page.route('**/data/v1/{manifest.json,manifest.json.sig,config.json,catalog.json}', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() as string;
    const manifest = JSON.stringify({
      schema: 1,
      generatedAt: new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString(),
      keyId: publicKeys[state.env].current.keyId,
      files: Object.fromEntries(
        Object.entries(files).map(([file, text]) => [
          file,
          { sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) },
        ]),
      ),
    });
    const body =
      name === 'manifest.json'
        ? manifest
        : name === 'manifest.json.sig'
          ? sign(null, Buffer.from(manifest), privateKey).toString('base64')
          : (files[name] as string);
    return route.fulfill({ status: 200, body, contentType: 'application/json' });
  });
  await page.route(/\/v1\/snapshot$/, async (route) => {
    const request = route.request();
    const cors = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, DELETE',
      'Access-Control-Allow-Headers': 'authorization, content-type, x-keeprate-client, x-keeprate-pow',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    state.sent.push({
      method: request.method(),
      headers: await request.allHeaders(),
      body: request.postData() ?? '',
      answeredBefore: [...answered],
    });
    if (request.method() === 'POST') await new Promise((resolve) => setTimeout(resolve, postDelayMs));
    answered.push(request.method());
    if (request.method() === 'DELETE') return route.fulfill({ status: 204, headers: cors });
    const json =
      request.method() === 'GET'
        ? { ok: true, snapshot: { contributor: 137, n_installed: 34 } }
        : apiStatus === 200
          ? { ok: true, contributor: 137, day: '2026-12-25', refreshHours: 2 }
          : { ok: false, error: 'bad_request', message: 'invalid field: <img src=x>' };
    return route.fulfill({ status: request.method() === 'GET' ? 200 : apiStatus, headers: cors, json });
  });
  return state;
}

/** A catalog that knows a few skills of the home, one by each way of matching. */
async function catalogFor(home: ClaudeHome): Promise<Catalog> {
  const analysis = await analyze(optionsFor(home));
  // Matched by fingerprint: a skill that is in the .claude folder itself where the home has one.
  const tidy =
    analysis.skills.find((skill) => skill.name === 'tidy-commits') ??
    analysis.skills.find((skill) => skill.name === 'grill-me');
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    entries: tidy
      ? [
          {
            id: 'gh:orchard-labs/skills:skills/by-print',
            n: tidy.name,
            fp: tidy.fingerprint,
            r: 'orchard-labs/skills',
            p: 'skills/by-print',
            st: 1,
          },
        ]
      : [],
    plugins: {
      [pluginKey('kettle-market-labs/kettle-market', 'paperwork', 'pdf-wizard')]:
        'gh:kettle-market-labs/kettle-market:plugins/paperwork/skills/pdf-wizard',
    },
    locks: {
      [lockKey('orchard-labs/agent-skills', 'frontend-polish')]:
        'gh:orchard-labs/agent-skills:skills/frontend-polish',
    },
  };
}

/** Everything the user can see or a script can read in the page. */
const pageText = (page: Page) =>
  page.evaluate(() =>
    [
      document.documentElement.outerHTML,
      ...[...document.querySelectorAll('input, textarea')].map((input) => (input as HTMLInputElement).value),
      JSON.stringify(localStorage),
    ].join('\n'),
  );

/**
 * A demo home whose skills.sh skills are in ~/.agents only, with what each state of the checkbox must send:
 * without them, what core sees of a home where they are not linked; with them, what the CLI would send.
 */
async function reviewShare(page: Page, origin: string) {
  const home = await makeHome('demo');
  const catalog = await catalogFor(home);
  const linked = await analyze(optionsFor(home));
  await removeSkillsShLinks(home);
  const unlinked = await analyze(optionsFor(home));
  const json = (analysis: typeof linked) =>
    canonicalPayloadJson(buildSharePayload(analysis, matchCatalog(analysis, catalog), 'web/1.0.0'));
  const methods = (payload: string) =>
    (JSON.parse(payload) as { skills: { m: string }[] }).skills.map((skill) => skill.m).sort();
  const without = json(unlinked);
  const withThem = json(linked);
  expect(methods(without)).toEqual(['fp', 'plugin']);
  expect(methods(withThem)).toEqual(['fp', 'lock', 'plugin']);

  const services = await stubServices(page, origin, catalog);
  await openTry(page);
  await report(page, home);
  await expect(page.locator('#report th', { hasText: NOT_CONFIRMED })).toHaveCount(5);
  await page.getByRole('button', { name: 'Review what would be sent' }).click();
  await expect(page.locator('#consent')).toBeVisible();
  await expect(includeBox(page)).not.toBeChecked();
  await expect(page.locator('#agents-help')).toContainText('frontend-polish');
  return { services, without, withThem };
}

async function expectProof(post: Sent): Promise<void> {
  const secret = post.headers.authorization?.replace('KeepRate ', '') ?? '';
  const proof = await verifyPow({
    header: post.headers['x-keeprate-pow'],
    nowSeconds: Math.floor(Date.now() / 1000),
    publicInstallId: await publicInstallId(parseSecret(secret) as Uint8Array),
    bodyHashHex: await bodyHash(new TextEncoder().encode(post.body)),
    minBits: 16,
  });
  expect(proof).toMatchObject({ ok: true });
}

base('sharing shows the exact payload and sends it only on click', async ({ page, baseURL }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  const { services, without, withThem } = await reviewShare(page, new URL(baseURL as string).origin);

  // The ~/.agents skills are left out until the box is ticked, and the snapshot and its hash follow the box.
  await expectSnapshot(page, without);
  await includeBox(page).check();
  await expectSnapshot(page, withThem);
  await includeBox(page).uncheck();
  await expectSnapshot(page, without);
  await expect(page.locator('#target')).toContainText(`${services.api}/v1/snapshot`);
  await expect(page.locator('#consent')).toContainText('NOT sent: your files, transcripts, prompts');
  await expect(page.locator('#share-notes')).toContainText('already shared from the command line');
  await expectAccessible(page);
  expect(services.sent, 'nothing is sent before the click').toEqual([]);

  await page.getByRole('button', { name: 'Send this anonymous snapshot' }).click();
  await expect(page.locator('#sent')).toContainText("You're founding contributor #137", SLOW);

  expect(services.sent).toHaveLength(1);
  const [post] = services.sent as [Sent];
  expect(post.method).toBe('POST');
  expect(post.body).toBe(without);
  expect(post.headers['content-type']).toBe('application/json');
  expect(post.headers['x-keeprate-client']).toBe('web/1.0.0');
  expect(post.headers.cookie).toBeUndefined();
  const key = await page.locator('#delete-key').inputValue();
  expect(post.headers.authorization).toBe(`KeepRate ${key}`);
  await expectProof(post);
  const href = (await page
    .getByRole('link', { name: 'Receipt with your number' })
    .getAttribute('href')) as string;
  expect(decodeReceipt(new URL(href).hash)).toMatchObject({ ok: true, value: { f: 137 } });
  await expectAccessible(page);

  // The key is shown until it is confirmed as saved, and then never again.
  await expect(page.locator('#key-panel')).toBeVisible();
  await page.getByRole('button', { name: 'I saved it' }).click();
  await expect(page.locator('#key-panel')).toBeHidden();
  await page.reload();
  await expect(page.locator('#mine-state')).toContainText('Contributor #137');
  await expect(page.locator('#key-panel')).toBeHidden();
  expect(await page.locator('#delete-key').inputValue()).toBe('');

  await page.getByRole('button', { name: 'See what’s stored' }).click();
  await expect(page.locator('#stored')).toContainText('"contributor": 137');
  await page.getByRole('button', { name: 'Delete my data' }).click();
  await page.getByRole('button', { name: 'Yes, delete it' }).click();
  await expect(page.locator('#mine-status')).toContainText('Deleted: your snapshot on the server');
  await expect(page.locator('#mine-state')).toHaveText('This browser holds no delete key.');
  expect(await page.evaluate(() => localStorage.getItem('keeprate.try.identity'))).toBeNull();
  expect(services.sent.map((s) => s.method)).toEqual(['POST', 'GET', 'DELETE']);
  expect(services.sent[2]?.headers.authorization).toBe(`KeepRate ${key}`);

  // A saved key can be entered again, on this or another browser.
  await page.locator('#saved-key').fill('not a key');
  await page.getByRole('button', { name: 'Use this key' }).click();
  await expect(page.locator('#mine-status')).toContainText('not a KeepRate delete key');
  await page.locator('#saved-key').fill(key);
  await page.getByRole('button', { name: 'Use this key' }).click();
  await expect(page.getByRole('button', { name: 'Delete my data' })).toBeVisible();
  expect(problems).toEqual([]);
});

base('with the box ticked, the ~/.agents skills are sent too', async ({ page, baseURL }) => {
  const { services, withThem } = await reviewShare(page, new URL(baseURL as string).origin);
  await includeBox(page).check();
  await expectSnapshot(page, withThem);
  await expectAccessible(page);
  expect(services.sent, 'nothing is sent before the click').toEqual([]);

  await page.getByRole('button', { name: 'Send this anonymous snapshot' }).click();
  await expect(page.locator('#sent')).toContainText('#137', SLOW);
  expect(services.sent).toHaveLength(1);
  const [post] = services.sent as [Sent];
  expect(post.body).toBe(withThem);
  await expectProof(post);

  // The next review starts without them again.
  await page.getByRole('button', { name: 'Review what would be sent' }).click();
  await expect(page.locator('#consent')).toBeVisible();
  await expect(includeBox(page)).not.toBeChecked();
});

base('a rejected submission keeps no key and shows the server’s words as text', async ({ page, baseURL }) => {
  const home = await makeHome('demo');
  const services = await stubServices(page, new URL(baseURL as string).origin, await catalogFor(home), {
    apiStatus: 400,
  });
  await openTry(page);
  await report(page, home);
  await page.getByRole('button', { name: 'Review what would be sent' }).click();
  await page.getByRole('button', { name: 'Send this anonymous snapshot' }).click();
  await expect(page.locator('#share-status')).toContainText('HTTP 400, bad_request', SLOW);
  await expect(page.locator('#share-status')).toContainText('Nothing was stored.');
  await expect(page.locator('main img')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('keeprate.try.identity'))).toBeNull();
  expect(services.sent).toHaveLength(1);
});

base('no planted secret or private name leaves the page', async ({ page, context, baseURL }) => {
  const home = await makeHome('privacy-canaries');
  const catalog = await catalogFor(home);
  await removeSkillsShLinks(home);
  const requests: string[] = [];
  context.on('request', (request) => {
    requests.push(
      `${request.method()} ${request.url()} ${JSON.stringify(request.headers())} ${request.postData() ?? ''}`,
    );
  });
  const services = await stubServices(page, new URL(baseURL as string).origin, catalog);
  await openTry(page);
  await report(page, home);
  // Private names are shown to their owner, as the CLI does, and go no further.
  await expect(page.locator('#report')).toContainText(PRIVATE_SKILL);

  const href = (await page.locator('#receipt-link').getAttribute('href')) as string;
  const receipt = decodeReceipt(new URL(href).hash);
  expect(findCanaries(JSON.stringify(receipt))).toEqual([]);

  await page.getByRole('button', { name: 'Review what would be sent' }).click();
  await expect(page.locator('#consent')).toBeVisible();
  // With the most that can be shared.
  await includeBox(page).check();
  await expect(page.locator('#payload')).toContainText('frontend-polish');
  expect(findCanaries(await pageText(page))).toEqual([]);
  await page.getByRole('button', { name: 'Send this anonymous snapshot' }).click();
  await expect(page.locator('#sent')).toContainText('#137', SLOW);

  expect(findCanaries(await pageText(page))).toEqual([]);
  const posted = services.sent.map((s) => `${JSON.stringify(s.headers)} ${s.body}`).join('\n');
  expect(posted).toContain('gh:');
  for (const text of [posted, requests.join('\n')]) {
    expect(findCanaries(text)).toEqual([]);
    expect(text).not.toContain(PRIVATE_SKILL);
  }
});

const OLD_KEY = `kr1_${'A'.repeat(43)}`;
const OTHER_KEY = `kr1_${'B'.repeat(42)}A`;

/** As if this browser had shared before (or another tab had just stored a key). */
const rememberKey = (page: Page, secret: string, keySaved = true) =>
  page.evaluate((identity) => localStorage.setItem('keeprate.try.identity', JSON.stringify(identity)), {
    v: 1,
    secret,
    createdAt: '2026-12-01T00:00:00Z',
    contributor: 137,
    keySaved,
  });
const storedIdentity = (page: Page) =>
  page.evaluate(
    () =>
      JSON.parse(localStorage.getItem('keeprate.try.identity') ?? 'null') as {
        secret: string;
        keySaved?: boolean;
      } | null,
  );

/** Loads the page, makes the report and opens the consent screen. */
async function reviewed(page: Page, home: ClaudeHome): Promise<void> {
  await openTry(page);
  await report(page, home);
  await page.getByRole('button', { name: 'Review what would be sent' }).click();
  await expect(page.locator('#consent')).toBeVisible();
}

const send = (page: Page) => page.getByRole('button', { name: 'Send this anonymous snapshot' }).click();

async function deleteData(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Delete my data' }).click();
  await expect(page.getByRole('button', { name: 'Keep it' })).toBeFocused();
  await page.getByRole('button', { name: 'Yes, delete it' }).click();
}

const methods = (sent: Sent[]) => sent.map((request) => request.method);

// L2 of the /try/ review: a delete asked for during a send was undone by it.
base('cancel and delete drop a send that has not gone out', async ({ page, baseURL }) => {
  const home = await makeHome('demo');
  // So much work that it cannot end during the test: only ending the solving workers ends it.
  const services = await stubServices(page, new URL(baseURL as string).origin, await catalogFor(home), {
    powBits: 28,
  });
  await openTry(page);
  await rememberKey(page, OLD_KEY);
  await reviewed(page, home);

  await send(page);
  await expect(page.locator('#share-status')).toContainText('Solving', SLOW);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#share-status')).toHaveText('Nothing was sent.');

  await page.getByRole('button', { name: 'Review what would be sent' }).click();
  await send(page);
  await expect(page.locator('#share-status')).toContainText('Solving', SLOW);
  await deleteData(page);
  await expect(page.locator('#mine-status')).toContainText('Deleted', SLOW);
  await expect(page.locator('#mine-state')).toHaveText('This browser holds no delete key.');
  await page.waitForTimeout(1000);
  expect(methods(services.sent)).toEqual(['DELETE']);
  expect(await storedIdentity(page)).toBeNull();
  await expect(page.locator('#sent')).toBeEmpty();
});

base('delete waits for a send that is out, and then deletes what it stored', async ({ page, baseURL }) => {
  const home = await makeHome('demo');
  const services = await stubServices(page, new URL(baseURL as string).origin, await catalogFor(home), {
    postDelayMs: 2000,
  });
  await openTry(page);
  await rememberKey(page, OLD_KEY);
  await reviewed(page, home);
  await send(page);
  await expect(page.locator('#share-status')).toHaveText('Sending…', SLOW);
  await deleteData(page);
  await expect(page.locator('#mine-status')).toContainText('Deleted', SLOW);

  expect(methods(services.sent)).toEqual(['POST', 'DELETE']);
  expect(services.sent[1]?.answeredBefore).toEqual(['POST']);
  expect(await storedIdentity(page)).toBeNull();
  await expect(page.locator('#key-panel')).toBeHidden();
  await expect(page.locator('#sent')).toBeEmpty();
});

base('a delete in one tab drops a send that is waiting in another', async ({ context, baseURL }) => {
  const origin = new URL(baseURL as string).origin;
  const home = await makeHome('demo');
  const catalog = await catalogFor(home);
  const sender = await context.newPage();
  const deleter = await context.newPage();
  const fromSender = await stubServices(sender, origin, catalog, { powBits: 28 });
  const fromDeleter = await stubServices(deleter, origin, catalog);
  await openTry(sender);
  await rememberKey(sender, OLD_KEY);
  await reviewed(sender, home);
  await openTry(deleter);
  await send(sender);
  await expect(sender.locator('#share-status')).toContainText('Solving', SLOW);

  await deleteData(deleter);
  await expect(deleter.locator('#mine-status')).toContainText('Deleted', SLOW);
  await expect(sender.locator('#share-status')).toContainText('being deleted in another tab');
  await expect(sender.locator('#mine-state')).toHaveText('This browser holds no delete key.');
  expect(methods(fromSender.sent)).toEqual([]);
  expect(methods(fromDeleter.sent)).toEqual(['DELETE']);
  expect(await storedIdentity(sender)).toBeNull();
});

// L3 of the /try/ review: two tabs made two identities and stored two snapshots.
base('two tabs that share at once use one identity', async ({ context, baseURL }) => {
  const origin = new URL(baseURL as string).origin;
  const home = await makeHome('demo');
  const catalog = await catalogFor(home);
  const tabs = [await context.newPage(), await context.newPage()] as const;
  const services = [];
  for (const tab of tabs) {
    // Enough work that the second click comes while the first send is still being prepared.
    services.push(await stubServices(tab, origin, catalog, { powBits: 20 }));
    await reviewed(tab, home);
  }
  await Promise.all(tabs.map(send));
  for (const tab of tabs) await expect(tab.locator('#sent')).toContainText('#137', SLOW);

  const keys = services.flatMap((service) => service.sent.map((request) => request.headers.authorization));
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
  expect(keys[0]).toBe(`KeepRate ${(await storedIdentity(tabs[0]))?.secret}`);
  await tabs[1].getByRole('button', { name: 'I saved it' }).click();
  expect((await storedIdentity(tabs[0]))?.keySaved).toBe(true);
  await expect(tabs[0].locator('#key-panel')).toBeHidden();
});

base('“I saved it” marks only the key that was on the screen', async ({ page, baseURL }) => {
  const home = await makeHome('demo');
  await stubServices(page, new URL(baseURL as string).origin, await catalogFor(home));
  await reviewed(page, home);
  await send(page);
  await expect(page.locator('#key-panel')).toBeVisible(SLOW);
  // Stored from this page, which sends no storage event: as when another tab's news has not arrived.
  await rememberKey(page, OTHER_KEY, false);
  await page.getByRole('button', { name: 'I saved it' }).click();
  await expect(page.locator('#mine-status')).toContainText('no longer the one that was shown');
  expect(await storedIdentity(page)).toMatchObject({ secret: OTHER_KEY });
  expect((await storedIdentity(page))?.keySaved).not.toBe(true);
  await expect(page.locator('#delete-key')).toHaveValue(OTHER_KEY);
});

base('reading can be stopped, and started again', async ({ page }) => {
  const home = await makeHome('demo');
  await openTry(page);
  await page.locator('#claude-dir').setInputFiles(home.cfgDir);
  await page.evaluate(async () => {
    document.getElementById('run')?.click();
    // One turn of the loop: the worker has the files, and cannot have answered yet.
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.getElementById('stop')?.click();
  });
  await expect(page.locator('#status')).toHaveText('Stopped. Nothing was sent.');
  await page.waitForTimeout(1000);
  await expect(page.locator('#result')).toBeHidden();
  await expect(page.locator('#stop')).toBeHidden();
  await report(page, home);
});
