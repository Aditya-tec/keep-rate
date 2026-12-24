// Builds the testkit "demo" home (fictional data), runs core over it and prints its Skill Receipt link for
// the local preview server. Nothing here reads your real ~/.claude, and nothing is sent anywhere.
//
//   pnpm exec tsx launch/scripts/demo-receipt.ts [--port 4327] [--cleanup]
//
// It writes two generated, git-ignored things under launch/:
//   .preview/     a copy of the built /r/ page plus name files for the demo's fictional public skills
//   .demo/env.sh  bash exports that point a shell at the demo home (used by demo.tape)

import { existsSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type Analysis, analyze, buildReceipt } from '../../packages/core/src/index';
import { nodeFs } from '../../packages/core/test/helpers/node-fs';
import { namesShardPath, type Receipt, receiptUrl } from '../../packages/protocol/src/index';
import { type ClaudeHome, makeClaudeHome } from '../../packages/testkit/src/index';

export const REPO = fileURLToPath(new URL('../../', import.meta.url));
export const PREVIEW_DIR = path.join(REPO, 'launch', '.preview');
export const ENV_FILE = path.join(REPO, 'launch', '.demo', 'env.sh');

/**
 * Skills the demo treats as "not in the public catalog", so they render as PRIVATE SKILL. Every name is made
 * up; which ones are private is a choice made for the sample images.
 */
export const PRIVATE_DEMO_SKILLS: ReadonlySet<string> = new Set([
  'log-detective',
  'bug-sleuth',
  'meeting-minutes',
  'data-gardener',
]);

export interface Demo {
  home: ClaudeHome;
  analysis: Analysis;
  receipt: Receipt;
}

export async function buildDemo(): Promise<Demo> {
  const home = await makeClaudeHome('demo', { now: new Date() });
  const analysis = await analyze({
    fs: nodeFs,
    now: home.now,
    env: {
      home: home.home,
      configDirs: home.configDirs,
      claudeJsonCandidates: [
        ...home.configDirs.map((dir) => path.join(dir, '.claude.json')),
        path.join(home.home, '.claude.json'),
      ],
      cwd: home.cwd,
      agentsLockCandidates: [
        path.join(home.home, '.agents', '.skill-lock.json'),
        path.join(home.home, '.local', 'share', 'skills', '.skill-lock.json'),
      ],
      // The home's own (empty) directory: never the managed settings of the machine running this.
      managedDirs: [home.managedDir],
    },
    windowDays: 30,
    allProjects: false,
  });
  const { installed, eligible, used } = analysis.totals;
  if (installed !== 34 || eligible !== 28 || used !== 6) {
    await home.cleanup();
    throw new Error(`demo home changed: ${installed} installed, ${eligible} eligible, ${used} used`);
  }
  return { home, analysis, receipt: buildReceipt(analysis) };
}

const siteBuilt = (): boolean => existsSync(path.join(REPO, 'apps', 'web', 'dist', 'r', 'index.html'));

/** A minimal copy of the built site that can draw the demo receipt. It holds no synthetic community data. */
export async function preparePreview({ analysis, receipt }: Demo): Promise<void> {
  const dist = path.join(REPO, 'apps', 'web', 'dist');
  if (!siteBuilt()) throw new Error('The site is not built. See "Regenerate" in launch/README.md.');
  await rm(PREVIEW_DIR, { recursive: true, force: true });
  await mkdir(PREVIEW_DIR, { recursive: true });
  for (const item of ['r', '_astro', '_headers', 'favicon.svg', '404.html']) {
    await cp(path.join(dist, item), path.join(PREVIEW_DIR, item), { recursive: true });
  }
  // serve.mjs needs an index.html. The real landing page stays out: its counters are synthetic.
  await writeFile(
    path.join(PREVIEW_DIR, 'index.html'),
    '<!doctype html><title>KeepRate demo preview</title><a href="/r/">/r/</a>\n',
  );

  const shards = new Map(receipt.s.map(([fp8]) => [namesShardPath(fp8), {} as Record<string, string>]));
  for (const skill of analysis.skills) {
    const shard = shards.get(namesShardPath(skill.fp8));
    if (shard && !PRIVATE_DEMO_SKILLS.has(skill.name)) shard[skill.fp8] = skill.sanitizedName;
  }
  const data = path.join(PREVIEW_DIR, 'data', 'v1');
  await mkdir(path.join(data, 'names'), { recursive: true });
  for (const [file, names] of shards) await writeFile(path.join(data, file), JSON.stringify(names));
  // Not ready: there is no real community data, so the page must not show a percentile.
  await writeFile(path.join(data, 'distribution.json'), JSON.stringify({ schema: 1, ready: false }));
}

const shellQuote = (value: string): string => `'${value.replaceAll('\\', '/').replaceAll("'", `'\\''`)}'`;

/** Bash exports for recording: the demo home, a clean prompt, and npm's real cache so npx starts fast. */
export async function writeShellSetup(home: ClaudeHome): Promise<void> {
  const npmCache =
    process.env.npm_config_cache ??
    (process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'npm-cache')
      : path.join(os.homedir(), '.npm'));
  const variables = {
    ...home.env,
    CLAUDE_CONFIG_DIR: home.cfgDir,
    npm_config_cache: npmCache,
    npm_config_yes: 'true',
    npm_config_update_notifier: 'false',
    PS1: '$ ',
  };
  const lines = [
    '# Generated by launch/scripts/demo-receipt.ts. Source it to point a bash shell at the fictional demo home.',
    'unset CLAUDE_CODE_PLUGIN_CACHE_DIR KEEPRATE_SITE KEEPRATE_API',
    ...Object.entries(variables)
      .filter(([key]) => key !== 'KEEPRATE_TEST_MANAGED_DIR')
      .map(([key, value]) => `export ${key}=${shellQuote(value)}`),
    `cd ${shellQuote(home.cwd)}`,
  ];
  await mkdir(path.dirname(ENV_FILE), { recursive: true });
  await writeFile(ENV_FILE, `${lines.join('\n')}\n`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { port: { type: 'string', default: '4327' }, cleanup: { type: 'boolean', default: false } },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be 1 to 65535');

  const demo = await buildDemo();
  const { home, analysis, receipt } = demo;
  // Recording the GIF needs only the demo home, so an unbuilt site is not an error here.
  const preview = siteBuilt();
  if (preview) await preparePreview(demo);
  if (!values.cleanup) await writeShellSetup(home);

  const { totals, tokensWasted, archetypeLabel } = analysis;
  console.log(
    `Demo home (fictional): ${totals.installed} installed, ${totals.eligible} eligible, ${totals.used} used, ` +
      `${totals.tooNew} too new, ≈${tokensWasted} tokens unused, ${archetypeLabel}`,
  );
  if (values.cleanup) {
    await home.cleanup();
  } else {
    console.log(`DEMO_HOME=${home.home}`);
    console.log('Shell setup for recording: source launch/.demo/env.sh');
  }
  if (!preview) {
    console.log('No preview: the site is not built (see launch/README.md).');
    return;
  }
  console.log(`Serve: node apps/web/scripts/serve.mjs --dir "${PREVIEW_DIR}" --port ${port}`);
  console.log(`Receipt URL: ${receiptUrl(`http://127.0.0.1:${port}`, receipt)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
