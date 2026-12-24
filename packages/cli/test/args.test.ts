// The argument parser, --help/--version, exit code 2 and the server overrides (spec 6.1, 6.5, 6.7).
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseArgs } from '../src/args';
import { BUILD } from '../src/build-info';
import { resolveEndpoints } from '../src/origins';
import { API, runCli, SITE, STAGING_SITE, testBuild } from './helpers';

let home: ClaudeHome;
beforeAll(async () => {
  home = await makeClaudeHome('both-sources-merge');
});
afterAll(() => home.cleanup());

describe('usage', () => {
  it('prints help and the bare version', async () => {
    for (const argv of [['--help'], ['-h'], ['help'], ['share', '--help']]) {
      const { code, stdout } = await runCli(home, argv);
      expect(code).toBe(0);
      expect(stdout).toContain('Usage: npx keeprate-cli [command] [options]');
    }
    for (const argv of [['--version'], ['-v']]) {
      expect((await runCli(home, argv)).stdout).toBe('1.0.0\n');
    }
  });

  it.each([
    [['--yes'], 'Unknown option: --yes'],
    [['share', '--yes'], 'Unknown option: --yes'],
    [['frobnicate'], 'Unknown argument: frobnicate'],
    [['report', 'share'], 'Only one command at a time'],
    [['--window', '10'], '--window must be 7, 14 or 30'],
    [['--window'], '--window needs a value'],
    [['--config-dir', '--json'], '--config-dir needs a value'],
    [['--html='], '--html needs a value'],
    [['--json=1'], '--json takes no value'],
    [['share', '--window', '7'], '--window does not apply to "share"'],
    [['privacy', '--json'], '--json does not apply to "privacy"'],
    [['share', '--json'], 'share --json needs --dry-run'],
    [['share', '--dry-run', '--confirm', 'abc'], 'Use --dry-run or --confirm, not both'],
    [['--open', '--no-receipt'], '--open needs the receipt link'],
    [['--\u001b[31mred'], 'Unknown option: --?'],
  ])('rejects %j with exit code 2', async (argv, message) => {
    const { code, stdout, stderr } = await runCli(home, argv as string[]);
    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain(message.replace('--?', '--'));
    expect(stderr).toContain('Usage:');
    expect(stderr).not.toContain('\u001b');
  });

  it('reads both "--flag value" and "--flag=value"', () => {
    expect(parseArgs(['report', '--config-dir', 'a', '--config-dir=b', '--window', '14'])).toMatchObject({
      command: 'report',
      configDirs: ['a', 'b'],
      window: 14,
    });
    expect(parseArgs(['share', '--confirm=abcdef'])).toMatchObject({ command: 'share', confirm: 'abcdef' });
    expect(parseArgs([])).toMatchObject({ command: 'report', window: 30 });
  });
});

describe('server overrides', () => {
  const build = testBuild();

  it('uses the embedded origins by default', () => {
    expect(resolveEndpoints({}, build)).toMatchObject({
      site: SITE,
      api: API,
      apiConfigured: true,
      keyEnv: 'production',
      overrides: [],
      apiMissing: false,
    });
  });

  it('accepts the staging key and API only for the staging site', () => {
    expect(resolveEndpoints({ KEEPRATE_SITE: `${STAGING_SITE}/` }, build)).toMatchObject({
      site: STAGING_SITE,
      api: build.origins.staging.api,
      keyEnv: 'staging',
      apiMissing: false,
    });
    for (const site of [`https://evil.${new URL(STAGING_SITE).host}`, 'http://localhost:8788', SITE]) {
      expect(resolveEndpoints({ KEEPRATE_SITE: site }, build).keyEnv).toBe('production');
    }
    expect(resolveEndpoints({ KEEPRATE_SITE: 'http://127.0.0.1:1' }, build).apiMissing).toBe(true);
    expect(
      resolveEndpoints({ KEEPRATE_SITE: 'http://localhost:1', KEEPRATE_API: 'http://localhost:2' }, build),
    ).toMatchObject({ apiMissing: false, api: 'http://localhost:2' });
  });

  it('knows that the embedded API origin may still be the placeholder', () => {
    const placeholder = testBuild({
      origins: {
        ...build.origins,
        production: { site: SITE, api: 'https://keeprate-api.CF_SUBDOMAIN.workers.dev' },
      },
    });
    expect(resolveEndpoints({}, placeholder).apiConfigured).toBe(false);
    // Also when the same value comes through the URL parser, which lower-cases host names.
    expect(
      resolveEndpoints({ KEEPRATE_API: 'https://keeprate-api.CF_SUBDOMAIN.workers.dev' }, placeholder)
        .apiConfigured,
    ).toBe(false);
    expect(BUILD.origins.production.site).toBe(SITE);
  });

  it.each([
    'http://example.com',
    'ftp://localhost',
    'https://user:pass@example.com',
    'https://example.com/path',
    'https://example.com?x=1',
    'https://example.com/#x',
    'not a url',
    'http://localhost.example.com',
  ])('rejects %s with exit code 2', async (value) => {
    for (const name of ['KEEPRATE_SITE', 'KEEPRATE_API']) {
      const { code, stderr } = await runCli(home, [], { env: { [name]: value } });
      expect(code).toBe(2);
      expect(stderr).toContain(`${name} must be an HTTPS origin`);
    }
  });

  it('shows a warning banner on every run, on stderr', async () => {
    const env = { KEEPRATE_SITE: 'http://localhost:4321', NO_COLOR: '' };
    for (const argv of [['--version'], ['privacy'], []]) {
      const { code, stderr, stdout } = await runCli(home, argv, { env });
      expect(code).toBe(0);
      expect(stderr).toBe('WARNING: using non-default servers: KEEPRATE_SITE=http://localhost:4321\n');
      expect(stdout).not.toContain('WARNING');
    }
    const coloured = await runCli(home, ['--version'], { env, outTTY: true });
    expect(coloured.stderr).toContain('\u001b[33mWARNING');
  });
});
