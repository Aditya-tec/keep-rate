// The steps of sharing from the browser (spec 9.6), without the DOM: check the public data, build the exact
// bytes, and send them only when asked to.
import {
  compareVersions,
  formatPowHeader,
  type KeyRing,
  POW_DEFAULT_BITS,
  parseSecret,
  powHour,
  publicInstallId,
  sha256Sync,
  toHex,
  utf8Encode,
} from '@keeprate/protocol';
import type { SharePayload } from './analysis';
import { WEB_CLIENT } from './copy';
import type { Fetch } from './http';
import { loadSiteData, type Newest, type SiteData } from './signed-data';
import type { ScanWorker } from './worker-client';

export interface Snapshot extends SharePayload {
  /** Exactly what is sent. */
  body: Uint8Array<ArrayBuffer>;
  sha256: string;
}

export interface Prepared {
  config: SiteData['config'];
  /** Without the skills not confirmed to be in Claude Code: the default. */
  confirmed: Snapshot;
  /** With them; null when there are none. */
  all: Snapshot | null;
}

function snapshot(payload: SharePayload): Snapshot {
  const body = new Uint8Array(utf8Encode(payload.json));
  return { ...payload, body, sha256: toHex(sha256Sync(body)) };
}

export type Preparation =
  | { kind: 'ready'; prepared: Prepared }
  | { kind: 'paused'; config: SiteData['config'] }
  | { kind: 'outdated' };

export async function prepare(
  worker: ScanWorker,
  options: { keys: KeyRing; newest: Newest; fetch: Fetch; now: number },
): Promise<Preparation> {
  const { config, catalog } = await loadSiteData(options);
  if (config.submissionsPaused) return { kind: 'paused', config };
  if (compareVersions(WEB_CLIENT.slice('web/'.length), config.minClientVersion) === -1) {
    return { kind: 'outdated' };
  }
  const { payloads } = await worker.call({ type: 'payload', catalog, client: WEB_CLIENT }, 'payload');
  const all = payloads.all && snapshot(payloads.all);
  return { kind: 'ready', prepared: { config, confirmed: snapshot(payloads.confirmed), all } };
}

/**
 * What the server asks for besides the bytes: today a proof of work, solved in workers.
 *
 * Turnstile is not set up (docs/HUMAN_TASKS.md H-09). To add it, render its widget on /try/, return the token
 * here as X-Turnstile-Token (the API's CORS already allows that header), and give /try/* a replacement CSP
 * ("! Content-Security-Policy" first) with Turnstile's script and frame origins in jobs/src/publish/headers.ts.
 */
export async function proofHeaders(
  worker: ScanWorker,
  secret: string,
  bodyHashHex: string,
  powBits: number,
  now: number,
  signal: AbortSignal,
): Promise<Record<string, string>> {
  const bytes = parseSecret(secret);
  if (!bytes) throw new Error('not a delete key');
  const bits = Number.isInteger(powBits) ? Math.min(28, Math.max(16, powBits)) : POW_DEFAULT_BITS;
  const hour = powHour(Math.floor(now / 1000));
  const job = { hour, publicInstallId: await publicInstallId(bytes), bodyHashHex, bits };
  const nonce = await worker.solve(job, signal);
  return { 'X-KeepRate-PoW': formatPowHeader(hour, nonce) };
}

/** Valid JSON, one line per field and per skill, so that the whole payload can be read (as the CLI shows it). */
export function formatPayload(json: string): string {
  const { skills, ...rest } = JSON.parse(json) as Record<string, unknown> & { skills: unknown[] };
  const fields = Object.entries(rest).map(([key, value]) => `  "${key}": ${JSON.stringify(value)},`);
  const items = skills.map((skill) => `    ${JSON.stringify(skill)}`).join(',\n');
  const list = skills.length === 0 ? '[]' : `[\n${items}\n  ]`;
  return ['{', ...fields, `  "skills": ${list}`, '}'].join('\n');
}
