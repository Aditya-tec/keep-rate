import { platform } from './platform';

/** A byte array backed by a plain ArrayBuffer (usable directly as a fetch/Response/WebCrypto body). */
export type Bytes = Uint8Array<ArrayBuffer>;

export function utf8Encode(text: string): Bytes {
  return new platform.TextEncoder().encode(text);
}

/** Strict UTF-8 decode. Returns undefined for invalid input. A leading BOM is kept. */
export function utf8Decode(bytes: Uint8Array): string | undefined {
  try {
    return new platform.TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += (b < 16 ? '0' : '') + b.toString(16);
  return out;
}

const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function encodeWith(alphabet: string, bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = ((buffer << 8) | b) & 0xffffff;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += alphabet[(buffer >> bits) & 63];
    }
  }
  if (bits > 0) out += alphabet[(buffer << (6 - bits)) & 63];
  return out;
}

function decodeWith(alphabet: string, text: string): Bytes | undefined {
  if (text.length % 4 === 1) return undefined;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let pos = 0;
  for (const ch of text) {
    const value = alphabet.indexOf(ch);
    if (value < 0) return undefined;
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[pos++] = (buffer >> bits) & 0xff;
    }
  }
  return out;
}

/** base64url without padding. */
export function base64UrlEncode(bytes: Uint8Array): string {
  return encodeWith(URL_SAFE, bytes);
}

/** Decodes unpadded base64url. Returns undefined for any other character or an impossible length. */
export function base64UrlDecode(text: string): Bytes | undefined {
  return decodeWith(URL_SAFE, text);
}

/** Standard base64 with padding. */
export function base64Encode(bytes: Uint8Array): string {
  const out = encodeWith(STD, bytes);
  return out + '='.repeat((4 - (out.length % 4)) % 4);
}

/** Decodes standard base64; padding is optional but must be correct when present. */
export function base64Decode(text: string): Bytes | undefined {
  let end = text.length;
  if (text.endsWith('=')) {
    if (text.length % 4 !== 0) return undefined;
    end -= text.endsWith('==') ? 2 : 1;
  }
  return decodeWith(STD, text.slice(0, end));
}
