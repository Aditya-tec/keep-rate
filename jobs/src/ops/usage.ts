// Spec 3.3: one UTC day's account usage against the free-plan alarm thresholds, via the GraphQL Analytics API.
//
// VERIFY: dataset and field names (workersInvocationsAdaptive, d1AnalyticsAdaptiveGroups,
// d1StorageAdaptiveGroups) and that an "Account Analytics: Read" token may query them on the free plan.
import { fetchWithRetry, type RetryOptions } from '../lib/fetch';

export const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';

/** Alarm thresholds (spec 3.3): 70% of the daily free limits, and CPU p99 above 7 ms. */
export const THRESHOLDS = {
  workerRequests: 70_000,
  d1RowsWritten: 70_000,
  d1RowsRead: 3_500_000,
  d1DatabaseBytes: 350_000_000,
  d1TotalBytes: 3_500_000_000,
  workerCpuP99Us: 7_000,
};

export interface Usage {
  workerRequests: number;
  workerCpuP99Us: number;
  d1RowsRead: number;
  d1RowsWritten: number;
  d1LargestDatabaseBytes: number;
  d1TotalBytes: number;
}

export interface UsageOptions {
  accountId: string;
  token: string;
  now: Date;
  fetchImpl?: typeof fetch | undefined;
  sleep?: RetryOptions['sleep'];
}

const WORKERS_QUERY = `query ($account: string!, $start: Time!, $end: Time!) {
  viewer { accounts(filter: { accountTag: $account }) {
    workersInvocationsAdaptive(limit: 1000, filter: { datetime_geq: $start, datetime_leq: $end }) {
      sum { requests }
      quantiles { cpuTimeP99 }
      dimensions { scriptName }
    }
  } }
}`;

const D1_QUERY = `query ($account: string!, $date: Date!) {
  viewer { accounts(filter: { accountTag: $account }) {
    d1AnalyticsAdaptiveGroups(limit: 1000, filter: { date_geq: $date, date_leq: $date }) {
      sum { rowsRead rowsWritten }
      dimensions { databaseId }
    }
    d1StorageAdaptiveGroups(limit: 1000, filter: { date_geq: $date, date_leq: $date }) {
      max { databaseSizeBytes }
      dimensions { databaseId }
    }
  } }
}`;

interface Row {
  sum?: { requests?: number; rowsRead?: number; rowsWritten?: number };
  max?: { databaseSizeBytes?: number };
  quantiles?: { cpuTimeP99?: number };
  dimensions?: { databaseId?: string; scriptName?: string };
}

async function query(
  options: UsageOptions,
  document: string,
  variables: Record<string, string>,
): Promise<Record<string, Row[]>> {
  const response = await fetchWithRetry(
    GRAPHQL_URL,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: document, variables: { account: options.accountId, ...variables } }),
    },
    { fetchImpl: options.fetchImpl, sleep: options.sleep, retries: 2 },
  );
  const body = (await response.json().catch(() => ({}))) as {
    data?: { viewer?: { accounts?: Record<string, Row[]>[] } };
    errors?: { message?: string }[] | null;
  };
  const account = body.data?.viewer?.accounts?.[0];
  if (!response.ok || body.errors?.length || !account) {
    const detail =
      body.errors
        ?.map((e) => e.message)
        .join('; ')
        .slice(0, 300) ?? '';
    throw new Error(`analytics query failed (HTTP ${response.status}) ${detail}`.trim());
  }
  return account;
}

export async function readUsage(options: UsageOptions): Promise<Usage> {
  const date = options.now.toISOString().slice(0, 10);
  const workers = await query(options, WORKERS_QUERY, {
    start: `${date}T00:00:00Z`,
    end: options.now.toISOString(),
  });
  const d1 = await query(options, D1_QUERY, { date });
  const invocations = workers.workersInvocationsAdaptive ?? [];
  const activity = d1.d1AnalyticsAdaptiveGroups ?? [];
  const sizes = (d1.d1StorageAdaptiveGroups ?? []).map((row) => row.max?.databaseSizeBytes ?? 0);
  const total = (values: number[]) => values.reduce((a, b) => a + b, 0);
  return {
    workerRequests: total(invocations.map((row) => row.sum?.requests ?? 0)),
    workerCpuP99Us: Math.max(0, ...invocations.map((row) => row.quantiles?.cpuTimeP99 ?? 0)),
    d1RowsRead: total(activity.map((row) => row.sum?.rowsRead ?? 0)),
    d1RowsWritten: total(activity.map((row) => row.sum?.rowsWritten ?? 0)),
    d1LargestDatabaseBytes: Math.max(0, ...sizes),
    d1TotalBytes: total(sizes),
  };
}

/** One line per threshold that the day's usage has passed. */
export function overThresholds(usage: Usage): string[] {
  const rows: [string, number, number][] = [
    ['Workers requests in the day', usage.workerRequests, THRESHOLDS.workerRequests],
    ['Workers CPU p99 (microseconds)', usage.workerCpuP99Us, THRESHOLDS.workerCpuP99Us],
    ['D1 rows read in the day', usage.d1RowsRead, THRESHOLDS.d1RowsRead],
    ['D1 rows written in the day', usage.d1RowsWritten, THRESHOLDS.d1RowsWritten],
    ['Largest D1 database (bytes)', usage.d1LargestDatabaseBytes, THRESHOLDS.d1DatabaseBytes],
    ['D1 storage total (bytes)', usage.d1TotalBytes, THRESHOLDS.d1TotalBytes],
  ];
  return rows
    .filter(([, value, limit]) => value > limit)
    .map(([what, value, limit]) => `${what}: ${value} (alarm above ${limit})`);
}
