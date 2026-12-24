// Spec 4.8 and 4.9: the two things built from an analysis that may leave the machine.
import {
  buildPayload,
  isClientId,
  type PayloadV1,
  RECEIPT_FLAGS,
  RECEIPT_MAX_CONTRIBUTOR,
  RECEIPT_MAX_ITEMS,
  type Receipt,
  type ReceiptItem,
  WINDOW_DAYS,
} from '@keeprate/protocol';
import type { MatchResult } from './match';
import type { Analysis, Skill } from './types';
import { byString } from './util';

/**
 * The payload of `keeprate share`. The share window is fixed, so share runs analyze() again with
 * `windowDays: 30` whatever window the report used.
 *
 * @param clientVersion "1.2.3" (sent as `cli/1.2.3`) or a full client id such as "web/1.2.3".
 */
export function buildSharePayload(analysis: Analysis, match: MatchResult, clientVersion: string): PayloadV1 {
  if (analysis.windowDays !== WINDOW_DAYS) throw new TypeError('share needs a 30-day analysis');
  const { installed, eligible, used } = analysis.totals;
  return buildPayload({
    client: isClientId(clientVersion) ? clientVersion : `cli/${clientVersion}`,
    observedDays: analysis.observedDays,
    activeDays: analysis.activeDays,
    sources: analysis.sources,
    totals: { installed, eligible, used },
    unmatched: match.unmatchedCount,
    skills: match.matched
      .filter(({ skillRef }) => !skillRef.disabled)
      .map(({ skillRef, id, method }) => ({
        id,
        used: skillRef.used,
        uses: skillRef.usesWindow ?? 0,
        eligible: skillRef.eligible,
        method,
      })),
  });
}

/** Most used first. Ties are broken by recency, then name, so the order never depends on the input. */
export function byUse(a: Skill, b: Skill): number {
  return (
    (b.usesWindow ?? 0) - (a.usesWindow ?? 0) ||
    (b.lifetimeCount ?? 0) - (a.lifetimeCount ?? 0) ||
    (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) ||
    byString(a.invokeName, b.invokeName)
  );
}

/** Most expensive first. */
export function byCost(a: Skill, b: Skill): number {
  return b.tokensEstimate - a.tokensEstimate || byString(a.invokeName, b.invokeName);
}

/**
 * The receipt fragment (never sent to a server): used skills by uses, then unused eligible ones by
 * tokens, at most 60. Private skills are included by fp8 only and render as "PRIVATE SKILL".
 * `uses` is the transcript count, 0 when unknown.
 */
export function buildReceipt(
  analysis: Analysis,
  options: { contributor?: number | undefined } = {},
): Receipt {
  const listed = analysis.skills.filter((s) => s.eligible && !s.disabled && !s.shadowed);
  const item = (skill: Skill, flags: number): ReceiptItem => [skill.fp8, skill.usesWindow ?? 0, flags];
  const items = [
    ...listed
      .filter((s) => s.used)
      .sort(byUse)
      .map((s) => item(s, RECEIPT_FLAGS.used | RECEIPT_FLAGS.eligible)),
    ...listed
      .filter((s) => !s.used)
      .sort(byCost)
      .map((s) => item(s, RECEIPT_FLAGS.eligible)),
  ];
  const receipt: Receipt = {
    v: 1,
    w: analysis.windowDays,
    i: analysis.totals.installed,
    e: analysis.totals.eligible,
    u: analysis.totals.used,
    t: analysis.tokensWasted,
    a: analysis.archetype,
    s: items.slice(0, RECEIPT_MAX_ITEMS),
  };
  const { contributor } = options;
  if (
    contributor !== undefined &&
    Number.isInteger(contributor) &&
    contributor >= 1 &&
    contributor <= RECEIPT_MAX_CONTRIBUTOR
  ) {
    receipt.f = contributor;
  }
  return receipt;
}
