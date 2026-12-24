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

async function challengeFor(secret: string, body: Uint8Array): Promise<string> {
  const id = await publicInstallId(parseSecret(secret) as Uint8Array);
  return powChallenge(HOUR, id, await bodyHash(body));
}

const zeroBits = (challenge: string, n: number) =>
  leadingZeroBits(sha256Sync(utf8Encode(`${challenge}|${n}`)));

function firstNonce(accept: (n: number) => boolean): string {
  let n = 0;
  while (!accept(n)) n++;
  return formatPowHeader(HOUR, String(n));
}

/** A header that solves `other` but not `own`, so the rejection is certain and not merely likely. */
const onlySolves = (other: string, own: string) =>
  firstNonce((n) => zeroBits(other, n) >= 8 && zeroBits(own, n) < 8);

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
    const [secret, other] = [newSecret(), newSecret()];
    const pow = onlySolves(await challengeFor(other, bytes), await challengeFor(secret, bytes));
    expect(await submit(secret, pow)).toEqual(rejected);
    expect(await submit(other, pow)).toBe(200);
  });

  it('rejects a solution made for other bytes', async () => {
    const secret = newSecret();
    const other = await challengeFor(secret, utf8Encode(`${body} `));
    const pow = onlySolves(other, await challengeFor(secret, bytes));
    expect(await submit(secret, pow)).toEqual(rejected);
  });

  it('rejects one bit too few', async () => {
    const secret = newSecret();
    const own = await challengeFor(secret, bytes);
    expect(
      await submit(
        secret,
        firstNonce((n) => zeroBits(own, n) === 7),
      ),
    ).toEqual(rejected);
    expect(
      await submit(
        secret,
        firstNonce((n) => zeroBits(own, n) === 8),
      ),
    ).toBe(200);
  });

  it('rejects a missing or malformed header', async () => {
    const secret = newSecret();
    for (const header of [null, '', 'v2.1.1', `v1.${HOUR}.`, `v1.${HOUR}.-1`, `v1.${HOUR}.abc`]) {
      expect(await submit(secret, header), String(header)).toEqual(rejected);
    }
  });
});
