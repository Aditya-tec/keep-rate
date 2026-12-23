#!/usr/bin/env node
/**
 * pnpm release:prepare <version>   (spec 14.3 step 1)
 *
 * Bumps the version in packages/cli/package.json and prints the commands that open the release PR and,
 * after the merge, push the cli-v<version> tag that starts release-cli.yml.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_JSON = 'packages/cli/package.json';
// Stable releases only: a prerelease would be published under the "latest" dist-tag.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function compare(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

const [version = ''] = process.argv.slice(2).filter((arg) => arg !== '--');
if (!SEMVER.test(version)) fail('Usage: pnpm release:prepare <version>   (exact X.Y.Z, no prerelease)');

const file = path.join(root, PACKAGE_JSON);
const text = readFileSync(file, 'utf8');
const { version: current, name } = JSON.parse(text);
if (compare(version, current) <= 0) fail(`${version} is not greater than the current ${current}.`);

writeFileSync(file, text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`));

const branch = `release/cli-v${version}`;
const title = `chore(cli): release ${version}`;
console.log(`${name}: ${current} -> ${version} in ${PACKAGE_JSON}.

Next (run these yourself):
  git switch -c ${branch}
  git add ${PACKAGE_JSON}
  git commit -m "${title}"
  git push -u origin ${branch}
  gh pr create --title "${title}" --body "Release ${name} ${version}."

After the PR is merged:
  git switch main && git pull
  git tag cli-v${version} && git push origin cli-v${version}
  Approve the npm-release environment in the release-cli run.
  When ${name}@${version} is on npm: pnpm release:pin ${version}
`);
