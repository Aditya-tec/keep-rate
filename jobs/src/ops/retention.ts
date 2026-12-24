// pnpm retention (spec 8.4): delete snapshots not refreshed in RETENTION_DAYS. Prints a count only.
import { RETENTION_DAYS } from '@keeprate/protocol';
import { type D1Options, d1Raw } from '../lib/d1';
import { isMain, runMain } from '../lib/main';

export const RETENTION_SQL = `DELETE FROM snapshots WHERE updated_day < date('now','-${RETENTION_DAYS} days')`;

export async function runRetention(options: D1Options = {}): Promise<number> {
  const { meta } = await d1Raw(RETENTION_SQL, [], options);
  if (typeof meta.changes !== 'number') throw new Error('D1 did not report how many rows were deleted');
  return meta.changes;
}

export async function main(options: D1Options = {}): Promise<number> {
  console.log(`deleted ${await runRetention(options)} snapshots`);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
