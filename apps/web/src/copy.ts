// Appendix A strings (spec). The user-facing command is `npx keeprate-cli`; the binary is `keeprate`
// (docs/CONTRACTS.md, ADR-015). Keep in step with packages/cli/src/copy.ts.

export const TAGLINE = "Stars lie. Keep rate doesn't.";
export const COMMAND = 'npx keeprate-cli';
export const SHARE_COMMAND = 'npx keeprate-cli share';
export const REPO_URL = 'https://github.com/Aditya-tec/keep-rate';
export const ADVISORY_URL = `${REPO_URL}/security/advisories/new`;

export const CLI_HEADER = 'KeepRate · your Claude Code skills · last {window} days';
export const NO_DATA =
  'No Claude Code data found in {dir}. Have you used Claude Code on this machine? Try --config-dir <path>, or run "npx keeprate-cli doctor".';
export const TOO_NEW = '{n} skills were installed less than 14 days ago, too new to judge.';
export const TOKENS_LINE = 'Unused skills cost ≈{tokens} tokens on every turn (estimate).';
export const RECEIPT_LINE = 'Your Skill Receipt (opens in your browser, nothing is uploaded):';
export const SHARE_CTA =
  "Compare with everyone → npx keeprate-cli share   (you'll see exactly what's sent first)";
export const PRUNE_HINT = 'Prune safely → run /skill-doctor inside Claude Code';
export const CONSENT_PROMPT = 'Send this anonymous snapshot? Nothing else leaves your machine. [y/N]';
export const WONT_COUNT_YET =
  "Your logs cover fewer than 14 days or fewer than 5 active days, so this snapshot will be stored but won't count toward skill stats yet.";
export const SUCCESS =
  "Thanks! You're {label} #{n}. Aggregates refresh every few hours → {site}/leaderboard/";
export const PENDING =
  'The server is busy right now. Nothing was sent. Run "npx keeprate-cli share" again later.';

export const LEADERBOARD_NOTE =
  'Ranked by the lower bound of a 95% confidence interval. A keep rate is published once at least 25 contributors from 10+ networks have had a skill installed for 14+ days, and the skill is ranked from 50 contributors on 20+ networks. Low keep rate ≠ bad skill: some skills are situational. This measures habit, not quality.';

/** Ranking and badge bars (ADR-022). Must match jobs/src/aggregate/compute.ts; a jobs test checks it. */
export const RANK_MIN_N = 50;
export const RANK_MIN_NETS = 20;
export const BADGE_MIN_NETS = 3;

export const FOOTER_DISCLAIMER =
  'KeepRate is an independent open-source project and is not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of their owner.';

/** Default X post (editable on the receipt page). */
export function defaultShareText(values: { i: number; u: number; t: number; archetype: string }): string {
  const n = (value: number) => value.toLocaleString('en-US');
  return [
    `I have ${n(values.i)} Claude Code skills installed. I used ${n(values.u)} of them in the last 30 days.`,
    `The unused ones cost ≈${n(values.t)} tokens on every single turn. I'm "${values.archetype}".`,
    "What's your keep rate? (runs locally, nothing uploaded)",
  ].join('\n');
}

/**
 * The privacy promise, spec 12.1. Verbatim except that commands are written as users type them.
 * Segments: plain text, or `{ code }` / `{ strong }`.
 */
export type Segment = string | { code: string } | { strong: string };

export const PRIVACY_PROMISE: readonly (readonly Segment[])[] = [
  [
    { strong: "KeepRate's default command makes zero network requests." },
    ' Your transcripts, prompts, code, file paths, project names and private skill names never leave your computer.',
  ],
  [
    'If you choose ',
    { code: 'npx keeprate-cli share' },
    ', you first see the exact anonymous snapshot that would be sent: public skill IDs from our catalog, whether you used each one in the last 30 days, rounded usage counts, and how many skills you have installed and used. We don\'t store IP addresses. From your IP we keep only a scrambled 16-bit "network bucket" (one of 65,536 values, re-keyed every quarter) that helps us spot fake-vote floods; it can\'t identify you or your network. You can see what we store with ',
    { code: 'npx keeprate-cli whoami --remote' },
    ' and delete it any time with ',
    { code: 'npx keeprate-cli forget' },
    '.',
  ],
  [
    'Our host, Cloudflare, processes IP addresses to deliver traffic and block attacks, under its own privacy policy. KeepRate does not store them.',
  ],
];
