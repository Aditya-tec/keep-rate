// Catalog text is untrusted GitHub content. Names use protocol's sanitizeName; descriptions need a longer cap.
import { capCombiningMarks } from '@keeprate/protocol';

// Escape sequences go first so their printable tails don't survive.
const ANSI =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control sequences is the point
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]?|\x1b[ -/]*[0-~]?/g;
const INVISIBLE = /[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu;

/** Single line, no control, bidi or invisible characters, at most `max` code points. */
export function sanitizeDescription(text: string, max = 300): string {
  const stripped = text.replace(ANSI, '').replace(/\s+/gu, ' ').replace(INVISIBLE, '');
  // Mark runs are capped before NFC, which is quadratic on them.
  const clean = capCombiningMarks(stripped)
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/gu, '?')
    // At most two combining marks per character (docs/CONTRACTS.md: anti-"Zalgo").
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .trim();
  return Array.from(clean).slice(0, max).join('');
}

const XML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Safe in XML text and attribute values. Characters XML 1.0 forbids become "?". */
export function escapeXml(text: string): string {
  return text
    .replace(/[^\t\n\r\x20-\u{d7ff}\u{e000}-\u{fffd}\u{10000}-\u{10ffff}]/gu, '?')
    .replace(/[&<>"']/g, (c) => XML_ENTITIES[c] as string);
}
