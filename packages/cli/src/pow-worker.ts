// One proof-of-work thread. build-info.mjs bundles this file (with the protocol's SHA-256) into a string
// that pow.ts starts with `new Worker(source, { eval: true })`, so the CLI stays a single file.
import { parentPort, workerData } from 'node:worker_threads';
import { type PowJob, searchBlock } from './pow-search';

// Thread `first` of `step` takes every step-th block until it finds a nonce or is terminated.
const { job, first, step } = workerData as { job: PowJob; first: number; step: number };
for (let block = first; ; block += step) {
  const nonce = searchBlock(job, block);
  if (nonce !== undefined) {
    parentPort?.postMessage(nonce);
    break;
  }
}
