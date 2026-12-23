// Raw DEFLATE (RFC 1951) in plain JavaScript, so receipts behave identically in Node 20.11, Workers and
// browsers. The decoder handles all block types and enforces the output cap while it inflates; the
// encoder emits one fixed-Huffman block with LZ77 matches, or stored blocks when that is smaller.
import type { Bytes } from './encoding';

export type InflateResult = { ok: true; bytes: Bytes } | { ok: false; reason: 'invalid' | 'too_large' };

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195,
  227, 258,
];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097,
  6145, 8193, 12289, 16385, 24577,
];
const DISTANCE_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Huffman {
  count: Uint16Array;
  symbol: Uint16Array;
  /** Unused code space: 0 for a complete code. */
  left: number;
}

class Failure {
  constructor(readonly reason: 'invalid' | 'too_large') {}
}

function invalid(): never {
  throw new Failure('invalid');
}

function huffman(lengths: Uint8Array): Huffman {
  const count = new Uint16Array(16);
  const symbol = new Uint16Array(lengths.length);
  for (const length of lengths) count[length] = (count[length] as number) + 1;
  let left = 0;
  if (count[0] !== lengths.length) {
    left = 1;
    for (let length = 1; length < 16; length++) {
      left = left * 2 - (count[length] as number);
      if (left < 0) invalid(); // over-subscribed
    }
  }
  const offsets = new Uint16Array(16);
  for (let length = 1; length < 15; length++) {
    offsets[length + 1] = (offsets[length] as number) + (count[length] as number);
  }
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i] as number;
    if (length === 0) continue;
    const at = offsets[length] as number;
    symbol[at] = i;
    offsets[length] = at + 1;
  }
  return { count, symbol, left };
}

let fixedTables: { literal: Huffman; distance: Huffman } | undefined;

function fixed(): { literal: Huffman; distance: Huffman } {
  if (!fixedTables) {
    const literal = new Uint8Array(288).fill(8);
    literal.fill(9, 144, 256);
    literal.fill(7, 256, 280);
    fixedTables = { literal: huffman(literal), distance: huffman(new Uint8Array(30).fill(5)) };
  }
  return fixedTables;
}

function inflate(data: Uint8Array, maxOutput: number): Bytes {
  const out = new Uint8Array(maxOutput);
  let written = 0;
  let pos = 0;
  let buffer = 0;
  let buffered = 0;

  const bits = (need: number): number => {
    let value = buffer;
    while (buffered < need) {
      if (pos >= data.length) invalid();
      value |= (data[pos++] as number) << buffered;
      buffered += 8;
    }
    buffer = value >>> need;
    buffered -= need;
    return value & ((1 << need) - 1);
  };

  const decode = (table: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length < 16; length++) {
      code |= bits(1);
      const count = table.count[length] as number;
      if (code - count < first) return table.symbol[index + code - first] as number;
      index += count;
      first = (first + count) * 2;
      code *= 2;
    }
    return invalid();
  };

  const reserve = (length: number): void => {
    if (written + length > maxOutput) throw new Failure('too_large');
  };

  const stored = (): void => {
    buffer = 0;
    buffered = 0;
    if (pos + 4 > data.length) invalid();
    const length = (data[pos] as number) | ((data[pos + 1] as number) << 8);
    const check = (data[pos + 2] as number) | ((data[pos + 3] as number) << 8);
    pos += 4;
    if ((length ^ 0xffff) !== check || pos + length > data.length) invalid();
    reserve(length);
    out.set(data.subarray(pos, pos + length), written);
    written += length;
    pos += length;
  };

  const compressed = (literal: Huffman, distance: Huffman): void => {
    for (;;) {
      const symbol = decode(literal);
      if (symbol === 256) return;
      if (symbol < 256) {
        reserve(1);
        out[written++] = symbol;
        continue;
      }
      const lengthCode = symbol - 257;
      if (lengthCode >= LENGTH_BASE.length) invalid();
      const length = (LENGTH_BASE[lengthCode] as number) + bits(LENGTH_EXTRA[lengthCode] as number);
      const distanceCode = decode(distance);
      const back = (DISTANCE_BASE[distanceCode] as number) + bits(DISTANCE_EXTRA[distanceCode] as number);
      if (back > written) invalid();
      reserve(length);
      for (let i = 0; i < length; i++, written++) out[written] = out[written - back] as number;
    }
  };

  const dynamic = (): void => {
    const literals = bits(5) + 257;
    const distances = bits(5) + 1;
    const codes = bits(4) + 4;
    if (literals > 286 || distances > 30) invalid();
    const codeLengths = new Uint8Array(19);
    for (let i = 0; i < codes; i++) codeLengths[CODE_LENGTH_ORDER[i] as number] = bits(3);
    const codeTable = huffman(codeLengths);
    if (codeTable.left !== 0) invalid();

    const lengths = new Uint8Array(literals + distances);
    let i = 0;
    while (i < lengths.length) {
      const symbol = decode(codeTable);
      if (symbol < 16) {
        lengths[i++] = symbol;
        continue;
      }
      let value = 0;
      let repeat: number;
      if (symbol === 16) {
        if (i === 0) invalid();
        value = lengths[i - 1] as number;
        repeat = 3 + bits(2);
      } else repeat = symbol === 17 ? 3 + bits(3) : 11 + bits(7);
      if (i + repeat > lengths.length) invalid();
      lengths.fill(value, i, i + repeat);
      i += repeat;
    }
    if (lengths[256] === 0) invalid(); // no end-of-block code

    // An incomplete code is only legal when it consists of a single one-bit code.
    const table = (part: Uint8Array): Huffman => {
      const built = huffman(part);
      if (built.left > 0 && part.length !== (built.count[0] as number) + (built.count[1] as number))
        invalid();
      return built;
    };
    compressed(table(lengths.subarray(0, literals)), table(lengths.subarray(literals)));
  };

  let last = 0;
  while (last === 0) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) stored();
    else if (type === 1) compressed(fixed().literal, fixed().distance);
    else if (type === 2) dynamic();
    else invalid();
  }
  if (pos !== data.length) invalid(); // trailing bytes
  return out.slice(0, written);
}

