// The catalog artifact of another workflow run (ADR-024): which run publish takes, and the gates its files
// must pass before they are signed.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBloom } from '@keeprate/protocol';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { CATALOG_MAX_BYTES } from '../src/catalog/build';
import { type ArtifactCheck, main } from '../src/catalog/verify-artifact';
import { REPO_ROOT } from '../src/lib/paths';
import {
  catalogFiles,
  FIXTURE_NOW,
  fakeFetch,
  type Handler,
  noSleep,
  originsFile,
  publicKeysFile,
  signedData,
  siteHandler,
  tempDir,
  writeAll,
} from './fixtures/a/helpers';

const SITE = 'https://site.example';
const STAGING_SITE = 'https://staging.site.example';
const ids = (count: number) => Array.from({ length: count }, (_, i) => `gh:owner/repo:skill-${i}`);

interface Artifact {
  catalog?: string;
  bloom?: Uint8Array;
  details?: string;
}

function artifact(entries: string[], over: Artifact = {}): string {
  const files = catalogFiles(entries);
  return writeAll(tempDir(), {
    'catalog.json': over.catalog ?? (files['catalog.json'] as string),
    'catalog-ids.bloom': over.bloom ?? (files['catalog-ids.bloom'] as Uint8Array),
    'catalog-details.json': over.details ?? '{"schema":1,"entries":{}}',
  });
}

async function live(entries: string[], site = SITE, env: 'production' | 'staging' = 'production') {
  return siteHandler(site, await signedData(catalogFiles(entries), { env }));
}

async function verify(dir: string, site: Handler, env: Record<string, string> = {}) {
  const outFile = join(tempDir(), 'artifact-check.json');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const code = await main(env, {
    dir,
    outFile,
    originsFile: originsFile(),
    publicKeysFile: publicKeysFile(),
    fetchImpl: fakeFetch(site).fetchImpl,
    sleep: noSleep,
    now: FIXTURE_NOW,
  });
  log.mockRestore();
  error.mockRestore();
  const check = JSON.parse(readFileSync(outFile, 'utf8')) as ArtifactCheck;
  return { code, failures: check.failures.join('; '), warnings: check.warnings.join('; ') };
}

