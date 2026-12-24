// `keeprate share` (spec 6.3): the printed payload, consent bound to its hash, the request, the answers.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  canonicalPayloadJson,
  decodeReceipt,
  MAX_PAYLOAD_BYTES,
  parseSecret,
  validatePayload,
} from '@keeprate/protocol';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { formatPayload } from '../src/commands/share';
import { CONSENT_PROMPT, PENDING, WONT_COUNT_YET } from '../src/copy';
import { locations } from '../src/paths';
import {
  API,
  catalogEntries,
  FakeWeb,
  identityFile,
  type RunOptions,
  runCli,
  SITE,
  testBuild,
  webFor,
} from './helpers';

let home: ClaudeHome;
beforeAll(async () => {
  home = await makeClaudeHome('demo');
});
afterAll(() => home.cleanup());
afterEach(async () => {
  const { configDir } = locations(home.env, process.platform);
  await rm(configDir, { recursive: true, force: true });
});

const posts = (web: FakeWeb) => web.requests.filter((r) => r.method === 'POST');
// A dumb terminal has no spinner, so that stderr can be compared exactly.
const yes: RunOptions = { stdinTTY: true, outTTY: true, answer: 'y', env: { TERM: 'dumb' } };
const dryRun = async (web: FakeWeb, options: RunOptions = {}) =>
  JSON.parse((await runCli(home, ['share', '--dry-run', '--json'], { web, ...options })).stdout);

describe('--dry-run', () => {
  it('prints the whole payload, its hash and what is not sent, and sends nothing', async () => {
    const web = webFor(home);
    const { code, stdout } = await runCli(home, ['share', '--dry-run'], { web });
    expect(code).toBe(0);
    const payload = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1));
    expect(validatePayload(payload).ok).toBe(true);
    const hash = createHash('sha256').update(canonicalPayloadJson(payload)).digest('hex');
    expect(stdout).toContain(hash);
    expect(stdout).toContain(`would be sent to ${API}/v1/snapshot`);
    expect(stdout).toContain('NOT sent: your transcripts, prompts, code, file paths, project names');
    expect(stdout).toContain('16-bit "network bucket"');
    expect(stdout).toContain(
      `Nothing was sent. To send exactly this: npx keeprate-cli share --confirm ${hash.slice(0, 16)}`,
    );
    expect(stdout).not.toContain(WONT_COUNT_YET);
    expect(posts(web)).toEqual([]);
    expect(existsSync(identityFile(home))).toBe(false);
  });

  it('says that the exact totals give away how many private skills there are', async () => {
    const hidden = home.expected.skills.slice(0, 3).map((skill) => skill.invokeName);
    const web = new FakeWeb({ now: home.now, entries: catalogEntries(home, hidden) });
    const { stdout } = await runCli(home, ['share', '--dry-run'], { web });
    const payload = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1));
    // The difference is exact even though "unmatched" is rounded, so the consent text must say so.
    expect(payload.totals.installed - payload.skills.length).toBeGreaterThan(0);
    expect(stdout).toContain('How many you have IS revealed: "totals" counts every skill exactly');
    expect(stdout).not.toContain('rounded count');
  });

  it('gives { payload, sha256 } for --json, with the exact bytes', async () => {
    const web = webFor(home);
    const { stdout } = await runCli(home, ['share', '--dry-run', '--json'], { web });
    const result = JSON.parse(stdout);
    expect(Object.keys(result)).toEqual(['payload', 'sha256']);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    const bytes = stdout.slice('{"payload":'.length, stdout.lastIndexOf(',"sha256"'));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(result.sha256);
    expect(result.payload).toMatchObject({
      v: 1,
      client: 'cli/1.0.0',
      window: 30,
      totals: { installed: 34, eligible: 28, used: 6 },
    });
    expect(result.payload.skills.length).toBeGreaterThan(20);
  });

  it('always uses the 30-day window and only catalog IDs', async () => {
    const web = webFor(home, { entries: [] });
    const { payload } = await dryRun(web);
    expect(payload).toMatchObject({ window: 30, skills: [] });
  });

  it('says when the snapshot will not count yet', async () => {
    const few = await makeClaudeHome('skillusage-fallbacks');
    try {
      const web = webFor(few);
      expect((await runCli(few, ['share', '--dry-run'], { web })).stdout).toContain(WONT_COUNT_YET);
      expect((await runCli(few, ['share', '--dry-run', '--json'], { web })).stderr).toBe(
        `${WONT_COUNT_YET}\n`,
      );
      const refused = await runCli(few, ['share'], { web, stdinTTY: true, outTTY: true, answer: 'n' });
      expect(refused.stdout).toContain(WONT_COUNT_YET);
    } finally {
      await few.cleanup();
    }
  });

  it('formats any payload as readable, equivalent JSON', async () => {
    const { payload } = await dryRun(webFor(home));
    expect(JSON.parse(formatPayload(payload))).toEqual(payload);
    // "The JSON above without whitespace" really is what is hashed and sent.
    expect(formatPayload(payload).replace(/\s/g, '')).toBe(canonicalPayloadJson(payload));
    const empty = { ...payload, skills: [] };
    expect(formatPayload(empty)).toContain('"skills": []');
  });
});

