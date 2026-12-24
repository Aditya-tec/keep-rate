// The nonce search, shared by the worker threads and the single-thread fallback (spec 4.7, ADR-018). It is
// the protocol's solver: pure-JS SHA-256 with a precomputed midstate, which beats a node:crypto midstate
// copy on the Node versions the CLI supports.
import { solvePowChunk } from '@keeprate/protocol';

export interface PowJob {
  hour: number;
  publicInstallId: string;
  bodyHashHex: string;
  bits: number;
}

/** Nonces per block: a few tens of milliseconds, so a caller can keep its spinner moving in between. */
export const BLOCK = 20_000;

/** Block `index` is the nonces from index * BLOCK. Returns the first solution in it, or undefined. */
export const searchBlock = (job: PowJob, index: number): string | undefined =>
  solvePowChunk({ ...job, start: index * BLOCK, count: BLOCK });
