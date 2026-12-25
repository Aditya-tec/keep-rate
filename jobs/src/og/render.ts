// satori (layout to SVG) then resvg (SVG to PNG), with the bundled OFL font only. Deterministic.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { renderAsync } from '@resvg/resvg-js';
import satori from 'satori';
import { JOBS_DIR } from '../lib/paths';
import { FONT_FAMILY, HEIGHT, type OgNode, WIDTH } from './templates';

// JetBrains Mono 2.304 (NL: no ligatures), SIL OFL 1.1 (assets/fonts/OFL.txt). From
// https://github.com/JetBrains/JetBrainsMono/releases/download/v2.304/JetBrainsMono-2.304.zip
// (zip sha256 6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf).
export const FONT_FILES = [
  {
    file: 'JetBrainsMonoNL-Regular.ttf',
    weight: 400,
    sha256: 'fb3b2575d7b0657359707993288f12a7360344d39387bb26050e276d61f6bd2a',
  },
  {
    file: 'JetBrainsMonoNL-Bold.ttf',
    weight: 700,
    sha256: '0198e841824025f8876e5c297f0b9b497ee8d6eb9969710a3328e1303f996ec3',
  },
] as const;

export const FONT_DIR = join(JOBS_DIR, 'assets', 'fonts');

export interface Font {
  name: string;
  data: Buffer;
  weight: 400 | 700;
  style: 'normal';
}

export function loadFonts(dir: string = FONT_DIR): Font[] {
  return FONT_FILES.map(({ file, weight, sha256 }) => {
    const data = readFileSync(join(dir, file));
    if (createHash('sha256').update(data).digest('hex') !== sha256) {
      throw new Error(`font checksum mismatch: ${file}`);
    }
    return { name: FONT_FAMILY, data, weight, style: 'normal' };
  });
}

export function renderSvg(node: OgNode, fonts: Font[]): Promise<string> {
  return satori(node as never, { width: WIDTH, height: HEIGHT, fonts });
}

export async function renderPng(node: OgNode, fonts: Font[]): Promise<Buffer> {
  const rendered = await renderAsync(await renderSvg(node, fonts), { font: { loadSystemFonts: false } });
  return rendered.asPng();
}

/** A hand-written SVG (a report chart) to PNG, with the bundled font only. */
export async function svgToPng(svg: string): Promise<Buffer> {
  const rendered = await renderAsync(svg, {
    font: {
      loadSystemFonts: false,
      fontFiles: FONT_FILES.map(({ file }) => join(FONT_DIR, file)),
      defaultFontFamily: 'JetBrains Mono NL',
    },
  });
  return rendered.asPng();
}

// The hash of what produced an image travels inside it (a PNG tEXt chunk), so an image restored from a
// CI cache can be skipped even without jobs/.cache/og-hashes.json.
const KEYWORD = 'kr-og';
/** Signature (8) plus the IHDR chunk (4 + 4 + 13 + 4). */
const AFTER_IHDR = 33;

export function tagPng(png: Buffer, hash: string): Buffer {
  const body = Buffer.from(`tEXt${KEYWORD}\0${hash}`, 'latin1');
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return Buffer.concat([png.subarray(0, AFTER_IHDR), chunk, png.subarray(AFTER_IHDR)]);
}

export function pngTag(png: Buffer): string | undefined {
  const prefix = `tEXt${KEYWORD}\0`;
  if (png.length < AFTER_IHDR + 4 + prefix.length) return undefined;
  const length = png.readUInt32BE(AFTER_IHDR);
  const body = png.subarray(AFTER_IHDR + 4, AFTER_IHDR + 8 + length).toString('latin1');
  return body.startsWith(prefix) ? body.slice(prefix.length) : undefined;
}
