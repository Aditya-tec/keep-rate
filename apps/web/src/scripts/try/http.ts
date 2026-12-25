// Every request of /try/ has a timeout, follows no redirect, sends no cookies and reads a capped body.

export const TIMEOUT_MS = 15_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpReply {
  status: number;
  bytes: Uint8Array<ArrayBuffer>;
}

export class TooLarge extends Error {
  override name = 'TooLarge';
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
      throw new TooLarge();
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
  fetcher: Fetch,
  url: string,
  init: RequestInit,
  maxBytes: number,
): Promise<HttpReply> {
  const response = await fetcher(url, {
    ...init,
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: response.status, bytes: await readCapped(response, maxBytes) };
}
