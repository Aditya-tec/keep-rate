// pnpm surface (env GITHUB_TOKEN, GITHUB_REPOSITORY): what a catalog or publish run found that the owner
// should look at (ADR-022, ADR-024). The repository is public, so what this writes (operator-review.json and one
// `ops` issue per kind) holds counts only, apart from the catalog IDs of canonical changes. No network
// buckets, setup signatures or IDs of review candidates: the owner reads those from a local run.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { REVIEW_FILE_NAME } from '../aggregate/run';
import type { ReviewCandidates } from '../aggregate/types';
import { CRAWL_REPORT } from '../catalog/types';
import { ARTIFACT_CHECK_FILE_NAME, type ArtifactCheck } from '../catalog/verify-artifact';
import { readJsonIfExists, writeJson } from '../lib/files';
import {
  commentOnIssue,
  createGitHub,
  createOpsIssue,
  type GitHubClient,
  type Issue,
  OPS_LABEL,
  updateIssue,
} from '../lib/github';
import { isMain, runMain } from '../lib/main';
import { JOBS_DIR } from '../lib/paths';
import { OPS_WARNINGS_FILE_NAME } from '../sitedata/run';

export const CANONICAL_ISSUE_TITLE = 'Catalog: canonical skill IDs changed';
export const WARNINGS_ISSUE_TITLE = 'Publish: warnings to review';
export const MAX_LISTED = 50;
export const SUMMARY_FILE_NAME = 'operator-review.json';
/** A closed issue is not opened again for the same findings for this long. */
export const QUIET_AFTER_CLOSE_MS = 7 * 86_400_000;

export interface Finding {
  title: string;
  /** What the finding is about: a different key is news, and gets a comment. */
  key: string;
  body: string;
}

const code = (value: unknown) => `\`${String(value).replaceAll('`', '').slice(0, 300)}\``;

function list(lines: readonly string[]): string {
  const shown = lines.slice(0, MAX_LISTED).map((line) => `- ${line}`);
  if (lines.length > MAX_LISTED) shown.push(`- and ${lines.length - MAX_LISTED} more`);
  return shown.join('\n');
}

/** What a publish run uploads. */
export interface Summary {
  generatedAt: string;
  /** null: the run did not get as far as aggregating. */
  reviewCandidates: { skills: number; identicalSetups: number } | null;
  /** Number of warnings by category. */
  warnings: Record<string, number>;
  canonicalChanges: number;
}

/** A fixed set of names, so that no text of a warning can reach a public place. */
function categoryOf(warning: string): string {
  if (/^badges: \d+ new badges deferred/.test(warning)) return 'badges deferred';
  if (/^badges: \d+ newest badges left out/.test(warning)) return 'badges left out';
  return 'other';
}

function canonicalChanges(outDir: string): { from: string; to: string }[] {
  const report = readJsonIfExists<{ canonicalChanges?: { from: string; to: string }[] }>(
    join(outDir, 'catalog', CRAWL_REPORT),
  );
  return report?.canonicalChanges ?? [];
}

export function summarize(outDir: string, now: Date): Summary {
  const review = readJsonIfExists<ReviewCandidates>(join(outDir, REVIEW_FILE_NAME));
  const ops = readJsonIfExists<{ warnings?: string[] }>(join(outDir, OPS_WARNINGS_FILE_NAME));
  const check = readJsonIfExists<ArtifactCheck>(join(outDir, ARTIFACT_CHECK_FILE_NAME));
  const categories = [
    ...(check?.failures ?? []).map(() => 'catalog artifact rejected'),
    ...(check?.warnings ?? []).map(() => 'catalog drop gate skipped'),
    ...(ops?.warnings ?? []).map((warning) => categoryOf(String(warning))),
  ];
  const warnings: Record<string, number> = {};
  for (const category of categories.sort()) warnings[category] = (warnings[category] ?? 0) + 1;
  return {
    generatedAt: now.toISOString(),
    reviewCandidates: review
      ? { skills: review.skills?.length ?? 0, identicalSetups: review.clusters?.length ?? 0 }
      : null,
    warnings,
    canonicalChanges: canonicalChanges(outDir).length,
  };
}

