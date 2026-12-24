// SR-11: unknown keys and wrong types are refused, and no error repeats a value from the request.
import { canonicalPayloadJson, type PayloadV1 } from '@keeprate/protocol';
import { describe, expect, it } from 'vitest';
import { clockedApp, type ErrorBody, harness, makePayload, submitRequest } from './helpers';

const CANARY = 'zz-canary-value';

/** A payload that may be bent into any shape. */
interface Loose {
  [key: string]: unknown;
  totals: Record<string, unknown>;
  skills: [Record<string, unknown>, Record<string, unknown>];
}

/** The canonical payload with one change. */
function changed(change: (p: Loose) => void): string {
  const copy = JSON.parse(canonicalPayloadJson(makePayload())) as Loose;
  change(copy);
  return JSON.stringify(copy);
}

const valid: PayloadV1 = makePayload();

const CASES: [string, string | Uint8Array, RegExp][] = [
  [
    'unknown top-level key',
    changed((p) => {
      p[CANARY] = CANARY;
    }),
    /^invalid field: \$ \(unknown_key\)$/,
  ],
  [
    'unknown skill key',
    changed((p) => {
      p.skills[1][CANARY] = 1;
    }),
    /^invalid field: skills\[1\] \(unknown_key\)$/,
  ],
  [
    'unknown totals key',
    changed((p) => {
      p.totals.extra = CANARY;
    }),
    /^invalid field: totals \(unknown_key\)$/,
  ],
  ['__proto__ key', canonicalPayloadJson(valid).replace('{"v":1', '{"__proto__":{},"v":1'), /unknown_key/],
  [
    'string for a number',
    changed((p) => {
      p.totals.installed = CANARY;
    }),
    /totals\.installed \(type\)/,
  ],
  [
    'number for a string',
    changed((p) => {
      p.client = 1;
    }),
    /client \(type\)/,
  ],
  [
    'object for skills',
    changed((p) => {
      p.skills = { CANARY } as never;
    }),
    /skills \(type\)/,
  ],
  [
    'missing key',
    changed((p) => {
      delete p.active;
    }),
    /active \(missing\)/,
  ],
  [
    'bad skill id',
    changed((p) => {
      p.skills[0].id = `${CANARY} !`;
    }),
    /skills\[0\]\.id \(pattern\)/,
  ],
  [
    'duplicate id',
    changed((p) => {
      p.skills[1] = p.skills[0];
    }),
    /skills\[1\]\.id \(duplicate\)/,
  ],
  [
    'out of range',
    changed((p) => {
      p.sources = 99;
    }),
    /sources \(range\)/,
  ],
  [
    'invariant',
    changed((p) => {
      p.totals.used = 999;
    }),
    /totals\.used \(invariant\)/,
  ],
  [
    'client not matching the header',
    changed((p) => {
      p.client = 'cli/2.0.0';
    }),
    /client \(client_mismatch\)/,
  ],
  ['array', '[1,2,3]', /\$ \(type\)/],
  ['null', 'null', /\$ \(type\)/],
  ['broken JSON', `{"v":1,"${CANARY}`, /^the body is not valid JSON$/],
  ['byte order mark', `\uFEFF${canonicalPayloadJson(valid)}`, /^the body is not valid JSON$/],
  ['invalid UTF-8', new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), /^the body is not valid JSON$/],
  ['empty body', '', /^the body is not valid JSON$/],
];

describe('strict validation (SR-11)', () => {
  it.each(CASES)('rejects %s without echoing input', async (_name, body, message) => {
    const { app, requested } = clockedApp();
    const h = harness();
    const response = await app.fetch(await submitRequest({ body }), h.env);
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).not.toContain(CANARY);
    expect(text).not.toContain('gh:');
    const parsed = JSON.parse(text) as ErrorBody;
    expect(parsed.error).toBe('bad_request');
    expect(parsed.message).toMatch(message);
    expect(h.executed).toEqual([]);
    expect(requested).toEqual([]);
  });
});
