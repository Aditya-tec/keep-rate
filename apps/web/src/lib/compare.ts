// "Compare with a friend" on share pages (spec 9.1, P1). Everything is worked out in the browser: a
// comparison link holds only whole numbers, and a pasted receipt link is decoded here, never fetched.
import {
  type ArchetypeKey,
  archetypeFor,
  type Band,
  decodeReceipt,
  parseShareQuery,
  RECEIPT_MAX_COUNT,
  RECEIPT_MAX_TOKENS,
  type ShareNumbers,
  shareUrl,
} from '@keeprate/protocol';
import { formatInt, formatPercent } from './format';

export type Entry = { ok: true; numbers: ShareNumbers } | { ok: false; message: string };

/** `vs=i,e,u,t`, the second setup of a comparison link: validated and clamped like the first (spec 4.9). */
export function parseVersus(value: string | null): ShareNumbers | undefined {
  const parts = value?.split(',');
  if (parts?.length !== 4 || !parts.every((part) => /^\d{1,20}$/.test(part))) return undefined;
  const [i, e, u, t] = parts;
  return parseShareQuery(`i=${i}&e=${e}&u=${u}&t=${t}`);
}

/** A whole receipt link, or just its part from `#`. Only the four totals are taken. */
export function fromReceiptLink(text: string): Entry {
  const trimmed = text.trim();
  const decoded = decodeReceipt(trimmed.slice(trimmed.lastIndexOf('#') + 1));
  if (!decoded.ok) {
    return {
      ok: false,
      message:
        decoded.reason === 'version'
          ? 'That receipt was made by a newer version of KeepRate. Reload this page, or type your numbers.'
          : 'That is not a whole receipt link. Copy all of it, or type your numbers.',
    };
  }
  const { i, e, u, t } = decoded.value;
  return { ok: true, numbers: { i, e, u, t } };
}

export interface Fields {
  installed: string;
  used: string;
  /** Empty: all installed skills. */
  eligible: string;
  /** Empty: not given. */
  tokens: string;
}

function whole(value: string, max: number): number | undefined {
  const text = value.trim();
  return /^\d{1,9}$/.test(text) && Number(text) <= max ? Number(text) : undefined;
}

export function fromFields({ installed, used, eligible, tokens }: Fields): Entry {
  const fail = (message: string): Entry => ({ ok: false, message });
  const i = whole(installed, RECEIPT_MAX_COUNT);
  const u = whole(used, RECEIPT_MAX_COUNT);
  if (i === undefined || u === undefined) {
    return fail('Enter the skills you have installed and the ones you used, as whole numbers.');
  }
  const e = eligible.trim() === '' ? i : whole(eligible, RECEIPT_MAX_COUNT);
  const t = tokens.trim() === '' ? 0 : whole(tokens, RECEIPT_MAX_TOKENS);
  if (e === undefined || t === undefined) return fail('The optional fields take whole numbers, or nothing.');
  if (e > i) return fail('Skills installed 14 days or more cannot be more than the skills installed.');
  if (u > e) return fail('Skills used cannot be more than the skills that could be used.');
  return { ok: true, numbers: { i, e, u, t } };
}

export interface SetupView {
  archetype: string;
  keep: string;
  rows: [label: string, value: string][];
}

export function setupView({ i, e, u, t }: ShareNumbers): SetupView {
  return {
    archetype: archetypeFor({ installed: i, eligible: e, used: u }).label,
    keep: e > 0 ? formatPercent(u / e) : '—',
    rows: [
      ['Skills installed', formatInt(i)],
      ['Used in the last 30 days', formatInt(u)],
      // No tokens with unused skills means the number was not given.
      ['Tokens per turn on unused', t === 0 && u < e ? '—' : `≈${formatInt(t)}`],
    ],
  };
}

/** `<share URL of the first setup>&vs=i,e,u,t`. The path, and so the preview image, stays the page's. */
export function compareUrl(
  site: string,
  pair: { key: ArchetypeKey; band: Band },
  first: ShareNumbers,
  second: ShareNumbers,
): string {
  const { i, e, u, t } = second;
  return `${shareUrl(site, pair.key, pair.band, first)}&vs=${[i, e, u, t].map(Math.trunc).join(',')}`;
}
