// Spec 4.7 / ADR-018: the proof of work, solved on up to four worker threads, or on this thread where
// workers are not available. The worker's source is built into the bundle, so it stays one file.
import { availableParallelism, cpus } from 'node:os';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { type PowJob, searchBlock } from './pow-search';

export type { PowJob };

/** pow-worker.ts, bundled as CommonJS by build-info.mjs: code passed with eval is a script. */
declare const __KR_POW_WORKER__: string;

export interface PowOptions {
  threads?: number | undefined;
  /** Replaces node:worker_threads (tests of the fallback). */
  Worker?: typeof Worker | undefined;
}

export interface PowSolution {
  nonce: string;
  /** 0 when solved on the calling thread. */
  threads: number;
}

const MAX_THREADS = 4;

export function threadCount(): number {
  let available = 1;
  try {
    available = availableParallelism?.() ?? cpus().length;
  } catch {
    // Not allowed to ask (Deno): one thread.
  }
  return Math.max(1, Math.min(MAX_THREADS, available - 1));
}

function solveInWorkers(job: PowJob, threads: number, WorkerClass: typeof Worker): Promise<string> {
  return new Promise((resolve, reject) => {
    const workers: Worker[] = [];
    let stopped = 0;
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      for (const worker of workers) void worker.terminate();
      action();
    };
    try {
      for (let i = 0; i < threads; i++) {
        const worker = new WorkerClass(__KR_POW_WORKER__, {
          eval: true,
          execArgv: [],
          workerData: { job, first: i, step: threads },
        });
        workers.push(worker);
        worker.on('message', (nonce: string) => finish(() => resolve(nonce)));
        // Its "exit" follows and is what counts.
        worker.on('error', () => {});
        worker.on('exit', () => {
          stopped++;
          if (stopped === threads) finish(() => reject(new Error('the workers stopped')));
        });
      }
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

async function solveHere(job: PowJob): Promise<string> {
  for (let block = 0; ; block++) {
    const nonce = searchBlock(job, block);
    if (nonce !== undefined) return nonce;
    // Let the spinner move.
    await nextTurn();
  }
}

export async function solvePowFast(job: PowJob, options: PowOptions = {}): Promise<PowSolution> {
  if (!Number.isInteger(job.bits) || job.bits < 0 || job.bits > 32) throw new RangeError('bits out of range');
  const threads = options.threads ?? threadCount();
  try {
    return { nonce: await solveInWorkers(job, threads, options.Worker ?? Worker), threads };
  } catch {
    return { nonce: await solveHere(job), threads: 0 };
  }
}
