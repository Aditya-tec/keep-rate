// What a run tells the owner (ADR-024). All of it is public: counts only, and the catalog IDs of canonical changes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { main as aggregate } from '../src/aggregate/run';
import { createGitHub } from '../src/lib/github';
import { REPO_ROOT } from '../src/lib/paths';
import {
  CANONICAL_ISSUE_TITLE,
  collectFindings,
  type Finding,
  MAX_LISTED,
  main,
  QUIET_AFTER_CLOSE_MS,
  reportFinding,
  SUMMARY_FILE_NAME,
  summarize,
  WARNINGS_ISSUE_TITLE,
} from '../src/ops/surface';
import { main as sitedata } from '../src/sitedata/run';
import { fakeFetch, json, noSleep, tempDir, writeAll } from './fixtures/a/helpers';

const NOW = new Date('2026-12-25T12:00:00Z');
const change = (i: number) => ({ fp: `f${i}`, from: `gh:a/b:s${i}`, to: `gh:c/d:s${i}` });

/** The messages of compute.ts and sitedata/build.ts. */
const DEFERRED = (n: number) => `badges: ${n} new badges deferred (at most 200 a run)`;
const LEFT_OUT = (n: number) => `badges: ${n} newest badges left out to keep the site under 15000 files`;

function outputs(files: { changes?: number; warnings?: string[]; failures?: string[]; skipped?: string[] }) {
  return writeAll(tempDir(), {
    'catalog/crawl-report.json': JSON.stringify({
      canonicalChanges: Array.from({ length: files.changes ?? 0 }, (_, i) => change(i)),
    }),
    'ops-warnings.json': JSON.stringify({ warnings: files.warnings ?? [] }),
    'artifact-check.json': JSON.stringify({ failures: files.failures ?? [], warnings: files.skipped ?? [] }),
  });
}

interface Listed {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  closed_at?: string;
}

function issues(existing: Listed[]) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  const { fetchImpl } = fakeFetch((call) => {
    if (call.method === 'GET') return json(existing);
    writes.push({ method: call.method, path: call.url.pathname, body: call.body });
    return json({}, 201);
  });
  return { github: createGitHub({ token: 't', fetchImpl, sleep: noSleep }), fetchImpl, writes };
}

afterEach(() => vi.restoreAllMocks());

describe('collectFindings', () => {
  it('finds nothing in a quiet run, or in no run at all', () => {
    expect(collectFindings(outputs({}))).toEqual([]);
    expect(collectFindings(tempDir())).toEqual([]);
  });

  it('separates canonical changes from warnings and keeps long lists short', () => {
    const [canonical, warnings] = collectFindings(
      outputs({
        changes: MAX_LISTED + 5,
        warnings: [DEFERRED(3), LEFT_OUT(2), 'something new'],
        failures: ['x'],
        skipped: ['y'],
      }),
    ) as [Finding, Finding];
    expect(canonical.title).toBe(CANONICAL_ISSUE_TITLE);
    expect(canonical.body).toContain('`gh:a/b:s0` is now `gh:c/d:s0`');
    expect(canonical.body).toContain('- and 5 more');
    expect(warnings.title).toBe(WARNINGS_ISSUE_TITLE);
    expect(warnings.body).toContain(
      '- badges deferred: 1\n- badges left out: 1\n- catalog artifact rejected: 1\n' +
        '- catalog drop gate skipped: 1\n- other: 1',
    );
    expect(warnings.body).not.toContain('something new');
  });

  it('keys warnings by category, not by count', () => {
    const key = (warning: string) => collectFindings(outputs({ warnings: [warning] }))[0]?.key;
    expect(key(DEFERRED(3))).toBe(key(DEFERRED(4)));
    expect(key(DEFERRED(3))).not.toBe(key(LEFT_OUT(3)));
  });
});

describe('reportFinding', () => {
  const finding: Finding = { title: 'T', key: 'k', body: 'B' };
  const report = (existing: Listed[], over: Partial<Finding> = {}) => {
    const fake = issues(existing);
    return reportFinding(fake.github, 'o/r', { ...finding, ...over }, NOW).then((outcome) => ({
      outcome,
      writes: fake.writes.map((w) => `${w.method} ${w.path.replace('/repos/o/r/', '')}`),
      bodies: fake.writes.map((w) => (w.body as { body?: string }).body),
    }));
  };
  const opened = async () => (await report([])).bodies.at(-1) as string;

  it('opens one issue', async () => {
    await expect(report([])).resolves.toMatchObject({
      outcome: 'opened',
      writes: ['POST labels', 'POST issues'],
    });
  });

  it('leaves an open issue alone, and comments only when the findings change', async () => {
    const open: Listed = { number: 5, title: 'T', state: 'open', body: await opened() };
    await expect(report([open])).resolves.toMatchObject({ outcome: 'unchanged', writes: [] });
    await expect(report([open], { body: 'B, 2' })).resolves.toMatchObject({
      outcome: 'unchanged',
      writes: ['PATCH issues/5'],
    });
    await expect(report([open], { key: 'other' })).resolves.toMatchObject({
      outcome: 'updated',
      writes: ['POST issues/5/comments', 'PATCH issues/5'],
    });
  });

  it('does not reopen what was just closed, but does after a while or for news', async () => {
    const body = await opened();
    const closed = (ago: number): Listed => ({
      number: 5,
      title: 'T',
      state: 'closed',
      body,
      closed_at: new Date(NOW.getTime() - ago).toISOString(),
    });
    await expect(report([closed(1000)])).resolves.toMatchObject({ outcome: 'quiet', writes: [] });
    await expect(report([closed(QUIET_AFTER_CLOSE_MS + 1000)])).resolves.toMatchObject({ outcome: 'opened' });
    await expect(report([closed(1000)], { key: 'other' })).resolves.toMatchObject({ outcome: 'opened' });
  });
});