describe('catalog:verify-artifact', () => {
  it('accepts a catalog about as large as the live one', async () => {
    const site = await live(ids(10));
    await expect(verify(artifact(ids(10)), site)).resolves.toEqual({ code: 0, failures: '', warnings: '' });
    await expect(verify(artifact(ids(8)), site)).resolves.toMatchObject({ code: 0 });
  });

  it('applies the drop gate against the live catalog of the environment being published', async () => {
    const result = await verify(artifact(ids(7)), await live(ids(10)));
    expect(result.code).toBe(1);
    expect(result.failures).toMatch(/dropped more than 20%: 10 live, 7 now/);

    const staging = await live(ids(10), STAGING_SITE, 'staging');
    await expect(verify(artifact(ids(7)), staging, { KR_ENV: 'staging' })).resolves.toMatchObject({
      code: 1,
    });
  });

  it('rejects malformed, oversized and inconsistent files', async () => {
    const site = await live(ids(2));
    const failures = async (dir: string) => (await verify(dir, site)).failures;
    const good = JSON.parse(catalogFiles(ids(2))['catalog.json'] as string);

    const badEntry = JSON.stringify({ ...good, entries: [{ ...good.entries[0], id: 'gh:a/b:<x>' }] });
    await expect(failures(artifact(ids(2), { catalog: badEntry }))).resolves.toMatch(
      /malformed or has an ID/,
    );
    const badKey = JSON.stringify({ ...good, plugins: { 'm|p|s': 'javascript:alert(1)' } });
    await expect(failures(artifact(ids(2), { catalog: badKey }))).resolves.toMatch(/1 IDs fail the ID rules/);
    const huge = ' '.repeat(CATALOG_MAX_BYTES + 1);
    await expect(failures(artifact(ids(2), { catalog: huge }))).resolves.toMatch(/limit 10000000/);
    await expect(failures(artifact([]))).resolves.toMatch(/the catalog is empty/);

    const extra = buildBloom([...ids(2), 'gh:mallory/x:y']);
    await expect(failures(artifact(ids(2), { bloom: extra }))).resolves.toMatch(/is not the filter/);
    const flipped = Uint8Array.from(buildBloom(ids(2)));
    flipped[flipped.length - 1] = (flipped.at(-1) as number) ^ 1;
    await expect(failures(artifact(ids(2), { bloom: flipped }))).resolves.toMatch(/is not the filter/);

    await expect(failures(artifact(ids(2), { details: '[]' }))).resolves.toMatch(/details.json is malformed/);
    const details = '{"schema":1,"entries":{"nope":{}}}';
    await expect(failures(artifact(ids(2), { details }))).resolves.toMatch(/1 IDs in catalog-details/);

    const empty = await failures(tempDir());
    expect(empty).toMatch(/catalog\.json is missing/);
    expect(empty).toMatch(/catalog-details\.json is missing/);
  });

  it('passes without a live catalog, fails when the site does not answer', async () => {
    await expect(verify(artifact(ids(1)), () => undefined)).resolves.toMatchObject({ code: 0 });
    const down = await verify(artifact(ids(1)), () => new Response('', { status: 500 }));
    expect(down.code).toBe(1);
    expect(down.failures).toMatch(/cannot compare with the live catalog/);
  });

  it('warns, and does not block the repair, when the live data does not verify', async () => {
    const dir = await signedData(catalogFiles(ids(10)));
    writeAll(dir, { 'catalog.json': '{}' });
    const result = await verify(artifact(ids(1)), siteHandler(SITE, dir));
    expect(result.code).toBe(0);
    expect(result.warnings).toMatch(/drop gate was skipped/);
  });
});

/** The script the build-site action runs on the list of catalog runs, taken from the action itself. */
function selectionScript(): string {
  const action = parse(readFileSync(join(REPO_ROOT, '.github/actions/build-site/action.yml'), 'utf8'));
  const step = (action.runs.steps as { name: string; run: string }[]).find((s) =>
    s.name.startsWith('Get the catalog'),
  );
  const script = /node -e '\n([\s\S]*?)\n'\)/.exec(step?.run ?? '')?.[1];
  if (!script) throw new Error('the build-site action no longer has an inline "node -e" selection');
  return script;
}

const REPOSITORY = 'owner/repo';
const runOf = (id: number, over: object = {}) => ({
  id,
  event: 'schedule',
  head_branch: 'main',
  conclusion: 'success',
  head_repository: { full_name: REPOSITORY },
  ...over,
});
const select = (runs: object[]) =>
  execFileSync(process.execPath, ['-e', selectionScript()], {
    input: JSON.stringify({ workflow_runs: runs }),
    env: { ...process.env, GITHUB_REPOSITORY: REPOSITORY },
    encoding: 'utf8',
  }).trim();

describe('the catalog run that publish takes (SR-36)', () => {
  const fork = { head_repository: { full_name: 'mallory/repo' } };

  it('passes over the pull request of a fork whose branch is called main', () => {
    expect(select([runOf(3, { event: 'pull_request', ...fork }), runOf(2), runOf(1)])).toBe('2');
  });

  it('requires the event, the repository, the branch and success', () => {
    const untrusted = [
      runOf(9, { event: 'pull_request' }),
      runOf(8, { event: 'push' }),
      runOf(7, fork),
      runOf(6, { head_repository: null }),
      runOf(5, { head_branch: 'feature' }),
      runOf(4, { conclusion: 'failure' }),
    ];
    expect(select(untrusted)).toBe('');
    expect(select([...untrusted, runOf(3, { event: 'workflow_dispatch' })])).toBe('3');
    expect(select([])).toBe('');
  });
});
