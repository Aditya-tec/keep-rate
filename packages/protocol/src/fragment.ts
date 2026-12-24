// Spec 4.9: the receipt fragment `1.<base64url(deflate-raw(JSON))>` and the public share URL.
import { type ArchetypeKey, type Band, isArchetypeKey, isBand } from './archetype';
import { RECEIPT_MAX_ITEMS, RECEIPT_VERSION } from './constants';
import { deflateRaw, inflateRaw } from './deflate';
import { base64UrlDecode, base64UrlEncode, utf8Decode, utf8Encode } from './encoding';

export const RECEIPT_MAX_DECODED_BYTES = 64 * 1024;
export const RECEIPT_MAX_FRAGMENT_CHARS = 96 * 1024;
export const RECEIPT_MAX_COUNT = 9999; // i, e, u
export const RECEIPT_MAX_TOKENS = 10_000_000; // t
export const RECEIPT_MAX_USES = 1_000_000;
export const RECEIPT_MAX_CONTRIBUTOR = 1_000_000_000; // f
export const RECEIPT_WINDOWS = [7, 14, 30] as const;
export const RECEIPT_FLAGS = { used: 1, eligible: 2 } as const;

const FP8 = /^[0-9a-f]{16}$/;
const KEYS = ['v', 'w', 'i', 'e', 'u', 't', 'a', 'f', 's'];

export type ReceiptWindow = (typeof RECEIPT_WINDOWS)[number];
/** [fp8, uses, flags] */
export type ReceiptItem = [string, number, number];

export interface Receipt {
  v: 1;
  w: ReceiptWindow;
  /** installed */
  i: number;
  /** eligible */
  e: number;
  /** used */
  u: number;
  /** estimated tokens per turn from unused eligible skills */
  t: number;
  a: ArchetypeKey;
  /** contributor number, if known */
  f?: number;
  s: ReceiptItem[];
}

export type ReceiptFailure = 'compression' | 'format' | 'json' | 'schema' | 'too_large' | 'version';
export type ReceiptDecoding = { ok: true; value: Receipt } | { ok: false; reason: ReceiptFailure };

export interface ShareNumbers {
  i: number;
  e: number;
  u: number;
  t: number;
  f?: number | undefined;
}

function clamp(value: number, max: number): number {
  return value > 0 ? Math.min(Math.floor(value), max) : 0;
}

