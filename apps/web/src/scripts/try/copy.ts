// Strings of the /try/ page that have no CLI counterpart. Appendix A strings come from ../../copy.

/** Sent as `client` in the payload and in X-KeepRate-Client. Must not be below the API's KR_MIN_CLIENT. */
export const WEB_CLIENT = 'web/1.0.0';

export const PLAN_PROBLEMS = {
  empty: 'Choose your .claude folder first.',
  'parent-folder':
    'That looks like the folder around .claude. Choose the .claude folder itself, so that the page is given nothing else.',
  'not-claude':
    'That does not look like a Claude Code folder: it has no skills, plugins, projects or settings.json. Choose the .claude folder.',
} as const;

export const SCAN_FAILED =
  'The folder could not be read. Reload the page and try again, or run npx keeprate-cli.';

export const DATA_PROBLEMS = {
  unsupported:
    'This browser cannot check the signature of the public data (Ed25519). Use a current browser, or npx keeprate-cli share. Nothing was sent.',
  unavailable: 'Could not download the public data. Nothing was sent; try again later.',
  invalid: 'The public data failed verification. Nothing was sent.',
  older:
    'The public data is older than what this browser already accepted. Nothing was sent; try again later.',
} as const;

export const PREPARE_FAILED =
  'The snapshot could not be prepared. Choose your folders again and show the report. Nothing was sent.';
export const PAUSED = 'Submissions are paused right now. Nothing was sent; try again later.';
export const OUTDATED =
  'This page is too old to share. Reload it, or run npx keeprate-cli@latest share. Nothing was sent.';
export const NOT_CONFIGURED = 'Sharing is not set up on this site yet. Nothing can be sent.';
export const NO_STORAGE =
  'This browser does not let the page keep your delete key, so you could not delete the snapshot later. Use npx keeprate-cli share instead. Nothing was sent.';
export const BUSY =
  'The server is busy right now, or this snapshot was updated a few minutes ago. Try again later; “See what’s stored” shows what the server has.';
export const UNKNOWN_OUTCOME =
  'No answer came back, so it is unclear whether the snapshot was stored. Your delete key is kept in this browser: use "See what’s stored" to check.';

export const DUPLICATE_NOTE =
  'If you have already shared from the command line on this computer (npx keeprate-cli share), sharing here adds a second snapshot of the same setup. Share from one place only.';
export const DUPLICATE_LIKELY =
  'KeepRate is installed in your Claude Code, so you may already have shared from the command line. If so, do not share here: it would count you twice.';
/** Label of a skill that was found only in the ~/.agents folder. */
export const NOT_CONFIRMED = 'from ~/.agents (not confirmed in Claude Code)';

export const UPDATE_NOTE =
  'This browser already has a delete key, so sharing updates the snapshot stored under it.';

export const NOT_SENT =
  'NOT sent: your files, transcripts, prompts, code, file paths, project names, skill descriptions, or the names of private skills. How many you have IS revealed: "totals" counts every skill exactly, private ones included, so comparing it with the list of public skills gives their number.';
export const SERVER_NOTE =
  'The server keeps no IP address, only a 16-bit "network bucket" (one of 65,536 values, re-keyed every quarter) that helps spot fake-vote floods. A random delete key travels in the Authorization header, so that only you can read or delete your snapshot.';
