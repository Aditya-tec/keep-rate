// Runs for every test file: applies the migrations, captures the console, and at the end inspects
// all stored rows and all log lines for addresses, secrets and payload content (SR-12, SR-13).
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterAll, expect } from 'vitest';
import { dumpDatabase, findLeaks, PAYLOAD_WORDS } from './privacy-scan';
import { consoleLines, usedSecrets } from './registry';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

function show(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return `${value.name}: ${value.message}\n${value.stack}`;
  return JSON.stringify(value) ?? String(value);
}

for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  console[method] = (...args: unknown[]) => {
    consoleLines.push(args.map(show).join(' '));
  };
}

afterAll(async () => {
  expect(findLeaks(await dumpDatabase(env.DB), usedSecrets), 'leak in D1').toEqual([]);
  const logs = consoleLines.join('\n');
  expect(findLeaks(logs, usedSecrets), `leak in the console:\n${logs}`).toEqual([]);
  expect(PAYLOAD_WORDS.exec(logs)?.[0], `payload content in the console:\n${logs}`).toBeUndefined();
});
