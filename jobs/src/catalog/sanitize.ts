import { capCombiningMarks } from '@keeprate/protocol';

export const DESCRIPTION_MAX = 300;

/** A description that is safe to show as text on the site: one line, no control or invisible characters. */
export function sanitizeDescription(text: string): string {
  const stripped = text
    // Whole escape sequences first, so their parameters do not survive as text.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control sequences is the point
    .replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|\[[0-?]*[ -/]*[@-~]?|[ -/]*[0-~]?)/g, '')
    .replace(/\s+/g, ' ')
    .replace(
      /[\p{Cc}\p{Default_Ignorable_Code_Point}\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu,
      '',
    );
  // Mark runs are capped before NFC, which is quadratic on them; after stripping, which can join two runs.
  const clean = capCombiningMarks(stripped)
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/gu, '?')
    // At most two combining marks per base character ("Zalgo" text).
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .trim();
  const points = Array.from(clean);
  return points.length > DESCRIPTION_MAX ? `${points.slice(0, DESCRIPTION_MAX - 1).join('')}…` : clean;
}
