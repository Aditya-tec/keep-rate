// Prints the fragment of a Skill Receipt for the Lighthouse run of /r/ (lighthouserc.cjs): public skills of the
// built fixture catalog plus private ones. The site must have been built first.
//
//   pnpm exec tsx scripts/lighthouse-fragment.ts
import { readdirSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { encodeReceipt, type Receipt, type ReceiptItem } from '../packages/protocol/src/index';

const data = new URL('../apps/web/dist/data/v1/', import.meta.url);
const read = (file: string): unknown => JSON.parse(readFileSync(new URL(file, data), 'utf8'));

const names = new Map<string, string>();
const shards = readdirSync(fileURLToPath(new URL('names/', data))).sort();
for (const shard of shards) {
  for (const entry of Object.entries(read(`names/${shard}`) as Record<string, string>)) names.set(...entry);
}
// Ordinary names only: the fixture catalog has hostile ones too.
const known = [...names]
  .filter(([, name]) => /^[a-z0-9-]{3,40}$/.test(name))
  .map(([fp8]) => fp8)
  .sort()
  .slice(0, 6);
// Private skills in shards that exist, as on the real site where every shard does (a missing one is a 404).
const unknown = shards.slice(0, 4).map((shard) => `${shard.slice(0, 2)}ffffffffffff01`);
if (known.length < 6 || unknown.length < 4) throw new Error('not enough fixture data for a receipt');

const items: ReceiptItem[] = [
  ...known.map((fp8, i): ReceiptItem => [fp8, i < 3 ? 40 - i * 9 : 0, i < 3 ? 3 : 2]),
  ...unknown.map((fp8, i): ReceiptItem => [fp8, 0, i === 3 ? 0 : 2]),
];
const receipt: Receipt = { v: 1, w: 30, i: 34, e: 28, u: 6, t: 2100, a: 'hoarder', f: 137, s: items };
process.stdout.write(encodeReceipt(receipt));
