// pnpm budget-guard (spec 8.2 step 2, ADR-010): keeps Pages deployments under 500 a month.
//
// VERIFY: GET /accounts/{account}/pages/projects/{project}/deployments?page=&per_page= (per_page at most
// 25), newest first, with `created_on` and `environment` ("production" or "preview") per deployment, and
// `result_info.total_pages`.
import { fetchWithRetry, type RetryOptions } from '../lib/fetch';
import { setOutput } from '../lib/files';
import { createGitHub, createOpsIssue, findOpsIssue, updateIssue } from '../lib/github';
import { isMain, runMain } from '../lib/main';
import { loadOrigins } from '../lib/origins';

export const SLOW_ABOVE = 400;
export const STOP_ABOVE = 480;
export const SLOW_HOURS_UTC = [0, 6, 12, 18];
export const BUDGET_ISSUE_TITLE = 'Publish paused: Pages deploy budget';

const PER_PAGE = 25;
const MAX_PAGES = 200;

const SLOT_MS = 6 * 3_600_000;

/**
 * Above SLOW_ABOVE there is one refresh per 6-hour UTC slot: at its opening hour, or later when nothing was
 * deployed in the slot yet, because GitHub often starts scheduled runs late.
 */
export function decide(
  count: number,
  hourUtc: number,
  deployedThisSlot: boolean,
): { proceed: boolean; reason: string } {
  if (count > STOP_ABOVE) {
    return {
      proceed: false,
      reason: `${count} deployments this month (over ${STOP_ABOVE}): refreshes stopped`,
    };
  }
  if (count > SLOW_ABOVE) {
    const proceed = SLOW_HOURS_UTC.includes(hourUtc) || !deployedThisSlot;
    const rule = `${count} deployments this month (over ${SLOW_ABOVE}): one refresh per 6-hour UTC slot`;
    return { proceed, reason: rule };
  }
  return { proceed: true, reason: `${count} deployments this month` };
}

export interface CountOptions {
  accountId: string;
  token: string;
  project: string;
  now: Date;
  fetchImpl?: typeof fetch | undefined;
  sleep?: RetryOptions['sleep'];
}

interface DeploymentsPage {
  success?: boolean;
  result?: { created_on?: string; environment?: string }[];
  result_info?: { total_pages?: number };
}

export interface DeploymentSummary {
  /** Deployments of any environment created since the start of the current UTC month. */
  count: number;
  /** A production deployment (not a staging preview) was created in the current 6-hour UTC slot. */
  deployedThisSlot: boolean;
}

/** Reads the Pages project's deployments of the current UTC month. */
export async function readDeployments(options: CountOptions): Promise<DeploymentSummary> {
  // The epoch starts at midnight UTC, so multiples of 6 hours are the 00, 06, 12 and 18 o'clock slots.
  const slotStart = Math.floor(options.now.getTime() / SLOT_MS) * SLOT_MS;
  let deployedThisSlot = false;
  const monthStart = Date.UTC(options.now.getUTCFullYear(), options.now.getUTCMonth(), 1);
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/pages/projects/${encodeURIComponent(options.project)}/deployments`;
  let count = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await fetchWithRetry(
      `${base}?page=${page}&per_page=${PER_PAGE}`,
      { headers: { authorization: `Bearer ${options.token}` } },
      { fetchImpl: options.fetchImpl, sleep: options.sleep },
    );
    const body = (await response.json().catch(() => ({}))) as DeploymentsPage;
    if (!response.ok || body.success !== true || !Array.isArray(body.result)) {
      throw new Error(`cannot list Pages deployments (HTTP ${response.status})`);
    }
    const recent = body.result.filter((d) => Date.parse(d.created_on ?? '') >= monthStart).length;
    count += recent;
    deployedThisSlot ||= body.result.some(
      (d) => d.environment !== 'preview' && Date.parse(d.created_on ?? '') >= slotStart,
    );
    const totalPages = body.result_info?.total_pages;
    // Newest first: a page with nothing from this month means the rest is older too.
    if (body.result.length === 0 || recent === 0 || (totalPages !== undefined && page >= totalPages)) break;
  }
  return { count, deployedThisSlot };
}

export interface BudgetDeps {
  now?: Date;
  fetchImpl?: typeof fetch;
  sleep?: RetryOptions['sleep'];
  originsFile?: string;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  deps: BudgetDeps = {},
): Promise<number> {
  const trigger = env.TRIGGER || env.GITHUB_EVENT_NAME || 'schedule';
  if (trigger !== 'schedule') {
    console.log(`trigger "${trigger}" always proceeds`);
    setOutput('proceed', 'true', env);
    return 0;
  }
  if (!env.CF_ACCOUNT_ID || !env.CF_TOKEN_PAGES) {
    throw new Error('missing environment variables: CF_ACCOUNT_ID, CF_TOKEN_PAGES');
  }
  const now = deps.now ?? new Date();
  // The Pages project name is the production hostname label (as in .github/actions/deploy-site).
  const project = new URL(loadOrigins('production', deps.originsFile).site).hostname.replace(
    /\.pages\.dev$/,
    '',
  );
  const { count, deployedThisSlot } = await readDeployments({
    accountId: env.CF_ACCOUNT_ID,
    token: env.CF_TOKEN_PAGES,
    project,
    now,
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
  });
  const { proceed, reason } = decide(count, now.getUTCHours(), deployedThisSlot);
  console.log(`${reason}; proceed=${proceed}`);
  setOutput('proceed', String(proceed), env);

  if (count > STOP_ABOVE) {
    if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) {
      console.warn('no GITHUB_TOKEN/GITHUB_REPOSITORY: cannot open the ops issue');
      return 0;
    }
    const github = createGitHub({ token: env.GITHUB_TOKEN, fetchImpl: deps.fetchImpl, sleep: deps.sleep });
    const body = `The deploy-budget guard stopped data refreshes: ${reason}. The published site stays live. Code changes and manual runs still deploy. See docs/RUNBOOK.md, "Deploy budget".`;
    const open = await findOpsIssue(github, env.GITHUB_REPOSITORY, BUDGET_ISSUE_TITLE);
    // Updating the body does not notify anyone again.
    if (open) await updateIssue(github, env.GITHUB_REPOSITORY, open.number, { body });
    else await createOpsIssue(github, env.GITHUB_REPOSITORY, BUDGET_ISSUE_TITLE, body);
  }
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
