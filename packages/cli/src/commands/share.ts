// `keeprate share` (spec 6.3): analyse, fetch the signed catalog, show the exact payload, get consent,
// solve the proof of work, send. Nothing is sent without consent to these exact bytes.
import { createHash } from 'node:crypto';
import { buildReceipt, buildSharePayload, matchCatalog } from '@keeprate/core';
import {
  canonicalPayloadJson,
  compareVersions,
  FOUNDING_MAX,
  formatPowHeader,
  type PayloadV1,
  POW_DEFAULT_BITS,
  parseSecret,
  powHour,
  publicInstallId,
  receiptUrl,
  sanitizeMessage,
  utf8Encode,
  validatePayload,
} from '@keeprate/protocol';
import { analyzeHome, noDataError } from '../analysis';
import { callApi, rejection } from '../api';
import type { Args } from '../args';
import type { Context } from '../context';
import { CONSENT_PROMPT, PENDING, RECEIPT_LINE, success, WONT_COUNT_YET } from '../copy';
import { CliError, EXIT } from '../errors';
import { createIdentity, type Identity, isContributor, readIdentity, saveIdentity } from '../identity';
import { requireApi } from '../origins';
import { locations, readEnv } from '../paths';
import { solvePowFast } from '../pow';
import { loadSiteData } from '../sitedata';
import { spinner } from '../terminal';

const UPGRADE =
  'This version of keeprate-cli is too old to share. Run it again with: npx keeprate-cli@latest share';
const DAMAGED =
  'The KeepRate identity file is damaged. To start over run: npx keeprate-cli forget --local-only';

/** Valid JSON, one line per field and per skill, so that the whole payload can be read. */
export function formatPayload(payload: PayloadV1): string {
  const { skills, ...rest } = JSON.parse(canonicalPayloadJson(payload)) as PayloadV1;
  const fields = Object.entries(rest).map(([key, value]) => `  "${key}": ${JSON.stringify(value)},`);
  const items = skills.map((skill) => `    ${JSON.stringify(skill)}`).join(',\n');
  const list = skills.length === 0 ? '[]' : `[\n${items}\n  ]`;
  return ['{', ...fields, `  "skills": ${list}`, '}'].join('\n');
}

function review(context: Context, payload: PayloadV1, hash: string): string {
  const { apiConfigured, api } = context.endpoints;
  const target = apiConfigured ? `${api}/v1/snapshot` : 'the KeepRate API (not configured in this build)';
  return [
    `This is the exact anonymous snapshot that would be sent to ${target}:`,
    '',
    formatPayload(payload),
    '',
    'sha256 of the exact bytes sent (the JSON above without whitespace):',
    hash,
    '',
    'NOT sent: your transcripts, prompts, code, file paths, project names, skill descriptions, or the',
    'names of private skills. How many you have IS revealed: "totals" counts every skill exactly, private',
    'ones included, so comparing it with the list of public skills above gives their number.',
    'The server keeps no IP address, only a 16-bit "network bucket" (one of 65,536 values, re-keyed every',
    'quarter) that helps spot fake-vote floods. A random install secret travels in the Authorization',
    'header, so that only you can read (whoami --remote) or delete (forget) your snapshot.',
  ].join('\n');
}

/** Throws unless the user agreed to send exactly the payload with this hash. */
async function requireConsent(context: Context, args: Args, hash: string): Promise<void> {
  const { io } = context;
  if (args.confirm !== undefined) {
    if (hash.startsWith(args.confirm.toLowerCase())) return;
    throw new CliError(
      EXIT.consent,
      'The payload changed since you reviewed it, or the hash is wrong. Nothing was sent.\nReview it again with: npx keeprate-cli share --dry-run',
    );
  }
  if (!io.stdinIsTTY || !io.out.isTTY) {
    throw new CliError(
      EXIT.consent,
      `This is not an interactive terminal, so nothing was sent. After reviewing the payload above, run:\nnpx keeprate-cli share --confirm ${hash.slice(0, 16)}`,
    );
  }
  const answer = await io.ask(`${CONSENT_PROMPT} `);
  if (!/^\s*y(es)?\s*$/i.test(answer)) throw new CliError(EXIT.consent, 'Nothing was sent.');
}

async function loadIdentity(file: string, now: Date): Promise<Identity> {
  const stored = await readIdentity(file);
  if (stored.kind === 'ok') return stored.identity;
  if (stored.kind === 'damaged') throw new CliError(EXIT.unexpected, DAMAGED);
  try {
    return await createIdentity(file, now);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'error';
    throw new CliError(
      EXIT.unexpected,
      `Could not create the KeepRate identity file (${code}). Nothing was sent.`,
    );
  }
}

