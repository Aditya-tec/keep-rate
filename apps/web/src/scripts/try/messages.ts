// What the page and its worker say to each other. One request at a time; progress may come before the answer.
import type { Catalog, PowParams } from '@keeprate/protocol';
import type { ScanSummary, SharePayloads } from './analysis';
import type { UploadPlan } from './upload';

export type PowJob = Omit<PowParams, 'hashSync'>;

export type Request =
  | { type: 'scan'; plan: UploadPlan; now: number }
  /** Needs a scan first. The catalog has been verified by the page. */
  | { type: 'payload'; catalog: Catalog; client: string }
  /** Tries the chunks of nonces numbered first, first + step, first + 2 × step, ... */
  | { type: 'pow'; job: PowJob; first: number; step: number };

export type Reply =
  | { type: 'progress'; done: number }
  | { type: 'scan'; summary: ScanSummary }
  | { type: 'payload'; payloads: SharePayloads }
  | { type: 'pow'; nonce: string }
  | { type: 'failed' };