function canonicalFinding(outDir: string): Finding | undefined {
  const changes = canonicalChanges(outDir);
  if (changes.length === 0) return undefined;
  return {
    title: CANONICAL_ISSUE_TITLE,
    key: changes
      .map(({ from, to }) => `${from}>${to}`)
      .sort()
      .join('\n'),
    body:
      `The last crawl changed the canonical repository of ${changes.length} skills. Check that none was taken ` +
      'over (docs/RUNBOOK.md, "What needs review"), then close this issue.\n\n' +
      list(changes.map(({ from, to }) => `${code(from)} is now ${code(to)}`)),
  };
}

function warningsFinding({ warnings, reviewCandidates }: Summary): Finding | undefined {
  const counts = Object.entries(warnings);
  if (counts.length === 0) return undefined;
  const review = reviewCandidates
    ? [
        `Review candidates: ${reviewCandidates.skills} skills, ${reviewCandidates.identicalSetups} identical setups.`,
      ]
    : [];
  return {
    title: WARNINGS_ISSUE_TITLE,
    // Counts change from run to run; only a new kind of warning is news.
    key: counts.map(([category]) => category).join('\n'),
    body: [
      'A publish run reported warnings. Only counts are published; for the details see docs/RUNBOOK.md, ' +
        '"What needs review".',
      list(counts.map(([category, count]) => `${category}: ${count}`)),
      ...review,
    ].join('\n\n'),
  };
}

export function collectFindings(outDir: string, now: Date = new Date()): Finding[] {
  return [canonicalFinding(outDir), warningsFinding(summarize(outDir, now))].filter(
    (finding) => finding !== undefined,
  );
}

type ListedIssue = Issue & { state?: string; closed_at?: string | null };

export async function reportFinding(
  github: GitHubClient,
  repository: string,
  finding: Finding,
  now: Date,
  runUrl?: string,
): Promise<'opened' | 'updated' | 'unchanged' | 'quiet'> {
  const marker = `<!-- surface:${createHash('sha256').update(finding.key).digest('hex').slice(0, 16)} -->`;
  const body = [finding.body, ...(runUrl ? [`Run: ${runUrl}`] : []), marker].join('\n\n');
  const response = await github.request<ListedIssue[]>(
    `/repos/${repository}/issues?labels=${OPS_LABEL}&state=all&sort=created&direction=desc&per_page=100`,
  );
  const issues = response.notModified ? [] : response.data;
  const latest = issues.find((issue) => issue.title === finding.title && !issue.pull_request);
  if (latest?.state === 'open') {
    const news = !latest.body?.includes(marker);
    if (news) await commentOnIssue(github, repository, latest.number, `This changed.\n\n${finding.body}`);
    else if (latest.body === body) return 'unchanged';
    await updateIssue(github, repository, latest.number, { body });
    return news ? 'updated' : 'unchanged';
  }
  const closedFor = now.getTime() - Date.parse(latest?.closed_at ?? '');
  if (latest?.body?.includes(marker) && closedFor < QUIET_AFTER_CLOSE_MS) return 'quiet';
  await createOpsIssue(github, repository, finding.title, body);
  return 'opened';
}

export interface SurfaceDeps {
  outDir?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: Date;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  deps: SurfaceDeps = {},
): Promise<number> {
  const outDir = deps.outDir ?? join(JOBS_DIR, 'out');
  const now = deps.now ?? new Date();
  // Written first: the upload must not depend on GitHub's API answering.
  writeJson(join(outDir, SUMMARY_FILE_NAME), summarize(outDir, now));
  const findings = collectFindings(outDir, now);
  if (findings.length === 0) {
    console.log('surface: nothing for the owner to look at');
    return 0;
  }
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) {
    console.warn(
      `surface: ${findings.length} findings, but no GITHUB_TOKEN/GITHUB_REPOSITORY to report them`,
    );
    return 0;
  }
  const github = createGitHub({ token: env.GITHUB_TOKEN, fetchImpl: deps.fetchImpl, sleep: deps.sleep });
  const runUrl = env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : undefined;
  for (const finding of findings) {
    const outcome = await reportFinding(github, env.GITHUB_REPOSITORY, finding, now, runUrl);
    console.log(`surface: ${finding.title}: ${outcome}`);
  }
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
