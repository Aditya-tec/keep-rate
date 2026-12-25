// Starts the worker and sends it one request at a time; the proof of work gets workers of its own. Both can
// be stopped by ending their workers.
import type { PowJob, Reply, Request } from './messages';
import workerUrl from './scan.worker.ts?worker&url';

interface TrustedPolicy {
  createScriptURL(url: string): unknown;
}
interface TrustedFactory {
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): TrustedPolicy;
}

/** As the CLI (ADR-018). */
const MAX_POW_WORKERS = 4;

/** /try/ requires Trusted Types: the only script URL the page may ever turn into code is its own worker. */
function trustedWorkerUrl(): string | URL {
  const factory = (window as { trustedTypes?: TrustedFactory }).trustedTypes;
  if (!factory) return workerUrl;
  const policy = factory.createPolicy('keeprate-try', {
    createScriptURL(url) {
      if (url !== workerUrl) throw new TypeError('unexpected script');
      return url;
    },
  });
  return policy.createScriptURL(workerUrl) as string;
}

export interface ScanWorker {
  call<T extends Reply['type']>(
    request: Request,
    expected: T,
    onProgress?: (done: number) => void,
  ): Promise<Extract<Reply, { type: T }>>;
  /** The proof of work, on several workers at once; the first answer wins. Rejects when `signal` aborts. */
  solve(job: PowJob, signal: AbortSignal): Promise<string>;
  /** Stops what is being read: the worker is ended, its calls are rejected and a new one is started. */
  restart(): void;
}

export function startWorker(): ScanWorker {
  const url = trustedWorkerUrl();
  const spawn = () => new Worker(url, { type: 'module' });
  const broken = new WeakSet<Worker>();
  const startOne = () => {
    const next = spawn();
    next.addEventListener('error', () => broken.add(next));
    return next;
  };
  // Started with the page, so that nothing at all is requested while files are read.
  let worker = startOne();
  let queue: Promise<unknown> = Promise.resolve();
  /** Counts restarts: a call made before one must not reach the worker started by it. */
  let generation = 0;
  let stopExchange: (() => void) | undefined;

  const exchange = (request: Request, made: number, onProgress?: (done: number) => void): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const current = worker;
      if (made !== generation) return reject(new Error('the worker was stopped'));
      if (broken.has(current)) return reject(new Error('the worker did not start'));
      const finish = () => {
        stopExchange = undefined;
        current.removeEventListener('message', listen);
        current.removeEventListener('error', fail);
      };
      const listen = (event: MessageEvent<Reply>) => {
        if (event.data.type === 'progress') return onProgress?.(event.data.done);
        finish();
        resolve(event.data);
      };
      const fail = () => {
        finish();
        reject(new Error('the worker stopped'));
      };
      stopExchange = fail;
      current.addEventListener('message', listen);
      current.addEventListener('error', fail);
      current.postMessage(request);
    });

  async function solve(job: PowJob, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const step = Math.min(MAX_POW_WORKERS, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
    const solvers = Array.from({ length: step }, spawn);
    let abort = () => {};
    return new Promise<string>((resolve, reject) => {
      abort = () => reject(new DOMException('cancelled', 'AbortError'));
      signal.addEventListener('abort', abort);
      const fail = () => reject(new Error('the proof of work failed'));
      solvers.forEach((solver, first) => {
        solver.addEventListener('message', (event: MessageEvent<Reply>) => {
          if (event.data.type === 'pow') resolve(event.data.nonce);
          else if (event.data.type === 'failed') fail();
        });
        solver.addEventListener('error', fail);
        solver.postMessage({ type: 'pow', job, first, step } satisfies Request);
      });
    }).finally(() => {
      signal.removeEventListener('abort', abort);
      for (const solver of solvers) solver.terminate();
    });
  }

  return {
    solve,
    restart() {
      generation++;
      worker.terminate();
      stopExchange?.();
      worker = startOne();
      queue = Promise.resolve();
    },
    async call<T extends Reply['type']>(request: Request, expected: T, onProgress?: (done: number) => void) {
      const made = generation;
      const next = queue.then(() => exchange(request, made, onProgress));
      queue = next.catch(() => {});
      const reply = await next;
      if (reply.type !== expected) throw new Error('the worker failed');
      return reply as Extract<Reply, { type: T }>;
    },
  };
}
