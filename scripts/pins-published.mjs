#!/usr/bin/env node
/**
 * The "pins-published" check (spec 14.3): the version pinned by the plugin and skills must exist on npm,
 * otherwise the "npm install keeprate-cli@X.Y.Z" of the skills fails for users.
 *
 * Before the first release nothing from 1.0.0 upwards is published, so that case only warns (ADR-017).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { NPM_PACKAGE } from './sr-checks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'plugin/.claude-plugin/plugin.json'), 'utf8'));

const response = await fetch(`https://registry.npmjs.org/${NPM_PACKAGE}`, {
  headers: { accept: 'application/vnd.npm.install-v1+json' },
  signal: AbortSignal.timeout(20_000),
});
if (!response.ok && response.status !== 404) {
  console.error(`FAIL pins-published: the npm registry answered ${response.status}.`);
  process.exit(1);
}

const published = response.ok ? Object.keys((await response.json()).versions ?? {}) : [];
if (published.includes(version)) {
  console.log(`pins-published passed: ${NPM_PACKAGE}@${version} is on npm.`);
} else if (published.every((v) => v.startsWith('0.'))) {
  console.log(`::warning::pins-published: ${NPM_PACKAGE}@${version} is not released yet (pre-launch).`);
} else {
  console.error(`FAIL pins-published: ${NPM_PACKAGE}@${version} is pinned but not on npm.`);
  process.exit(1);
}
