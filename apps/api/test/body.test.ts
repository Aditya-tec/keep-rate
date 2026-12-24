// SR-10: bodies over 32 KiB are refused without buffering beyond the cap, whatever the headers claim.
import { canonicalPayloadJson, MAX_PAYLOAD_BYTES } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { readCapped } from '../src/body';
import { clockedApp, errorOf, harness, makePayload, submitRequest } from './helpers';

const CHUNK = 8 * 1024;

/** An endless body that records how much of it was taken. */
function endless(chunk = CHUNK) {
  const seen = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.pulled += chunk;
        controller.enqueue(new Uint8Array(chunk).fill(0x61));
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, seen };
}

function chunks(...parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
}

describe('readCapped', () => {
  it('handles no body, small bodies and the exact cap', async () => {
    expect(await readCapped(null, 4)).toEqual(new Uint8Array(0));
    expect(new TextDecoder().decode(await readCapped(chunks('ab', 'cd'), 4))).toBe('abcd');
    expect(await readCapped(chunks('ab', 'cde'), 4)).toBeUndefined();
  });

  it('stops pulling once the cap is passed', async () => {
    const { stream, seen } = endless();
    expect(await readCapped(stream, MAX_PAYLOAD_BYTES)).toBeUndefined();
    expect(seen.pulled).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES + CHUNK);
    expect(seen.cancelled).toBe(true);
  });
});

describe('request size (SR-10)', () => {
  it('does not trust a small Content-Length', async () => {
    const { app } = clockedApp();
    const h = harness();
    const { stream, seen } = endless();
    const request = await submitRequest({ stream, headers: { 'Content-Length': '100' } });
    expect(await errorOf(await app.fetch(request, h.env))).toEqual([413, 'payload_too_large']);
    expect(seen.pulled).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES + 2 * CHUNK);
    expect(seen.cancelled).toBe(true);
    expect(h.rl.keys).toEqual([]);
    expect(h.executed).toEqual([]);
  });

  it.each([
    ['too large', String(MAX_PAYLOAD_BYTES + 1)],
    ['huge', '99999999999999999999'],
    ['missing', null],
    ['negative', '-1'],
    ['not a number', '12abc'],
  ])('rejects a %s Content-Length without reading', async (_name, value) => {
    const { app } = clockedApp();
    const h = harness();
    const { stream, seen } = endless();
    const request = await submitRequest({ stream, headers: { 'Content-Length': value } });
    expect(await errorOf(await app.fetch(request, h.env))).toEqual([413, 'payload_too_large']);
    expect(seen.pulled).toBe(0);
  });

  it('lets exactly 32768 bytes through this step', async () => {
    const { app } = clockedApp();
    const h = harness();
    const json = canonicalPayloadJson(makePayload());
    const padded = json + ' '.repeat(MAX_PAYLOAD_BYTES - json.length);
    expect((await app.fetch(await submitRequest({ body: padded }), h.env)).status).toBe(200);
    const over = await submitRequest({ body: `${padded} `, headers: { 'Content-Length': '32768' } });
    expect((await app.fetch(over, h.env)).status).toBe(413);
  });

  it('answers 400 when the client drops the connection mid-body', async () => {
    const { app } = clockedApp();
    const h = harness();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('connection reset'));
      },
    });
    const request = await submitRequest({ stream });
    expect(await errorOf(await app.fetch(request, h.env))).toEqual([400, 'bad_request']);
  });
});