describe('surface', () => {
  it('reports with a token, only counts without one', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const outDir = outputs({ changes: 1 });
    await expect(main({}, { outDir })).resolves.toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 findings'));
    await expect(main({}, { outDir: tempDir() })).resolves.toBe(0);

    const fake = issues([]);
    const env = { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '7' };
    await expect(main(env, { outDir, fetchImpl: fake.fetchImpl, sleep: noSleep, now: NOW })).resolves.toBe(0);
    expect(JSON.stringify(fake.writes.at(-1)?.body)).toContain('/o/r/actions/runs/7');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('opened'));
  });
});

describe('what a publish run makes public', () => {
  /** Runs `surface` on a folder and returns the uploaded file, and everything it sent or printed. */
  async function published(outDir: string) {
    const printed: unknown[] = [];
    for (const method of ['log', 'warn'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => printed.push(...args));
    }
    const fake = issues([]);
    const env = { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' };
    await main(env, { outDir, fetchImpl: fake.fetchImpl, sleep: noSleep, now: NOW });
    const file = readFileSync(join(outDir, SUMMARY_FILE_NAME), 'utf8');
    return { file, all: [file, JSON.stringify(fake.writes), ...printed].join('\n') };
  }

  it('is counts only: no bucket numbers, signature prefixes or candidate IDs', async () => {
    const outDir = outputs({
      changes: 1,
      warnings: ['gh:secret/repo:hidden 2026-Q4:48151'],
      failures: ['48151'],
    });
    writeAll(outDir, {
      'review-candidates.json': JSON.stringify({
        skills: [{ id: 'gh:secret/repo:hidden', topNet: '2026-Q4:48151', nets: 2, installs: 31 }],
        clusters: [{ sig: 'deadbeef', installs: 22, size: 10, nets: 2 }],
      }),
    });
    const { file, all } = await published(outDir);
    expect(JSON.parse(file)).toEqual({
      generatedAt: NOW.toISOString(),
      reviewCandidates: { skills: 1, identicalSetups: 1 },
      warnings: { 'catalog artifact rejected': 1, other: 1 },
      canonicalChanges: 1,
    });
    expect(all).toContain('Review candidates: 1 skills, 1 identical setups.');
    expect(all).not.toMatch(/48151|deadbeef|gh:secret|\d{4}-Q\d/);
  });

  it('holds nothing of a real aggregate run but numbers', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = tempDir();
    const deps = { catalogDir: join(dir, 'catalog'), aggregateFile: join(dir, 'aggregate.json') };
    await aggregate(['--fixture'], { catalogDir: deps.catalogDir, outFile: deps.aggregateFile });
    await sitedata(['--fixture'], {}, { ...deps, webDir: join(dir, 'web') });
    const review = JSON.parse(readFileSync(join(dir, 'review-candidates.json'), 'utf8')) as {
      skills: { id: string; topNet: string }[];
      clusters: { sig: string }[];
    };
    const secrets = [
      ...review.skills.flatMap((s) => [s.id, s.topNet]),
      ...review.clusters.map((cluster) => cluster.sig),
    ];
    expect(secrets.length).toBeGreaterThan(2);

    const { file, all } = await published(dir);
    for (const secret of secrets) expect(all).not.toContain(secret);
    expect(summarize(dir, NOW).reviewCandidates).toEqual({
      skills: review.skills.length,
      identicalSetups: review.clusters.length,
    });
    expect(file).not.toMatch(/gh:|\d{4}-Q\d|fixture-/);
  });

  it('is the only file publish uploads for the owner', () => {
    const workflow = parse(readFileSync(join(REPO_ROOT, '.github/workflows/publish.yml'), 'utf8'));
    const uploads = Object.values(
      workflow.jobs as Record<string, { steps: { with?: Record<string, string> }[] }>,
    )
      .flatMap((job) => job.steps)
      .filter((step) => step.with?.name === 'operator-review');
    expect(uploads.map((step) => step.with?.path)).toEqual(Array(2).fill(`jobs/out/${SUMMARY_FILE_NAME}`));
  });
});
