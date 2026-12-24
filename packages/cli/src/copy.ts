// Appendix A strings (spec). The user-facing command is `npx keeprate-cli`; the binary is `keeprate`
// (docs/CONTRACTS.md, ADR-015). Keep in step with apps/web/src/copy.ts.

export const header = (window: number): string => `KeepRate · your Claude Code skills · last ${window} days`;
export const noData = (dir: string): string =>
  `No Claude Code data found in ${dir}. Have you used Claude Code on this machine? Try --config-dir <path>, or run "npx keeprate-cli doctor".`;
export const tooNew = (n: string): string =>
  `${n} skills were installed less than 14 days ago, too new to judge.`;
export const tokensLine = (tokens: string): string =>
  `Unused skills cost ≈${tokens} tokens on every turn (estimate).`;
export const RECEIPT_LINE = 'Your Skill Receipt (opens in your browser, nothing is uploaded):';
export const SHARE_CTA =
  "Compare with everyone → npx keeprate-cli share   (you'll see exactly what's sent first)";
export const PRUNE_HINT = 'Prune safely → run /skill-doctor inside Claude Code';
export const CONSENT_PROMPT = 'Send this anonymous snapshot? Nothing else leaves your machine. [y/N]';
export const WONT_COUNT_YET =
  "Your logs cover fewer than 14 days or fewer than 5 active days, so this snapshot will be stored but won't count toward skill stats yet.";
export const success = (label: string, n: number, site: string): string =>
  `Thanks! You're ${label} #${n}. Aggregates refresh every few hours → ${site}/leaderboard/`;
export const PENDING =
  'The server is busy right now. Nothing was sent. Run "npx keeprate-cli share" again later.';
export const FOOTER_DISCLAIMER =
  'KeepRate is an independent open-source project and is not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of their owner.';

/** The privacy promise, spec 12.1, verbatim (only the Markdown bold and quote marks are left out). */
export const PRIVACY_PROMISE: readonly string[] = [
  "KeepRate's default command makes zero network requests. Your transcripts, prompts, code, file paths, project names and private skill names never leave your computer.",
  'If you choose `keeprate share`, you first see the exact anonymous snapshot that would be sent: public skill IDs from our catalog, whether you used each one in the last 30 days, rounded usage counts, and how many skills you have installed and used. We don\'t store IP addresses. From your IP we keep only a scrambled 16-bit "network bucket" (one of 65,536 values, re-keyed every quarter) that helps us spot fake-vote floods; it can\'t identify you or your network. You can see what we store with `keeprate whoami --remote` and delete it any time with `keeprate forget`.',
  'Our host, Cloudflare, processes IP addresses to deliver traffic and block attacks, under its own privacy policy. KeepRate does not store them.',
];

export const COMMAND_NOTE =
  'The binary is called keeprate. With npx the commands above are npx keeprate-cli share, npx keeprate-cli whoami --remote and npx keeprate-cli forget.';

/** What the promise does not spell out (ADR-023). Kept in step with docs/PRIVACY.md. */
export const PRIVACY_NOTES: readonly string[] = [
  'npx itself contacts the npm registry to download this tool, before KeepRate runs. For a run with no network at all, install it once (npm install -g keeprate-cli) and run keeprate, or use a copy Deno has cached (--cached-only, no --allow-net).',
  'A shared snapshot carries exact totals that include private skills, so it reveals how many private skills you have, never their names.',
  "A receipt link holds short hashes of your listed skills' names and descriptions, private ones included. Anyone who has the link can test a guess against them, so share it knowingly.",
  "A deleted snapshot can stay in Cloudflare D1's point-in-time history (Time Travel) for up to 7 days.",
];

/** What is read on this machine (docs/PRIVACY.md, ADR-019). Read only. */
export const DATA_READ: readonly (readonly [string, string])[] = [
  [
    'Skill folders (SKILL.md)',
    'Name, description and when_to_use, to build the inventory, fingerprints and token estimates. Descriptions are never printed or sent.',
  ],
  ['.claude.json', 'Only the skillUsage key (use counts and last-used times).'],
  [
    'Claude Code settings files',
    'Only the skillOverrides and enabledPlugins keys; enabledPlugins is used only to skip disabled plugins and is never shown or sent.',
  ],
  [
    'Transcripts from the last weeks',
    'Only skill invocations, timestamps and which days had activity. In memory, never copied.',
  ],
  ['Plugin metadata and the skills.sh lock file', 'Which repository a skill was installed from, and when.'],
];

/** Spec 12.2: what is kept, where, how long and why. */
export const DATA_INVENTORY: readonly (readonly [string, string, string, string])[] = [
  ['Local analysis', "Your machine's memory only", 'While the command runs', 'The report'],
  ['Identity secret', 'Your config directory', 'Until "forget"', 'Updating or deleting your own snapshot'],
  [
    'Snapshot: the payload fields, network bucket, contributor number, first and last update day, the minute of the last update (updated_minute, to throttle), client major.minor version, a hash of the skill set, and a peppered hash of your install secret',
    'Cloudflare D1',
    'Latest only; deleted after 120 days without a new share, or on "forget"',
    'Aggregates',
  ],
  [
    'Aggregates (only for skills with at least 25 contributors)',
    'Website and the data branch',
    'Indefinitely, CC BY 4.0',
    'Leaderboard and open data',
  ],
  ['Moderation log', 'The data branch', 'Indefinitely', 'Transparency'],
];
