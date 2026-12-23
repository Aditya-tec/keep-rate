#!/usr/bin/env node
/**
 * pnpm release:pin <version>   (spec 14.3 step 4)
 *
 * Moves both SKILL.md pins and plugin.json to a version that has just been published. Edits files only; it
 * prints the git and gh commands instead of running them, because a PR opened by the default GITHUB_TOKEN
 * would not trigger the required checks.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { checkSkill, NPM_PACKAGE, SKILL_FILES } from './sr-checks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_JSON = 'plugin/.claude-plugin/plugin.json';

function fail(message) {
  console.error(message);
  process.exit(1);
}

const [version = ''] = process.argv.slice(2).filter((arg) => arg !== '--');
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  fail('Usage: pnpm release:pin <version>   (exact X.Y.Z, no prerelease)');
}

const read = (file) => readFileSync(path.join(root, file), 'utf8');
const pin = new RegExp(`${NPM_PACKAGE}@\\d+\\.\\d+\\.\\d+`, 'g');
const changes = [];

// Build and validate every file before writing any of them.
for (const { file, name } of SKILL_FILES) {
  const text = read(file);
  if (!text.match(pin)) fail(`${file} has no ${NPM_PACKAGE}@X.Y.Z pin.`);
  const updated = text.replace(pin, `${NPM_PACKAGE}@${version}`);
  const errors = checkSkill(updated, { version, name, file });
  if (errors.length > 0) fail(errors.join('\n'));
  changes.push([file, updated]);
}
const plugin = read(PLUGIN_JSON);
const versionField = /("version"\s*:\s*")[^"]*(")/;
if (!versionField.test(plugin)) fail(`${PLUGIN_JSON} has no "version" field.`);
changes.push([PLUGIN_JSON, plugin.replace(versionField, `$1${version}$2`)]);

for (const [file, text] of changes) writeFileSync(path.join(root, file), text);

const branch = `chore/pin-${version}`;
const title = `chore: pin skills to ${NPM_PACKAGE}@${version}`;
console.log(`Pinned ${changes.map(([file]) => file).join(', ')} to ${version}.

Next (run these yourself):
  git switch -c ${branch}
  git add ${changes.map(([file]) => file).join(' ')}
  git commit -m "${title}"
  git push -u origin ${branch}
  gh pr create --title "${title}" --body "Moves the plugin and skill pins to the published ${version}."
`);