describe('consent', () => {
  const nothingSent = (web: FakeWeb) => {
    expect(posts(web)).toEqual([]);
    expect(existsSync(identityFile(home))).toBe(false);
  };

  it('without a terminal needs --confirm', async () => {
    for (const tty of [{}, { stdinTTY: true }, { outTTY: true }]) {
      const web = webFor(home);
      const result = await runCli(home, ['share'], { web, answer: 'y', ...tty });
      expect(result.code).toBe(5);
      expect(result.stderr).toMatch(/nothing was sent[\s\S]*share --confirm [0-9a-f]{16}/i);
      expect(result.questions).toEqual([]);
      nothingSent(web);
    }
  });

  it.each(['', 'n', 'N', 'no', 'maybe', 'yess', 'y please'])('treats the answer %j as no', async (answer) => {
    const web = webFor(home);
    const result = await runCli(home, ['share'], { web, stdinTTY: true, outTTY: true, answer });
    expect(result.code).toBe(5);
    expect(result.questions).toEqual([`${CONSENT_PROMPT} `]);
    expect(result.stderr).toBe('Nothing was sent.\n');
    nothingSent(web);
  });

  it.each(['y', 'Y', ' yes ', 'YES'])('sends after %j', async (answer) => {
    const web = webFor(home);
    const result = await runCli(home, ['share'], { web, stdinTTY: true, outTTY: true, answer });
    expect(result.code).toBe(0);
    expect(posts(web)).toHaveLength(1);
  });

  it.each(['0000000000000000', 'abc', 'zzzzzzzzzzzzzzzz', 'f'.repeat(65)])(
    'refuses --confirm %s',
    async (prefix) => {
      const web = webFor(home);
      const result = await runCli(home, ['share', '--confirm', prefix], { web });
      expect(result.code).toBe(5);
      nothingSent(web);
    },
  );

  it('accepts a prefix in either case, and does not ask again', async () => {
    const web = webFor(home);
    const { sha256 } = await dryRun(web);
    const result = await runCli(home, ['share', '--confirm', sha256.slice(0, 16).toUpperCase()], {
      web,
      ...yes,
    });
    expect(result.code).toBe(0);
    expect(result.questions).toEqual([]);
  });

  it('refuses when the payload changed after the review', async () => {
    const changing = await makeClaudeHome('demo');
    try {
      const web = webFor(changing);
      const dry = JSON.parse((await runCli(changing, ['share', '--dry-run', '--json'], { web })).stdout);
      await rm(path.join(changing.cfgDir, 'skills', 'doc-weaver'), { recursive: true });
      const result = await runCli(changing, ['share', '--confirm', dry.sha256.slice(0, 16)], { web });
      expect(result.code).toBe(5);
      expect(result.stderr).toContain('The payload changed since you reviewed it');
      expect(posts(web)).toEqual([]);
      expect(existsSync(identityFile(changing))).toBe(false);
    } finally {
      await changing.cleanup();
    }
  });
});

