// POST /v1/snapshot. The steps run in the exact order of spec 7.2, cheapest first (SR-09): nothing
// before step 7 touches the rate limiter, and nothing before step 11 touches D1.
import {
  bodyHash,
  compareVersions,
  MAX_PAYLOAD_BYTES,
  type PayloadV1,
  parseAuthorizationHeader,
  parseClientId,
  publicInstallId,
  SUBMIT_THROTTLE_MINUTES,
  skillsSignature,
  toHex,
  utf8Decode,
  validatePayload,
  verifyPow,
} from '@keeprate/protocol';
import { type BloomSource, checkMembership } from './bloom';
import { readCapped } from './body';
import { findInstall, insertInstall, type SnapshotValues, updateInstall } from './db';
import { type Env, isPaused, minClientVersion, powBits, storageCaps } from './env';
import { fail, ok, type Reply, tooManyRequests } from './http';
import { clientIp, netBucket } from './net';
import { RATE_LIMIT_PERIOD_SECONDS, underRateLimit } from './ratelimit';
import { hmac, secretKey } from './secrets';
import { packSkills } from './skills-column';

export const REFRESH_HOURS = 2;

export interface SubmitDeps {
  now: () => number;
  bloom: BloomSource;
}

function meetsMinimum(clientHeader: string | null, env: Env): boolean {
  const client = parseClientId(clientHeader);
  if (!client) return false;
  // An unreadable KR_MIN_CLIENT fails closed: compareVersions returns undefined.
  const order = compareVersions(client.version, minClientVersion(env));
  return order === 0 || order === 1;
}

/** "cli/1.4.2" is stored as "cli/1.4" (spec 7.3). */
export function storedClient(client: string): string {
  return client.slice(0, client.lastIndexOf('.'));
}

function parseBody(body: Uint8Array): { value: unknown } | undefined {
  const text = utf8Decode(body);
  if (text === undefined) return undefined;
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

export async function handleSubmit(request: Request, env: Env, deps: SubmitDeps): Promise<Reply> {
  // 1. Kill switch (SR-28): no other work.
  if (isPaused(env)) return fail('paused');

  // 2. The router has matched method and path.
  const headers = request.headers;
  if (headers.get('Content-Type') !== 'application/json') return fail('unsupported_media_type');

  // 3. Declared size first, then the real size with a hard cap (SR-10).
  const declared = headers.get('Content-Length') ?? '';
  if (!/^\d{1,9}$/.test(declared) || Number(declared) > MAX_PAYLOAD_BYTES) return fail('payload_too_large');
  let body: Uint8Array | undefined;
  try {
    body = await readCapped(request.body, MAX_PAYLOAD_BYTES);
  } catch {
    return fail('bad_request', 'the body could not be read');
  }
  if (!body) return fail('payload_too_large');

  // 4. Authorization format.
  const secret = parseAuthorizationHeader(headers.get('Authorization'));
  if (!secret) return fail('unauthorized');

  // 5. Client version.
  const clientHeader = headers.get('X-KeepRate-Client');
  if (!meetsMinimum(clientHeader, env)) return fail('client_outdated');

  // 6. Proof of work (SR-16), bound to this install and these bytes.
  const nowMs = deps.now();
  const [installId, bodyHashHex] = await Promise.all([publicInstallId(secret), bodyHash(body)]);
  const pow = await verifyPow({
    header: headers.get('X-KeepRate-PoW'),
    nowSeconds: Math.floor(nowMs / 1000),
    publicInstallId: installId,
    bodyHashHex,
    minBits: powBits(env),
  });
  if (!pow.ok) return fail('pow_invalid');

  // 7. Per-IP rate limit.
  const ip = clientIp(request);
  if (!(await underRateLimit(env.RL, env, ip))) return tooManyRequests(RATE_LIMIT_PERIOD_SECONDS);

  // 8. Parse and validate. Errors carry a field path, never a value (SR-11).
  const json = parseBody(body);
  if (!json) return fail('bad_request', 'the body is not valid JSON');
  const checked = validatePayload(json.value, { clientHeader });
  if (!checked.ok) return fail('bad_request', `invalid field: ${checked.path} (${checked.code})`);
  const payload: PayloadV1 = checked.value;

  // 9. Catalog membership.
  const ids = payload.skills.map((skill) => skill.id);
  const membership = await checkMembership(deps.bloom, env, ids);
  if ('unknownIndex' in membership) {
    return fail('bad_request', `invalid field: skills[${membership.unknownIndex}].id (not_in_catalog)`);
  }

  // 10. Derived values.
  const installHash = toHex(await hmac(await secretKey('KR_PEPPER', env.KR_PEPPER), secret));
  const minute = Math.floor(nowMs / 60_000);
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const values: SnapshotValues = {
    updated_day: day,
    updated_minute: minute,
    client: storedClient(payload.client),
    sources: payload.sources,
    observed_days: payload.observed,
    active_days: payload.active,
    net_bucket: await netBucket(env, ip, nowMs),
    n_installed: payload.totals.installed,
    n_eligible: payload.totals.eligible,
    n_used: payload.totals.used,
    n_unmatched: payload.unmatched,
    skills_sig: await skillsSignature(ids),
    skills: packSkills(payload.skills),
    ids_verified: membership.verified ? 1 : 0,
  };

  // 11. D1: at most 1 written row for an update (2 when the row grows), 3 for a new install.
  const budget = { epochHour: Math.floor(nowMs / 3_600_000), ...storageCaps(env) };
  // Only new installs and growing rows meet it: other updates and all deletes go on as usual.
  const overBudget = () => fail('unavailable', 'nothing more can be stored right now; try again later');
  const throttledFrom = minute - SUBMIT_THROTTLE_MINUTES;
  const existing = await findInstall(env.DB, installHash);
  let contributor: number;
  if (existing) {
    const allowedFrom = (existing.updated_minute + SUBMIT_THROTTLE_MINUTES) * 60_000;
    if (nowMs < allowedFrom) return tooManyRequests((allowedFrom - nowMs) / 1000);
    if (!(await updateInstall(env.DB, installHash, values, throttledFrom, existing.size, budget))) {
      // A racing request got there first, or the row would grow and the budget is spent.
      const current = await findInstall(env.DB, installHash);
      if (current && current.updated_minute <= throttledFrom) return overBudget();
      return tooManyRequests(SUBMIT_THROTTLE_MINUTES * 60);
    }
    contributor = existing.contributor_no;
  } else {
    const inserted = await insertInstall(env.DB, installHash, day, values, budget);
    if (inserted === undefined) {
      // A racing request stored this install a moment ago, so the throttle applies. Otherwise the budget.
      if (await findInstall(env.DB, installHash)) return tooManyRequests(SUBMIT_THROTTLE_MINUTES * 60);
      return overBudget();
    }
    contributor = inserted;
  }

  // 12.
  return ok({ contributor, day, refreshHours: REFRESH_HOURS });
}
