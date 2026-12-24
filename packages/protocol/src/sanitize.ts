// Spec 6.6: every string from disk or network is untrusted before it is displayed.
import { MESSAGE_MAX_CHARS, NAME_MAX_CHARS } from './constants';
import { capCombiningMarks } from './text';

// Whole escape sequences, 7-bit (ESC x) and 8-bit (C1) forms: OSC; DCS/SOS/PM/APC; CSI; any other ESC.
// Terminators are optional (a string sequence also ends before the next ESC or at the end of the text), so
// every alternative can always finish and the expression never backtracks over long input.
const ANSI =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control sequences is the point
  /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x9c|\x1b\\)?|(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x9c|\x1b\\)?|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]?|\x1b[ -/]*[0-~]?/g;

// C0, DEL, C1, bidi controls, zero-width characters and every other default-ignorable (invisible) code point.
const INVISIBLE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\p{Default_Ignorable_Code_Point}]/gu;

function strip(text: string): string {
  return text.replace(ANSI, '').replace(INVISIBLE, '');
}

/**
 * A name that is safe to print: at most 64 code points of letters, digits, punctuation, symbols, spaces
 * and combining marks (Devanagari, Thai and others need them). At most two marks in a row are kept, so
 * that stacked "Zalgo" text cannot spill over other lines, and a leading mark (nothing to sit on) is
 * dropped.
 */
export function sanitizeName(name: string): string {
  // Capped after stripping: removing an invisible character can join two runs of marks.
  const clean = capCombiningMarks(strip(name))
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/gu, '?')
    .replace(/^\p{M}+/u, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1');
  return Array.from(clean).slice(0, NAME_MAX_CHARS).join('');
}

/** For config.message: printable ASCII only, at most 200 characters. */
export function sanitizeMessage(message: string): string {
  return strip(message)
    .replace(/[^\x20-\x7e]/gu, '?')
    .slice(0, MESSAGE_MAX_CHARS);
}
