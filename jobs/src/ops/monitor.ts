// pnpm monitor (spec 8.5): site headers, signed data freshness, API health and daily usage. Alerts are one
// `ops` issue that is updated while checks fail and closed when they pass again.
import { loadPublicKeys, type PublicKeys } from '../keys/public';
import { fetchWithRetry, type RetryOptions } from '../lib/fetch';
import {
  commentOnIssue,
  createGitHub,
  createOpsIssue,
  findOpsIssue,
  type GitHubClient,
  updateIssue,
} from '../lib/github';
import { openLiveData } from '../lib/live';
import { isMain, runMain } from '../lib/main';
import { type KrEnv, krEnv, loadOrigins, type Origins } from '../lib/origins';
import { overThresholds, readUsage } from './usage';

export const ISSUE_TITLE = 'Monitor: failing checks';
/** The budget guard can slow refreshes to every 6 hours (spec 8.5). */
export const MAX_DATA_AGE_MS = 7 * 3_600_000;
/** Usage is checked once a day (spec 8.5): by the runs of this UTC hour, over the whole previous day. */
export const USAGE_HOUR_UTC = 0;

export interface CheckResult {
  name: 'site' | 'data' | 'api' | 'usage';
  status: 'ok' | 'fail' | 'skipped';
  detail: string;
  /** Skipped this time, so an alarm that is already open stays open. */
  deferred?: boolean;
}

export interface CheckContext {
  env: KrEnv;
  origins: Origins;
  publicKeys: () => PublicKeys;
  now: Date;
  fetchImpl?: typeof fetch | undefined;
  sleep?: RetryOptions['sleep'];
  accountId?: string | undefined;
  analyticsToken?: string | undefined;
}

async function check(name: CheckResult['name'], body: () => Promise<string>): Promise<CheckResult> {
  try {
    return { name, status: 'ok', detail: await body() };
  } catch (error) {
    return { name, status: 'fail', detail: (error as Error).message.slice(0, 500) };
  }
}

async function get(context: CheckContext, url: string): Promise<Response> {
  const response = await fetchWithRetry(
    url,
    { headers: { 'user-agent': 'keeprate-monitor' } },
    { fetchImpl: context.fetchImpl, sleep: context.sleep, retries: 2, timeoutMs: 15_000 },
  ).catch(() => {
    throw new Error(`${url} is unreachable`);
  });
  await response.body?.cancel();
  if (response.status !== 200) throw new Error(`${url} returned HTTP ${response.status}`);
  return response;
}

export function checkSite(context: CheckContext): Promise<CheckResult> {
  return check('site', async () => {
    const response = await get(context, `${context.origins.site}/`);
    const missing = ['content-security-policy', 'strict-transport-security'].filter(
      (header) => !response.headers.get(header),
    );
    if (missing.length > 0) throw new Error(`missing headers: ${missing.join(', ')}`);
    return 'HTTP 200 with CSP and HSTS';
  });
}

export function checkData(context: CheckContext): Promise<CheckResult> {
  return check('data', async () => {
    const { manifest } = await openLiveData({
      site: context.origins.site,
      env: context.env,
      publicKeys: context.publicKeys(),
      now: context.now,
      fetchImpl: context.fetchImpl,
      sleep: context.sleep,
      retries: 2,
    });
    const age = context.now.getTime() - Date.parse(manifest.generatedAt);
    if (age >= MAX_DATA_AGE_MS) throw new Error(`data is stale: generated ${manifest.generatedAt}`);
    return `signature valid, generated ${manifest.generatedAt}`;
  });
}

export function checkApi(context: CheckContext): Promise<CheckResult> {
  return check('api', async () => {
    await get(context, `${context.origins.api}/v1/health`);
    return 'health returned HTTP 200';
  });
}

