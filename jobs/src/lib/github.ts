// A small GitHub REST client: conditional requests, rate limits, and the `ops` issue helpers.
import { fetchWithRetry, retryAfterMs, sleep } from './fetch';

export interface GitHubOptions {
  token?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  now?: (() => number) | undefined;
  /** Longest wait for a rate-limit reset before giving up. Default 15 minutes. */
  maxRateLimitWaitMs?: number | undefined;
}

export interface GitHubRequest {
  method?: 'GET' | 'POST' | 'PATCH' | undefined;
  body?: unknown;
  /** Sent as If-None-Match. A 304 answer does not count against the rate limit. */
  etag?: string | undefined;
}

export type GitHubResponse<T> =
  | { notModified: true; status: 304; etag: string | undefined }
  | { notModified: false; status: number; data: T; etag: string | undefined };

export class GitHubError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

export class GitHubRateLimitError extends GitHubError {
  constructor(status: number, waitMs: number) {
    super(`GitHub rate limit reached; it resets in ${Math.ceil(waitMs / 1000)} s`, status);
    this.name = 'GitHubRateLimitError';
  }
}

export interface GitHubClient {
  authenticated: boolean;
  request<T>(path: string, request?: GitHubRequest): Promise<GitHubResponse<T>>;
}

export const GITHUB_API = 'https://api.github.com';

export function createGitHub(options: GitHubOptions = {}): GitHubClient {
  const wait = options.sleep ?? sleep;
  const now = options.now ?? Date.now;
  const maxWait = options.maxRateLimitWaitMs ?? 15 * 60_000;

  /** How long to wait before repeating a throttled request; undefined when it was not throttled. */
  function throttleMs(response: Response, message: string): number | undefined {
    if (response.status !== 403 && response.status !== 429) return undefined;
    const retryAfter = retryAfterMs(response, now());
    if (retryAfter !== undefined) return retryAfter;
    if (response.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(response.headers.get('x-ratelimit-reset'));
      return Math.max(0, reset * 1000 - now()) + 1000;
    }
    if (response.status === 429 || /rate limit/i.test(message)) return 60_000;
    return undefined;
  }

  return {
    authenticated: Boolean(options.token),
    async request<T>(path: string, request: GitHubRequest = {}): Promise<GitHubResponse<T>> {
      const method = request.method ?? 'GET';
      const headers: Record<string, string> = {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'keeprate-jobs',
      };
      if (options.token) headers.authorization = `Bearer ${options.token}`;
      if (request.etag) headers['if-none-match'] = request.etag;
      if (request.body !== undefined) headers['content-type'] = 'application/json';
      const init: RequestInit = { method, headers };
      if (request.body !== undefined) init.body = JSON.stringify(request.body);

      for (let throttled = 0; ; throttled++) {
        const response = await fetchWithRetry(`${GITHUB_API}${path}`, init, {
          fetchImpl: options.fetchImpl,
          sleep: wait,
          // Writes are never repeated after a failure that may have been applied.
          retryNetworkErrors: method === 'GET',
          shouldRetry: (r) => method === 'GET' && r.status >= 500,
        });
        const etag = response.headers.get('etag') ?? undefined;
        if (response.status === 304) return { notModified: true, status: 304, etag: etag ?? request.etag };
        if (response.ok) {
          const data = (response.status === 204 ? undefined : await response.json()) as T;
          return { notModified: false, status: response.status, data, etag };
        }
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        const message = body.message ?? '';
        const delay = throttleMs(response, message);
        if (delay !== undefined) {
          if (delay > maxWait || throttled >= 3) throw new GitHubRateLimitError(response.status, delay);
          await wait(delay);
          continue;
        }
        throw new GitHubError(
          `GitHub ${method} ${path} failed (HTTP ${response.status}) ${message}`,
          response.status,
        );
      }
    },
  };
}

export interface Issue {
  number: number;
  title: string;
  body: string | null;
  pull_request?: unknown;
}

export const OPS_LABEL = 'ops';

/** The open `ops` issue with exactly this title (the same lookup as .github/actions/ops-issue). */
export async function findOpsIssue(
  github: GitHubClient,
  repository: string,
  title: string,
): Promise<Issue | undefined> {
  const response = await github.request<Issue[]>(
    `/repos/${repository}/issues?labels=${OPS_LABEL}&state=open&per_page=100`,
  );
  if (response.notModified) return undefined;
  return response.data.find((issue) => issue.title === title && !issue.pull_request);
}

export async function createOpsIssue(
  github: GitHubClient,
  repository: string,
  title: string,
  body: string,
): Promise<void> {
  try {
    await github.request(`/repos/${repository}/labels`, {
      method: 'POST',
      body: { name: OPS_LABEL, color: 'B60205', description: 'Operations alerts' },
    });
  } catch (error) {
    // 422: the label already exists.
    if (!(error instanceof GitHubError) || error.status !== 422) throw error;
  }
  await github.request(`/repos/${repository}/issues`, {
    method: 'POST',
    body: { title, body, labels: [OPS_LABEL] },
  });
}

export async function commentOnIssue(
  github: GitHubClient,
  repository: string,
  number: number,
  body: string,
): Promise<void> {
  await github.request(`/repos/${repository}/issues/${number}/comments`, { method: 'POST', body: { body } });
}

export async function updateIssue(
  github: GitHubClient,
  repository: string,
  number: number,
  patch: { body?: string; state?: 'open' | 'closed' },
): Promise<void> {
  await github.request(`/repos/${repository}/issues/${number}`, { method: 'PATCH', body: patch });
}
