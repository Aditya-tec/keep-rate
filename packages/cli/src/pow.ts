// Spec 4.7 / ADR-018: the proof of work, solved with node:crypto midstates on up to four worker threads,
// or on this thread where workers are not available. The worker is inline so the bundle stays one file.
import { createHash } from 'node:crypto';
import { availableParallelism, cpus } from 'node:os';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { powChallenge } from '@keeprate/protocol';

export interface PowJob {
  hour: number;
  publicInstallId: string;
  bodyHashHex: string;
  bits: number;
}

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
const CHUNK = 20_000;

// CommonJS: code passed with `eval: true` is a script, not a module.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const { prefix, bits, start, step } = workerData;
const base = createHash('sha256').update(prefix);
const whole = bits >>> 3;
const mask = (0xff << (8 - (bits & 7))) & 0xff;
for (let n = start; ; n += step) {
  const digest = base.copy().update(String(n)).digest();
  let i = 0;
  while (i < whole && digest[i] === 0) i++;
  if (i === whole && (mask === 0 || (digest[whole] & mask) === 0)) {
    parentPort.postMessage(String(n));
    break;
  }
}
`;

export function threadCount(): number {
  let available = 1;
  try {
    available = availableParallelism?.() ?? cpus().length;
  } catch {
    // Not allowed to ask (Deno): one thread.
  }
  return Math.max(1, Math.min(MAX_THREADS, available - 1));
}

function solveInWorkers(
  prefix: string,
  bits: number,
  threads: number,
  WorkerClass: typeof Worker,
): Promise<string> {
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
        const worker = new WorkerClass(WORKER_SOURCE, {
          eval: true,
          execArgv: [],
          workerData: { prefix, bits, start: i, step: threads },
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

async function solveHere(prefix: string, bits: number): Promise<string> {
  const base = createHash('sha256').update(prefix);
  const whole = bits >>> 3;
  const mask = (0xff << (8 - (bits & 7))) & 0xff;
  for (let n = 0; ; ) {
    for (const end = n + CHUNK; n < end; n++) {
      const digest = base.copy().update(String(n)).digest();
      let i = 0;
      while (i < whole && digest[i] === 0) i++;
      if (i === whole && (mask === 0 || ((digest[whole] as number) & mask) === 0)) return String(n);
    }
    // Let the spinner move.
    await nextTurn();
  }
}

export async function solvePowFast(job: PowJob, options: PowOptions = {}): Promise<PowSolution> {
  if (!Number.isInteger(job.bits) || job.bits < 0 || job.bits > 32) throw new RangeError('bits out of range');
  const prefix = `${powChallenge(job.hour, job.publicInstallId, job.bodyHashHex)}|`;
  const threads = options.threads ?? threadCount();
  try {
    return { nonce: await solveInWorkers(prefix, job.bits, threads, options.Worker ?? Worker), threads };
  } catch {
    return { nonce: await solveHere(prefix, job.bits), threads: 0 };
  }
}