describe('sending', () => {
  it('sends exactly the reviewed bytes with the required headers', async () => {
    const web = webFor(home);
    const result = await runCli(home, ['share'], { web, ...yes });
    expect(result.code).toBe(0);
    const [request] = posts(web);
    const body = Buffer.from(request?.body ?? []);
    expect(body.length).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    const payload = JSON.parse(body.toString('utf8'));
    expect(body.toString('utf8')).toBe(canonicalPayloadJson(payload));
    expect(result.stdout).toContain(createHash('sha256').update(body).digest('hex'));
    expect(request?.url).toBe(`${API}/v1/snapshot`);
    expect(request?.headers).toMatchObject({
      'Content-Type': 'application/json',
      'Content-Length': String(body.length),
      'X-KeepRate-Client': 'cli/1.0.0',
      'User-Agent': 'keeprate-cli/1.0.0',
    });
    expect(request?.headers['X-KeepRate-PoW']).toMatch(/^v1\.\d+\.\d+$/);

    const identity = JSON.parse(await readFile(identityFile(home), 'utf8'));
    expect(identity).toEqual({
      v: 1,
      secret: identity.secret,
      createdAt: home.now.toISOString(),
      contributor: 1,
    });
    expect(parseSecret(identity.secret)).toBeDefined();
    expect(request?.headers.Authorization).toBe(`KeepRate ${identity.secret}`);
    expect(result.stdout + result.stderr).not.toContain(identity.secret);

    expect(result.stdout).toContain(
      `Thanks! You're founding contributor #1. Aggregates refresh every few hours → ${SITE}/leaderboard/`,
    );
    const link = result.stdout.match(/https:\/\/\S+\/r\/#(\S+)/)?.[1] as string;
    const receipt = decodeReceipt(link);
    expect(receipt.ok && receipt.value.f).toBe(1);
    // Only our site and our API were contacted, and nothing was redirected to.
    for (const r of web.requests)
      expect(r.url.startsWith(`${SITE}/data/v1/`) || r.url === `${API}/v1/snapshot`).toBe(true);
  });

  it('keeps the identity for the next share', async () => {
    const web = webFor(home);
    await runCli(home, ['share'], { web, ...yes });
    const first = JSON.parse(await readFile(identityFile(home), 'utf8'));
    web.contributor = 1000;
    const again = await runCli(home, ['share'], { web, ...yes });
    expect(again.stdout).toContain("Thanks! You're contributor #1001.");
    const second = JSON.parse(await readFile(identityFile(home), 'utf8'));
    expect(second).toEqual({ ...first, contributor: 1001 });
  });

  it('solves at least 16 bits and at most 28, whatever the config says', async () => {
    const web = webFor(home, { config: { powBits: 4 } });
    // The fake API requires 16 bits.
    expect((await runCli(home, ['share'], { web, ...yes })).code).toBe(0);
  });

  it('shows a spinner only on a terminal that can redraw', async () => {
    const web = webFor(home);
    const animated = await runCli(home, ['share'], { web, ...yes, env: { TERM: 'xterm' } });
    expect(animated.stderr).toContain('Solving the proof of work');
    const { sha256 } = await dryRun(web);
    for (const options of [{}, yes]) {
      const plain = await runCli(home, ['share', '--confirm', sha256], { web, ...options });
      expect(plain.code).toBe(0);
      expect(plain.stderr).toBe('');
    }
  });

  const answer = (status: number, body: string) => () => new Response(body, { status });
  const error = (code: string, message = 'x') => JSON.stringify({ ok: false, error: code, message });

  it.each([
    ['429', answer(429, error('too_many_requests'))],
    ['500', answer(500, error('internal'))],
    ['503', answer(503, error('paused'))],
    ['error 1027', answer(403, 'error code: 1027')],
    ['a redirect', answer(302, '')],
    ['an empty 200', answer(200, '')],
    ['a 200 without a number', answer(200, '{"ok":true}')],
    ['an oversized reply', answer(400, 'x'.repeat(300_000))],
    [
      'a dropped connection',
      () => {
        throw new TypeError('terminated');
      },
    ],
  ])('says it is pending on %s (exit 7)', async (_name, respond) => {
    const web = webFor(home);
    web.apiOverride = respond;
    const result = await runCli(home, ['share'], { web, ...yes });
    expect(result.code).toBe(7);
    expect(result.stderr).toBe(`${PENDING}\n`);
  });

  it.each([
    [
      400,
      error('bad_request', 'invalid field: skills[0].id'),
      'HTTP 400, bad_request: invalid field: skills[0].id',
    ],
    [401, error('unauthorized'), 'HTTP 401, unauthorized'],
    [403, error('pow_invalid'), 'HTTP 403, pow_invalid'],
    [413, 'not json', 'HTTP 413, error'],
    [404, '<html>nothing here</html>', 'HTTP 404, error'],
    [404, error('not_found'), 'does not accept submissions at this address'],
    [426, error('client_outdated'), 'too old to share. Run it again with: npx keeprate-cli@latest share'],
  ])('exits 6 on HTTP %s with a safe message', async (status, body, expected) => {
    const web = webFor(home);
    web.apiOverride = answer(status, body);
    const result = await runCli(home, ['share'], { web, ...yes });
    expect(result.code).toBe(6);
    expect(result.stderr).toContain(expected);
  });
});

describe('before anything is sent', () => {
  it('stops when submissions are paused, with the notice', async () => {
    const web = webFor(home, { config: { submissionsPaused: true, message: 'back on Friday' } });
    for (const argv of [['share'], ['share', '--dry-run']]) {
      const result = await runCli(home, argv, { web, ...yes });
      expect(result.code).toBe(7);
      expect(result.stderr).toContain('Notice: back on Friday\nSubmissions are paused right now.');
    }
    expect(posts(web)).toEqual([]);
  });

  it('stops when the client is too old', async () => {
    const web = webFor(home, { config: { minClientVersion: '1.0.1' } });
    const result = await runCli(home, ['share'], { web, ...yes });
    expect(result.code).toBe(6);
    expect(result.stderr).toContain('too old to share');
    expect(posts(web)).toEqual([]);
  });

  it('exits 3 without Claude data, without any request', async () => {
    const empty = await makeClaudeHome('empty');
    try {
      const web = webFor(empty);
      expect((await runCli(empty, ['share'], { web })).code).toBe(3);
      expect(web.requests).toEqual([]);
    } finally {
      await empty.cleanup();
    }
  });

  it('never calls a placeholder API origin, but can still dry-run', async () => {
    const build = testBuild();
    build.origins.production.api = 'https://keeprate-api.CF_SUBDOMAIN.workers.dev';
    const web = webFor(home);
    const result = await runCli(home, ['share'], { web, build, ...yes });
    expect(result.code).toBe(7);
    expect(result.stderr).toBe('API origin not configured in this build. Nothing was sent.\n');
    expect(web.requests).toEqual([]);
    const dry = await runCli(home, ['share', '--dry-run'], { web, build });
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain('the KeepRate API (not configured in this build)');
  });

  it('refuses to mix a custom site with the default API', async () => {
    const web = webFor(home);
    const env = { KEEPRATE_SITE: 'http://localhost:4321' };
    const result = await runCli(home, ['share'], { web, ...yes, env });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('set KEEPRATE_API as well');
    expect(web.requests).toEqual([]);
  });

  it('does not overwrite a damaged identity file', async () => {
    const file = identityFile(home);
    const fs = await import('node:fs/promises');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{"v":1,"secret":"nope"}');
    const web = webFor(home);
    const result = await runCli(home, ['share'], { web, ...yes });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('identity file is damaged');
    expect(await readFile(file, 'utf8')).toBe('{"v":1,"secret":"nope"}');
    expect(posts(web)).toEqual([]);
  });

  it('reports an identity it cannot create', async () => {
    const fs = await import('node:fs/promises');
    const blocked = path.join(home.home, 'blocked-config');
    await fs.writeFile(blocked, 'x');
    const web = webFor(home);
    const env = { XDG_CONFIG_HOME: blocked, APPDATA: blocked };
    const result = await runCli(home, ['share'], { web, ...yes, env });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/identity file \(E[A-Z]+\)|identity file/);
    expect(posts(web)).toEqual([]);
    await fs.rm(blocked);
  });
});