function isInt(value: unknown, min: number, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

function clampCounts(numbers: ShareNumbers): { i: number; e: number; u: number; t: number; f?: number } {
  const i = clamp(numbers.i, RECEIPT_MAX_COUNT);
  const e = Math.min(clamp(numbers.e, RECEIPT_MAX_COUNT), i);
  const u = Math.min(clamp(numbers.u, RECEIPT_MAX_COUNT), e);
  const t = clamp(numbers.t, RECEIPT_MAX_TOKENS);
  const { f } = numbers;
  return isInt(f, 1, RECEIPT_MAX_CONTRIBUTOR) ? { i, e, u, t, f } : { i, e, u, t };
}

/**
 * Counts are clamped and only the first 60 items are kept, so put the most important ones first.
 * Throws TypeError for a bad window, archetype or fp8 (programming errors).
 */
export function encodeReceipt(receipt: Receipt): string {
  if (!RECEIPT_WINDOWS.includes(receipt.w) || !isArchetypeKey(receipt.a)) {
    throw new TypeError('invalid receipt window or archetype');
  }
  const { f, ...counts } = clampCounts(receipt);
  const items = receipt.s.slice(0, RECEIPT_MAX_ITEMS).map(([hash, uses, flags]): ReceiptItem => {
    if (!FP8.test(hash)) throw new TypeError('invalid fp8');
    return [hash, clamp(uses, RECEIPT_MAX_USES), flags & 3];
  });
  const json = JSON.stringify({
    v: RECEIPT_VERSION,
    w: receipt.w,
    ...counts,
    a: receipt.a,
    ...(f === undefined ? {} : { f }),
    s: items,
  });
  return `${RECEIPT_VERSION}.${base64UrlEncode(deflateRaw(utf8Encode(json)))}`;
}

function checkReceipt(input: unknown): ReceiptDecoding {
  const bad: ReceiptDecoding = { ok: false, reason: 'schema' };
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return bad;
  const raw = input as Record<string, unknown>;
  if (raw.v !== RECEIPT_VERSION) return { ok: false, reason: 'version' };
  if (Object.keys(raw).some((key) => !KEYS.includes(key))) return bad;
  const { w, i, e, u, t, a, f, s } = raw;
  if (!(RECEIPT_WINDOWS as readonly unknown[]).includes(w)) return bad;
  if (!isInt(i, 0, RECEIPT_MAX_COUNT) || !isInt(e, 0, i) || !isInt(u, 0, e)) return bad;
  if (!isInt(t, 0, RECEIPT_MAX_TOKENS) || !isArchetypeKey(a)) return bad;
  if (f !== undefined && !isInt(f, 1, RECEIPT_MAX_CONTRIBUTOR)) return bad;
  if (!Array.isArray(s) || s.length > RECEIPT_MAX_ITEMS) return bad;
  const items: ReceiptItem[] = [];
  for (const item of s as unknown[]) {
    if (!Array.isArray(item) || item.length !== 3) return bad;
    const [hash, uses, flags] = item as unknown[];
    if (typeof hash !== 'string' || !FP8.test(hash)) return bad;
    if (!isInt(uses, 0, RECEIPT_MAX_USES) || !isInt(flags, 0, 3)) return bad;
    items.push([hash, uses, flags]);
  }
  const value: Receipt = { v: 1, w: w as ReceiptWindow, i, e, u, t, a, s: items };
  if (f !== undefined) value.f = f;
  return { ok: true, value };
}

/** Accepts "1.xxx" or "#1.xxx" (location.hash). Never throws. */
export function decodeReceipt(fragment: string): ReceiptDecoding {
  const fail = (reason: ReceiptFailure): ReceiptDecoding => ({ ok: false, reason });
  if (typeof fragment !== 'string') return fail('format');
  if (fragment.length > RECEIPT_MAX_FRAGMENT_CHARS) return fail('too_large');
  const match = /^#?(\d{1,4})\.([A-Za-z0-9_-]+)$/.exec(fragment);
  if (!match) return fail('format');
  if (match[1] !== String(RECEIPT_VERSION)) return fail('version');
  const packed = base64UrlDecode(match[2] as string);
  if (!packed) return fail('format');
  const inflated = inflateRaw(packed, RECEIPT_MAX_DECODED_BYTES);
  if (!inflated.ok) return fail(inflated.reason === 'too_large' ? 'too_large' : 'compression');
  const json = utf8Decode(inflated.bytes);
  if (json === undefined) return fail('json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return fail('json');
  }
  return checkReceipt(parsed);
}

/** Without trailing slashes. A loop: the regular expression /\/+$/ is quadratic on long runs of slashes. */
function originOf(siteOrigin: string): string {
  let end = siteOrigin.length;
  while (siteOrigin[end - 1] === '/') end--;
  return siteOrigin.slice(0, end);
}

export function receiptUrl(siteOrigin: string, receipt: Receipt): string {
  return `${originOf(siteOrigin)}/r/#${encodeReceipt(receipt)}`;
}

/** Spec 6.10: only `<origin>/r/#1.<base64url>` may be handed to the OS to open. */
export function isReceiptUrl(url: string, siteOrigin: string): boolean {
  const prefix = `${originOf(siteOrigin)}/r/#${RECEIPT_VERSION}.`;
  return url.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(url.slice(prefix.length));
}

/** `<origin>/c/<archetype>/<band>/?i=&e=&u=&t=[&f=]`. Integers only. */
export function shareUrl(
  siteOrigin: string,
  archetype: ArchetypeKey,
  band: Band,
  numbers: ShareNumbers,
): string {
  if (!isArchetypeKey(archetype) || !isBand(band)) throw new TypeError('invalid archetype or band');
  const { i, e, u, t, f } = clampCounts(numbers);
  const contributor = f === undefined ? '' : `&f=${f}`;
  return `${originOf(siteOrigin)}/c/${archetype}/${band}/?i=${i}&e=${e}&u=${u}&t=${t}${contributor}`;
}

/**
 * Reads a share query (a URLSearchParams or a "?i=..." string). Returns undefined unless i, e, u and t
 * are all plain integers; values are clamped. An unusable f is ignored.
 */
export function parseShareQuery(
  query: string | { get(name: string): string | null },
): ShareNumbers | undefined {
  let get: (name: string) => string | null | undefined;
  if (typeof query === 'string') {
    const pairs = query.replace(/^\?/, '').split('&');
    get = (name) => pairs.find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1);
  } else get = (name) => query.get(name);
  const read = (name: string): number | undefined => {
    const value = get(name);
    return typeof value === 'string' && /^\d{1,20}$/.test(value) ? Number(value) : undefined;
  };
  const i = read('i');
  const e = read('e');
  const u = read('u');
  const t = read('t');
  if (i === undefined || e === undefined || u === undefined || t === undefined) return undefined;
  return clampCounts({ i, e, u, t, f: read('f') });
}
