// GET and DELETE /v1/snapshot: right of access and right to erasure. Both check the header format and
// the per-IP limiter before D1, so guessing secrets cannot burn database reads (spec 7.1). They keep
// working while submissions are paused.
import { parseAuthorizationHeader, toHex } from '@keeprate/protocol';
import { deleteSnapshot, readSnapshot } from './db';
import type { Env } from './env';
import { fail, ok, type Reply, tooManyRequests } from './http';
import { clientIp } from './net';
import { RATE_LIMIT_PERIOD_SECONDS, underRateLimit } from './ratelimit';
import { hmac, secretKey } from './secrets';
import { unpackSkills } from './skills-column';

export async function handleSnapshot(request: Request, env: Env): Promise<Reply> {
  const secret = parseAuthorizationHeader(request.headers.get('Authorization'));
  if (!secret) return fail('unauthorized');
  if (!(await underRateLimit(env.RL_READ, env, clientIp(request)))) {
    return tooManyRequests(RATE_LIMIT_PERIOD_SECONDS);
  }
  const installHash = toHex(await hmac(await secretKey('KR_PEPPER', env.KR_PEPPER), secret));

  if (request.method === 'DELETE') {
    // 404 when there was nothing to delete; a client may treat 204 and 404 alike.
    return (await deleteSnapshot(env.DB, installHash)) ? { status: 204 } : fail('not_found');
  }
  const row = await readSnapshot(env.DB, installHash);
  if (!row) return fail('not_found');
  return ok({ snapshot: { ...row, skills: unpackSkills(row.skills) } });
}
