// Reading a body with a hard byte cap (SR-10). Headers are never trusted for the size.

/**
 * The whole body, or undefined as soon as it grows past `cap`; the rest is cancelled, so at most one
 * chunk beyond the cap is ever held. Stream errors (a client that hangs up) are thrown to the caller.
 */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  cap: number,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      // Not awaited: the reply must not depend on the peer acknowledging the cancel.
      reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
