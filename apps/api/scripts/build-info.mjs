// Writes dist/build-info.json: the public keys to embed and the commit SHA reported by /v1/health.
// Runs as wrangler's [build] command (deploy and dev), and before typecheck and tests.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '..');
const keysFile = path.resolve(root, '../../jobs/keys/public-keys.json');
const outFile = path.join(root, 'dist', 'build-info.json');

/** jobs/keys/public-keys.json, or null before the keys exist. A broken file fails the build. */
function publicKeys() {
  if (!existsSync(keysFile)) {
    console.warn('build-info: jobs/keys/public-keys.json is absent; the Worker will not verify catalog IDs.');
    return null;
  }
  const text = readFileSync(keysFile, 'utf8');
  if (text.includes('PRIVATE KEY')) throw new Error('public-keys.json must not contain a private key');
  return JSON.parse(text);
}

function commitSha() {
  let sha = process.env.GITHUB_SHA ?? '';
  if (!sha) {
    try {
      sha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      sha = '';
    }
  }
  return /^[0-9a-f]{40}$/.test(sha) ? sha.slice(0, 7) : 'dev';
}

const text = `${JSON.stringify({ sha: commitSha(), publicKeys: publicKeys() }, null, 2)}\n`;
if (!existsSync(outFile) || readFileSync(outFile, 'utf8') !== text) {
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, text);
}