/** Inflates a raw DEFLATE stream of at most `maxOutput` bytes. Never throws. */
export function inflateRaw(data: Uint8Array, maxOutput: number): InflateResult {
  try {
    return { ok: true, bytes: inflate(data, maxOutput) };
  } catch (error) {
    return { ok: false, reason: error instanceof Failure ? error.reason : 'invalid' };
  }
}

function reverse(code: number, length: number): number {
  let out = 0;
  for (let i = 0; i < length; i++) out |= ((code >>> i) & 1) << (length - 1 - i);
  return out;
}

function deflateFixed(data: Uint8Array): Bytes {
  // Worst case: 9 bits per byte plus the block header and end-of-block code.
  const out = new Uint8Array(Math.ceil((data.length * 9 + 10) / 8));
  let size = 0;
  let buffer = 0;
  let buffered = 0;
  const write = (value: number, length: number): void => {
    buffer |= value << buffered;
    buffered += length;
    while (buffered >= 8) {
      out[size++] = buffer & 0xff;
      buffer >>>= 8;
      buffered -= 8;
    }
  };
  const symbol = (value: number): void => {
    if (value < 144) write(reverse(0x30 + value, 8), 8);
    else if (value < 256) write(reverse(0x190 + value - 144, 9), 9);
    else if (value < 280) write(reverse(value - 256, 7), 7);
    else write(reverse(0xc0 + value - 280, 8), 8);
  };

  const head = new Int32Array(1 << 15).fill(-1);
  const previous = new Int32Array(data.length);
  const hashAt = (i: number): number =>
    (((data[i] as number) << 10) ^ ((data[i + 1] as number) << 5) ^ (data[i + 2] as number)) & 0x7fff;
  const insert = (i: number): void => {
    if (i + 2 >= data.length) return;
    const h = hashAt(i);
    previous[i] = head[h] as number;
    head[h] = i;
  };

  write(1, 1); // final block
  write(1, 2); // fixed Huffman
  let i = 0;
  while (i < data.length) {
    let best = 0;
    let distance = 0;
    if (i + 2 < data.length) {
      const limit = Math.min(258, data.length - i);
      let candidate = head[hashAt(i)] as number;
      for (let tries = 64; candidate >= 0 && i - candidate <= 32768 && tries > 0; tries--) {
        let length = 0;
        while (length < limit && data[candidate + length] === data[i + length]) length++;
        if (length > best) {
          best = length;
          distance = i - candidate;
        }
        candidate = previous[candidate] as number;
      }
    }
    if (best < 3) {
      insert(i);
      symbol(data[i] as number);
      i++;
      continue;
    }
    let lengthCode = LENGTH_BASE.length - 1;
    while ((LENGTH_BASE[lengthCode] as number) > best) lengthCode--;
    symbol(257 + lengthCode);
    write(best - (LENGTH_BASE[lengthCode] as number), LENGTH_EXTRA[lengthCode] as number);
    let distanceCode = DISTANCE_BASE.length - 1;
    while ((DISTANCE_BASE[distanceCode] as number) > distance) distanceCode--;
    write(reverse(distanceCode, 5), 5);
    write(distance - (DISTANCE_BASE[distanceCode] as number), DISTANCE_EXTRA[distanceCode] as number);
    for (const end = i + best; i < end; i++) insert(i);
  }
  symbol(256);
  write(0, 7); // flush the last partial byte
  return out.slice(0, size);
}

function deflateStored(data: Uint8Array): Bytes {
  const blocks = Math.max(1, Math.ceil(data.length / 0xffff));
  const out = new Uint8Array(data.length + blocks * 5);
  let size = 0;
  for (let block = 0; block < blocks; block++) {
    const part = data.subarray(block * 0xffff, (block + 1) * 0xffff);
    out[size] = block === blocks - 1 ? 1 : 0;
    out[size + 1] = part.length & 0xff;
    out[size + 2] = part.length >>> 8;
    out[size + 3] = ~part.length & 0xff;
    out[size + 4] = (~part.length >>> 8) & 0xff;
    out.set(part, size + 5);
    size += part.length + 5;
  }
  return out;
}

/** Deterministic raw DEFLATE. */
export function deflateRaw(data: Uint8Array): Bytes {
  const packed = deflateFixed(data);
  const storedSize = data.length + 5 * Math.max(1, Math.ceil(data.length / 0xffff));
  return packed.length <= storedSize ? packed : deflateStored(data);
}
