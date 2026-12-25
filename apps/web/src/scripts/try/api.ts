// The three /v1/snapshot calls (spec 7.1) and what each answer means, as in the CLI.
import { formatAuthorizationHeader, sanitizeMessage, utf8Decode } from '@keeprate/protocol';
import { type Fetch, httpRequest } from './http';

export type ApiReply =
  | { kind: 'ok'; body: Record<string, unknown> | undefined }
  /** The API's own "nothing stored" answer. */
  | { kind: 'not_found' }
  /** 429, 5xx or Cloudflare error 1027: the server answered that it did not do it. */
  | { kind: 'busy' }
  /** A timeout or no connection: what happened is not known. */
  | { kind: 'no_answer' }
  | { kind: 'rejected'; status: number; code: string; message: string };

const MAX_REPLY_BYTES = 256 * 1024;
const OVER_QUOTA = /error(?:\s+code)?:?\s*1027/i;

function parseBody(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export interface Send {
  body?: Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
}

export async function callApi(
  fetcher: Fetch,
  api: string,
  method: 'GET' | 'POST' | 'DELETE',
  secret: string,
  send: Send = {},
): Promise<ApiReply> {
  let status: number;
  let text: string;
  try {
    const reply = await httpRequest(
      fetcher,
      `${api}/v1/snapshot`,
      {
        method,
        cache: 'no-store',
        headers: { Authorization: formatAuthorizationHeader(secret), ...send.headers },
        ...(send.body ? { body: send.body } : {}),
      },
      MAX_REPLY_BYTES,
    );
    status = reply.status;
    text = utf8Decode(reply.bytes) ?? '';
  } catch {
    return { kind: 'no_answer' };
  }
  const body = parseBody(text);
  // Only the API's own success status counts: a proxy or captive portal answering 200 to a DELETE confirms
  // nothing, and must not make the page throw away the delete key (SR-35).
  if (status === (method === 'DELETE' ? 204 : 200)) return { kind: 'ok', body };
  if (status === 404 && body?.error === 'not_found') return { kind: 'not_found' };
  if (status === 429 || status < 400 || status >= 500 || OVER_QUOTA.test(text)) return { kind: 'busy' };
  const code = typeof body?.error === 'string' && /^[a-z_]{1,40}$/.test(body.error) ? body.error : 'error';
  const message = typeof body?.message === 'string' ? sanitizeMessage(body.message) : '';
  return { kind: 'rejected', status, code, message };
}

export const rejection = (reply: { status: number; code: string; message: string }): string =>
  `The server rejected the request (HTTP ${reply.status}, ${reply.code}${reply.message ? `: ${reply.message}` : ''}).`;