/** Fails before any work when nothing could be sent anyway. */
function checkCanSend(context: Context, args: Args): void {
  requireApi(context.endpoints);
  if (context.endpoints.apiMissing) {
    throw new CliError(EXIT.usage, 'KEEPRATE_SITE is overridden: set KEEPRATE_API as well before sharing.');
  }
  if (args.confirm !== undefined && !/^[0-9a-f]{16,64}$/i.test(args.confirm)) {
    throw new CliError(
      EXIT.consent,
      '--confirm needs at least the first 16 hex characters of the sha256 shown by --dry-run. Nothing was sent.',
    );
  }
}

/** The X-KeepRate-PoW header for these bytes. */
async function solve(context: Context, secret: Uint8Array, bodyHashHex: string, powBits: number) {
  const { io } = context;
  const bits = Number.isInteger(powBits) ? Math.min(28, Math.max(16, powBits)) : POW_DEFAULT_BITS;
  const hour = powHour(Math.floor(io.now().getTime() / 1000));
  // Only on a terminal that can redraw a line.
  const animate = io.err.isTTY && io.out.isTTY && readEnv(io.env, 'TERM') !== 'dumb';
  const stop = spinner(io.err, animate, 'Solving the proof of work (a small anti-spam puzzle)...');
  try {
    const job = { hour, publicInstallId: await publicInstallId(secret), bodyHashHex, bits };
    const { nonce } = await solvePowFast(job, io.pow);
    return formatPowHeader(hour, nonce);
  } finally {
    stop();
  }
}

export async function shareCommand(context: Context, args: Args): Promise<number> {
  const { io, endpoints } = context;
  if (!args.dryRun) checkCanSend(context, args);

  // The share window is fixed (spec 4.8).
  const analysis = await analyzeHome(context, args, 30);
  if (analysis.noData) throw noDataError(analysis);
  const where = locations(io.env, io.platform);
  const { config, catalog } = await loadSiteData(context, where.cacheDir);

  const notice = config.message === null ? '' : sanitizeMessage(config.message);
  if (notice) context.warn(`Notice: ${notice}`);
  if (config.submissionsPaused) {
    throw new CliError(
      EXIT.unavailable,
      'Submissions are paused right now. Nothing was sent; try again later.',
    );
  }
  if (compareVersions(io.build.version, config.minClientVersion) === -1) {
    throw new CliError(EXIT.rejected, UPGRADE);
  }

  const payload = buildSharePayload(analysis, matchCatalog(analysis, catalog), io.build.version);
  const checked = validatePayload(payload);
  if (!checked.ok) throw new Error(`built an invalid payload at ${checked.path}`);
  const json = canonicalPayloadJson(payload);
  const body = utf8Encode(json);
  const hash = createHash('sha256').update(body).digest('hex');
  const wontCount = payload.observed < 14 || payload.active < 5;

  if (args.dryRun) {
    if (args.json) {
      // The payload is embedded byte for byte: its sha256 is the one given.
      context.print(`{"payload":${json},"sha256":"${hash}"}`);
      if (wontCount) context.warn(WONT_COUNT_YET);
    } else {
      context.print(review(context, payload, hash));
      if (wontCount) context.print(`\n${WONT_COUNT_YET}`);
      const command = `npx keeprate-cli share --confirm ${hash.slice(0, 16)}`;
      context.print(`\nNothing was sent. To send exactly this: ${command}`);
    }
    return EXIT.ok;
  }

  context.print(review(context, payload, hash));
  if (wontCount) context.print(`\n${WONT_COUNT_YET}`);
  context.print();
  await requireConsent(context, args, hash);

  const identity = await loadIdentity(where.identityFile, io.now());
  const secret = parseSecret(identity.secret);
  if (!secret) throw new CliError(EXIT.unexpected, DAMAGED);
  const proof = await solve(context, secret, hash, config.powBits);

  const reply = await callApi(context, 'POST', identity.secret, {
    body,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(body.length),
      'X-KeepRate-Client': payload.client,
      'X-KeepRate-PoW': proof,
    },
  });
  if (reply.kind === 'rejected') {
    const why = reply.status === 426 ? UPGRADE : `${rejection(reply)} Nothing was stored.`;
    throw new CliError(EXIT.rejected, why);
  }
  if (reply.kind === 'not_found') {
    throw new CliError(EXIT.rejected, 'The server does not accept submissions at this address.');
  }
  const contributor = reply.kind === 'ok' ? reply.body?.contributor : undefined;
  if (!isContributor(contributor)) throw new CliError(EXIT.unavailable, PENDING);

  await saveIdentity(where.identityFile, { ...identity, contributor }).catch(() => {
    context.warn('Could not save your contributor number.');
  });
  const label = contributor <= FOUNDING_MAX ? 'founding contributor' : 'contributor';
  context.print(success(label, contributor, endpoints.site));
  context.print();
  context.print(RECEIPT_LINE);
  context.print(context.paint.cyan(receiptUrl(endpoints.site, buildReceipt(analysis, { contributor }))));
  return EXIT.ok;
}
