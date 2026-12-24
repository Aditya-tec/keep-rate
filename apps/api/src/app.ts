// The router (spec 7.1). Every reply, including errors and unknown routes, goes through respond().
import buildInfo from '../dist/build-info.json';
import { createBloomSource, type FetchLike } from './bloom';
import type { Env } from './env';
import { UnavailableError } from './errors';
import { fail, ok, type Reply, respond } from './http';
import { logError } from './log';
import { handleSnapshot } from './snapshot';
import { handleSubmit, type SubmitDeps } from './submit';

export interface AppDeps {
  now?: () => number;
  /** Used only to download the signed catalog data. */
  fetch?: FetchLike;
}

export interface App {
  fetch(request: Request, env: Env): Promise<Response>;
}

type Route = 'health' | 'preflight' | 'submit' | 'snapshot' | 'unknown';

function route(method: string, path: string): Route {
  if (method === 'OPTIONS') return path.startsWith('/v1/') ? 'preflight' : 'unknown';
  if (path === '/v1/health') return method === 'GET' ? 'health' : 'unknown';
  if (path !== '/v1/snapshot') return 'unknown';
  if (method === 'POST') return 'submit';
  return method === 'GET' || method === 'DELETE' ? 'snapshot' : 'unknown';
}

async function dispatch(name: Route, request: Request, env: Env, deps: SubmitDeps): Promise<Reply> {
  switch (name) {
    case 'health':
      // Never touches D1.
      return ok({ v: env.KR_VERSION || buildInfo.sha });
    case 'preflight':
      return { status: 204 };
    case 'submit':
      return handleSubmit(request, env, deps);
    case 'snapshot':
      return handleSnapshot(request, env);
    default:
      return fail('not_found');
  }
}

export function createApp(options: AppDeps = {}): App {
  const now = options.now ?? (() => Date.now());
  const fetcher: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const deps: SubmitDeps = { now, bloom: createBloomSource({ now, fetch: fetcher }) };

  return {
    async fetch(request, env) {
      const name = route(request.method, new URL(request.url).pathname);
      let reply: Reply;
      try {
        reply = await dispatch(name, request, env, deps);
      } catch (error) {
        // A random ID and the route name only: headers, paths and query strings are caller input.
        logError(crypto.randomUUID(), name, error);
        reply = fail(error instanceof UnavailableError ? 'unavailable' : 'internal');
      }
      return respond(reply, request, env);
    },
  };
}
