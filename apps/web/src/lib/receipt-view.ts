// What a receipt shows. Shared by the static example on `/`, the `/r/` page and the canvas image.
import { ARCHETYPES, type ArchetypeKey, archetypeFor, type Band, reachablePairs } from '@keeprate/protocol';
import { formatInt, formatPercent } from './format';

export type ItemState = 'kept' | 'void' | 'new';

export interface ViewItem {
  name: string;
  uses: number;
  state: ItemState;
  /** Not in the public catalog: shown as "PRIVATE SKILL". */
  isPrivate: boolean;
}

export interface ReceiptView {
  window: number;
  items: ViewItem[];
  /** Installed skills that are not listed. */
  more: number;
  totals: [label: string, value: string][];
  footerLine: string;
  host: string;
}

export const PRIVATE_NAME = 'PRIVATE SKILL';
export const HIDDEN_NAME = 'PUBLIC SKILL';
export const MARKS: Record<ItemState, string> = { kept: '✓', void: 'VOID', new: 'NEW' };
export const MARK_TEXT: Record<ItemState, string> = {
  kept: 'used',
  void: 'not used (void)',
  new: 'not used, installed less than 14 days ago',
};

/**
 * Whether a skill was used comes from the receipt's flag (`state`), never from `uses`: Claude Code's usage
 * counter alone can prove a use without a count in the window, so a used skill may have `uses` 0.
 */
const uncounted = (item: ViewItem): boolean => item.state === 'kept' && item.uses === 0;
export const usesMark = (item: ViewItem): string => (uncounted(item) ? '×—' : `×${item.uses}`);
export const usesText = (item: ViewItem): string => (uncounted(item) ? 'not counted' : String(item.uses));

export interface ReceiptInput {
  w: number;
  i: number;
  e: number;
  u: number;
  t: number;
  a: ArchetypeKey;
  f?: number | undefined;
  items: ViewItem[];
}

/** The pair used for the share page: the receipt's archetype when it has a page, else the computed one. */
export function sharePair(input: { i: number; e: number; u: number; a: ArchetypeKey }): {
  key: ArchetypeKey;
  band: Band;
} {
  const computed = archetypeFor({ installed: input.i, eligible: input.e, used: input.u });
  const exists = reachablePairs().some((pair) => pair.key === input.a && pair.band === computed.band);
  return { key: exists ? input.a : computed.key, band: computed.band };
}

export function receiptView(input: ReceiptInput, host: string): ReceiptView {
  const contributor =
    input.f === undefined ? '' : ` · ${input.f <= 1000 ? 'FOUNDING CONTRIBUTOR' : 'CONTRIBUTOR'} #${input.f}`;
  return {
    window: input.w,
    items: input.items,
    more: Math.max(0, input.i - input.items.length),
    totals: [
      ['ITEMS INSTALLED', formatInt(input.i)],
      ['ITEMS USED', formatInt(input.u)],
      ['KEEP RATE', input.e > 0 ? formatPercent(input.u / input.e) : '—'],
      ['TOKENS WASTED / TURN', `≈${formatInt(input.t)}`],
    ],
    footerLine: `${ARCHETYPES[input.a].toUpperCase()}${contributor}`,
    host,
  };
}

export const BARCODE_WIDTH = 240;

/** Bars derived from a hash, inside a BARCODE_WIDTH wide strip. */
export function barcodeBars(hash: Uint8Array): { x: number; w: number }[] {
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  for (let i = 0; x < BARCODE_WIDTH; i++) {
    const byte = hash[i % hash.length] ?? 0;
    const nibble = i < hash.length ? byte & 15 : byte >> 4;
    const w = Math.min(1 + (nibble & 3), BARCODE_WIDTH - x);
    bars.push({ x, w });
    x += w + 1 + (nibble >> 2);
  }
  return bars;
}
