#!/usr/bin/env node
/**
 * pnpm release:pin <version>                 (spec 14.3 step 4)
 * pnpm release:pin [<version>] --dry-run
 *
 * Moves every keeprate-cli@X.Y.Z pin to a version that has just been published: both SKILL.md files, the
 * READMEs and the docs that show a command, and plugin.json. Records of the past (HISTORY) keep their
 * versions. Every change is built and checked before anything is written. --dry-run makes the same checks,
 * lists what would move and writes nothing; without a version it tries a made-up one.
 *
 * Edits files only; it prints the git and gh commands instead of running them, because a PR opened by the
 * default GITHUB_TOKEN would not trigger the required checks.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { checkSkill, NPM_PACKAGE, SKILL_FILES } from './sr-checks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_JSON = 'plugin/.claude-plugin/plugin.json';
/** Decisions and reports say what was true when they were written. */
const HISTORY = new Set([
  'docs/DECISIONS.md',
  'docs/LAUNCH_REPORT.md',
  'docs/RECON.md',
  'docs/SECURITY_AUDIT.md',
  'docs/SPEC.md',
]);

const isDoc = (file) =>
  file === 'README.md' || file === 'packages/cli/README.md' || /^docs\/[^/]+\.md$/.test(file);

function fail(message) {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const dryRun = args.includes('--dry-run');
const rest = args.filter((arg) => arg !== '--dry-run');
const version = rest[0] ?? (dryRun ? '999.0.0' : '');
if (rest.length > 1 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  fail('Usage: pnpm release:pin <version> [--dry-run]   (exact X.Y.Z, no prerelease)');
}

const read = (file) => readFileSync(path.join(root, file), 'utf8');
const pin = new RegExp(`${NPM_PACKAGE}@\\d+\\.\\d+\\.\\d+`, 'g');
const moved = `${NPM_PACKAGE}@${version}`;
/** [file, new text, what it pins now] */
const changes = [];
const plan = (file, before, after, found) => {
  if (after !== before) changes.push([file, after, found]);
};
const pinned = (found) => `${[...new Set(found)].join(', ')} (${found.length})`;

// Build and validate every file before writing any of them.
for (const { file, name } of SKILL_FILES) {
  const text = read(file);
  const found = text.match(pin);
  if (!found) fail(`${file} has no ${NPM_PACKAGE}@X.Y.Z pin.`);
  const updated = text.replace(pin, moved);
  const errors = checkSkill(updated, { version, name, file });
  if (errors.length > 0) fail(errors.join('\n'));
  plan(file, text, updated, pinned(found));
}

// Every Markdown file of the repository, so that a new pin can't be left behind unnoticed.
const skills = new Set(SKILL_FILES.map(({ file }) => file));
const markdown = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md'],
  { cwd: root, encoding: 'utf8' },
)
  .split('\0')
  .filter(
    (file) => file !== '' && !skills.has(file) && !HISTORY.has(file) && existsSync(path.join(root, file)),
  );
for (const file of markdown) {
  const text = read(file);
  const found = text.match(pin);
  if (!found) continue;
  if (!isDoc(file))
    fail(`${file} has a ${NPM_PACKAGE} pin that release:pin does not know: see isDoc, HISTORY.`);
  plan(file, text, text.replace(pin, moved), pinned(found));
}

const plugin = read(PLUGIN_JSON);
const versionField = /("version"\s*:\s*")([^"]*)(")/;
const current = plugin.match(versionField)?.[2];
if (current === undefined) fail(`${PLUGIN_JSON} has no "version" field.`);
plan(PLUGIN_JSON, plugin, plugin.replace(versionField, `$1${version}$3`), `version ${current}`);

if (dryRun) {
  console.log(`Dry run, nothing is written. Moving to ${version} would change:`);
  for (const [file, , found] of changes) console.log(`  ${file}: ${found}`);
  console.log('release:pin self-check passed.');
  process.exit(0);
}

for (const [file, text] of changes) writeFileSync(path.join(root, file), text);

const files = changes.map(([file]) => file);
const branch = `chore/pin-${version}`;
const title = `chore: pin ${NPM_PACKAGE}@${version}`;
console.log(`Pinned ${files.join(', ')} to ${version}.

Next (run these yourself):
  git switch -c ${branch}
  git add ${files.join(' ')}
  git commit -m "${title}"
  git push -u origin ${branch}
  gh pr create --title "${title}" --body "Moves the plugin, skill and README pins to the published ${version}."
`);
