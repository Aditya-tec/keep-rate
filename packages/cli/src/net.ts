// The only place that uses the network (spec 6.5): our site's signed data and our API, nothing else.
// No redirects are followed, every request has a timeout and every body a size cap.
import { CliError, EXIT } from './errors';
import type { Endpoints } from './origins';

export const TIMEOUT_MS = 15_000;

/** The request did not produce a usable answer. Carries no URL and no body. */
export class NetworkError extends Error {
  override name = 'NetworkError';

  constructor(readonly reason: 'network' | 'too_large') {
    super(reason);
  }
}

export interface HttpRequest {
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  body?: Uint8Array<ArrayBuffer> | undefined;
  maxBytes: number;
}

export interface HttpReply {
  status: number;
  bytes: Uint8Array<ArrayBuffer>;
}

async function readCapped(response: Response, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new NetworkError('too_large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export async function httpRequest(
  io: { fetch: typeof fetch; build: { version: string } },
  endpoints: Endpoints,
  url: string,
  request: HttpRequest,
): Promise<HttpReply> {
  if (!url.startsWith(`${endpoints.site}/data/v1/`) && !url.startsWith(`${endpoints.api}/v1/`)) {
    throw new CliError(EXIT.unexpected, 'Refusing to contact an unknown address.');
  }
  try {
    const response = await io.fetch(url, {
      method: request.method ?? 'GET',
      headers: { 'User-Agent': `keeprate-cli/${io.build.version}`, ...request.headers },
      ...(request.body ? { body: request.body } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: response.status, bytes: await readCapped(response, request.maxBytes) };
  } catch (error) {
    if (error instanceof NetworkError) throw error;
    throw new NetworkError('network');
  }
}