/** Best effort: without a token, or when the analytics API cannot be queried, the check is skipped. */
export async function checkUsage(context: CheckContext): Promise<CheckResult> {
  const { accountId, analyticsToken: token, now } = context;
  const skipped = (detail: string, deferred = true): CheckResult => ({
    name: 'usage',
    status: 'skipped',
    detail,
    deferred,
  });
  if (!token || !accountId) return skipped('no analytics token', false);
  if (now.getUTCHours() !== USAGE_HOUR_UTC) return skipped('checked once a day, in the 00:00 UTC hour');
  // The last millisecond of yesterday, so that the whole day is read.
  const end = new Date(Math.floor(now.getTime() / 86_400_000) * 86_400_000 - 1);
  try {
    const over = overThresholds(
      await readUsage({ accountId, token, now: end, fetchImpl: context.fetchImpl, sleep: context.sleep }),
    );
    const day = end.toISOString().slice(0, 10);
    if (over.length > 0) return { name: 'usage', status: 'fail', detail: `on ${day}: ${over.join('; ')}` };
    return { name: 'usage', status: 'ok', detail: `below the alarm thresholds on ${day}` };
  } catch (error) {
    return skipped((error as Error).message);
  }
}

export async function runChecks(context: CheckContext): Promise<CheckResult[]> {
  return Promise.all([checkSite(context), checkData(context), checkApi(context), checkUsage(context)]);
}

const marker = (names: string) => `<!-- failing:${names} -->`;

/** The usage failure an open issue still records, when this run did not check usage. */
function carriedUsage(results: CheckResult[], body: string | null | undefined): CheckResult[] {
  const deferred = results.some((r) => r.name === 'usage' && r.deferred);
  const detail = /^- \*\*usage\*\*: (.+)$/m.exec(body ?? '')?.[1];
  return deferred && detail ? [{ name: 'usage', status: 'fail', detail }] : [];
}

/** Opens, updates or closes the single monitor issue. */
export async function reportIssue(
  github: GitHubClient,
  repository: string,
  results: CheckResult[],
  now: Date,
): Promise<'opened' | 'updated' | 'closed' | 'none'> {
  const open = await findOpsIssue(github, repository, ISSUE_TITLE);
  const failing = [...results.filter((r) => r.status === 'fail'), ...carriedUsage(results, open?.body)];
  if (failing.length === 0) {
    if (!open) return 'none';
    await commentOnIssue(github, repository, open.number, `All checks pass again (${now.toISOString()}).`);
    await updateIssue(github, repository, open.number, { state: 'closed' });
    return 'closed';
  }
  const names = failing.map((r) => r.name).join(',');
  const list = failing.map((r) => `- **${r.name}**: ${r.detail}`).join('\n');
  const body = `The scheduled monitor found failing checks.\n\n${list}\n\nLast checked: ${now.toISOString()}\n\n${marker(names)}`;
  if (!open) {
    await createOpsIssue(github, repository, ISSUE_TITLE, body);
    return 'opened';
  }
  // Editing the body is silent; comment (which notifies) only when a different set of checks fails.
  if (!open.body?.includes(marker(names))) {
    await commentOnIssue(github, repository, open.number, `The failing checks changed.\n\n${list}`);
  }
  await updateIssue(github, repository, open.number, { body });
  return 'updated';
}

export interface MonitorDeps {
  now?: Date;
  fetchImpl?: typeof fetch;
  sleep?: RetryOptions['sleep'];
  originsFile?: string;
  publicKeysFile?: string;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  deps: MonitorDeps = {},
): Promise<number> {
  const target = krEnv(env.KR_ENV);
  const now = deps.now ?? new Date();
  const results = await runChecks({
    env: target,
    origins: loadOrigins(target, deps.originsFile),
    publicKeys: () => loadPublicKeys(deps.publicKeysFile),
    now,
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    accountId: env.CF_ACCOUNT_ID,
    analyticsToken: env.CF_TOKEN_ANALYTICS,
  });
  for (const result of results) console.log(`${result.status.padEnd(7)} ${result.name}: ${result.detail}`);

  const failed = results.some((r) => r.status === 'fail');
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) {
    console.warn('no GITHUB_TOKEN/GITHUB_REPOSITORY: not updating any issue');
    return failed ? 1 : 0;
  }
  const github = createGitHub({ token: env.GITHUB_TOKEN, fetchImpl: deps.fetchImpl, sleep: deps.sleep });
  // The issue is the alert; the run itself fails only when reporting fails.
  console.log(`issue: ${await reportIssue(github, env.GITHUB_REPOSITORY, results, now)}`);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
