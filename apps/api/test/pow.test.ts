// SR-16: the proof of work is bound to the hour, the install and the exact body, with enough bits.
import {
  bodyHash,
  canonicalPayloadJson,
  formatPowHeader,
  leadingZeroBits,
  parseSecret,
  powChallenge,
  powHour,
  publicInstallId,
  sha256Sync,
  utf8Encode,
} from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import {
  clockedApp,
  errorOf,
  harness,
  makePayload,
  newSecret,
  powFor,
  START,
  submitRequest,
} from './helpers';

const HOUR = powHour(START / 1000);
const body = canonicalPayloadJson(makePayload());
const bytes = utf8Encode(body);

async function submit(secret: string, pow: string | null): Promise<[number, string] | 200> {
  const { app } = clockedApp();
  const h = harness();
  const request = await submitRequest({ secret, body, headers: { 'X-KeepRate-PoW': pow } });
  const response = await app.fetch(request, h.env);
  if (response.status === 200) return 200;
  expect(h.rl.keys).toEqual([]);
  expect(h.executed).toEqual([]);
  return errorOf(response);
}

/** A nonce whose hash has exactly `zeroBits` leading zeros. */
async function nonceWith(secret: string, zeroBits: number): Promise<string> {
  const id = await publicInstallId(parseSecret(secret) as Uint8Array);
  const challenge = powChallenge(HOUR, id, await bodyHash(bytes));
  for (let n = 0; ; n++) {
    if (leadingZeroBits(sha256Sync(utf8Encode(`${challenge}|${n}`))) === zeroBits) return String(n);
  }
}

describe('proof of work (SR-16)', () => {
  const rejected = [403, 'pow_invalid'];

  it('accepts a solution for this hour, id and body', async () => {
    const secret = newSecret();
    expect(await submit(secret, await powFor(secret, bytes))).toBe(200);
  });

  it('rejects the wrong hour', async () => {
    const secret = newSecret();
    expect(await submit(secret, await powFor(secret, bytes, { hour: HOUR - 2 }))).toEqual(rejected);
    expect(await submit(secret, await powFor(secret, bytes, { hour: HOUR + 1 }))).toEqual(rejected);
  });

  it('rejects a solution made for another install', async () => {
    const other = newSecret();
    expect(await submit(newSecret(), await powFor(other, bytes))).toEqual(rejected);
  });

  it('rejects a solution made for other bytes', async () => {
    const secret = newSecret();
    const pow = await powFor(secret, utf8Encode(`${body} `), { bits: 16 });
    expect(await submit(secret, pow)).toEqual(rejected);
  });

  it('rejects one bit too few', async () => {
    const secret = newSecret();
    expect(await submit(secret, formatPowHeader(HOUR, await nonceWith(secret, 7)))).toEqual(rejected);
    expect(await submit(secret, formatPowHeader(HOUR, await nonceWith(secret, 8)))).toBe(200);
  });

  it('rejects a missing or malformed header', async () => {
    const secret = newSecret();
    for (const header of [null, '', 'v2.1.1', `v1.${HOUR}.`, `v1.${HOUR}.-1`, `v1.${HOUR}.abc`]) {
      expect(await submit(secret, header), String(header)).toEqual(rejected);
    }
  });
});
