// Spec 6.9: runs the README's Deno "paranoid mode" command against a fictional home, on this checkout's build.
// CI must test the code at hand (and the package may not be on npm yet), so a one-package registry on
// 127.0.0.1 hands Deno the `npm pack` tarball. The command is the one in the README; only the version after
// npm:keeprate-cli@ becomes the local one. Linux or macOS (the README commands are bash).
//
//   pnpm --filter ./packages/cli build
//   pnpm exec tsx scripts/deno-paranoid.ts          deno on PATH, or DENO=/path/to/deno
import { exec, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { paranoidCommands } from '../apps/web/src/lib/paranoid';
import {
  childEnv,
  composeScenario,
  getScenario,
  makeClaudeHome,
  projectSkill,
} from '../packages/testkit/src/index';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const CLI = path.join(REPO, 'packages', 'cli');
const run = promisify(execFile);

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`ok   ${message}`);
}

/** The commands of a README's Deno section, each on one line. */
async function readmeCommands(file: string, heading: string): Promise<string[]> {
  const readme = (await readFile(path.join(REPO, file), 'utf8')).replaceAll('\r\n', '\n');
  const blocks =
    readme
      .split(heading)[1]
      ?.split('\n## ')[0]
      ?.matchAll(/```sh\n([\s\S]*?)```/g) ?? [];
  return [...blocks]
    .flatMap(([, block = '']) => block.replaceAll(/\\\n\s*/g, '').split('\n'))
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** Without what may differ between the places that show a command: quotes, the version, the API subdomain. */
const flagsOnly = (command: string): string =>
  command
    .replaceAll(/\\\n\s*/g, '')
    .replaceAll('"', '')
    .replaceAll(/@\d+\.\d+\.\d+/g, '')
    .replaceAll(/<(CF_SUBDOMAIN|subdomain)>/g, '<sub>')
    .replaceAll(/\s+/g, ' ');

/** The README's local report command, after checking that the other places show the same flags. */
async function reportCommand(): Promise<string> {
  const [report = '', share = ''] = await readmeCommands('README.md', '## Paranoid mode (Deno)');
  check(
    /^deno run .* npm:keeprate-cli@\d+\.\d+\.\d+$/.test(report),
    'the README has the Deno report command',
  );
  check(
    !/ (-A|--allow-all|--allow-(net|write|run|sys|ffi|import))\b/.test(report),
    'it grants no network, write, process, system or native access',
  );
  const shown = [report, share].map(flagsOnly);
  const cliReadme = await readmeCommands('packages/cli/README.md', '## Paranoid mode with Deno');
  check(isDeepStrictEqual(cliReadme.map(flagsOnly), shown), "the package's README shows the same commands");
  const origins = JSON.parse(await readFile(path.join(REPO, 'config', 'origins.json'), 'utf8')).production;
  const web = paranoidCommands(origins.site, origins.api);
  // The website shows the real API host once config/origins.json has it.
  const apiHost = new URL(origins.api).host.replace('cf_subdomain', '<sub>');
  check(
    isDeepStrictEqual(
      [web.local, web.share].map(flagsOnly),
      shown.map((command) => command.replace('keeprate-api.<sub>.workers.dev', apiHost)),
    ),
    'and so does the website',
  );
  return report;
}

async function serve(listener: RequestListener): Promise<{ origin: string; close(): void }> {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/** An npm registry that knows one version of one package: the tarball of this checkout. */
async function registry(work: string) {
  await run('npm', ['pack', '--ignore-scripts', '--pack-destination', work], { cwd: CLI });
  const name = (await readdir(work)).find((file) => file.endsWith('.tgz'));
  if (!name) throw new Error('npm pack made no tarball');
  const tarball = await readFile(path.join(work, name));
  const { version, bin } = JSON.parse(await readFile(path.join(CLI, 'package.json'), 'utf8'));
  let origin = '';
  const server = await serve((request, response) => {
    if (request.url?.endsWith('.tgz')) return void response.end(tarball);
    if (request.url !== '/keeprate-cli') return void response.writeHead(404).end();
    const dist = {
      tarball: `${origin}/keeprate-cli/-/${name}`,
      integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
    };
    response.end(
      JSON.stringify({
        name: 'keeprate-cli',
        'dist-tags': { latest: version },
        versions: { [version]: { name: 'keeprate-cli', version, bin, dist } },
      }),
    );
  });
  origin = server.origin;
  return { ...server, version: version as string };
}

interface Outcome {
  code: number;
  stdout: string;
  stderr: string;
}

async function main(): Promise<void> {
  const readme = await reportCommand();
  const work = await mkdtemp(path.join(tmpdir(), 'kr-deno-'));
  const npm = await registry(work);
  // The demo home of the README's numbers, plus a skill in the project's own .claude folder.
  const home = await makeClaudeHome(
    composeScenario(getScenario('demo'), { skills: [projectSkill('release-runbook')] }),
    { now: new Date(), root: work },
  );
  let requests = 0;
  const trap = await serve((_request, response) => {
    requests++;
    response.writeHead(404).end();
  });
  try {
    const command = readme.replace(/npm:keeprate-cli@\S+$/, `npm:keeprate-cli@${npm.version}`);
    const deno = process.env.DENO;
    const env: Record<string, string> = {
      ...childEnv(home),
      DENO_DIR: path.join(work, 'deno-dir'),
      DENO_NO_PROMPT: '1',
      DENO_NO_UPDATE_CHECK: '1',
      NPM_CONFIG_REGISTRY: `${npm.origin}/`,
    };
    if (deno) env.PATH = `${path.dirname(deno)}${path.delimiter}${env.PATH}`;
    const shell = (line: string, extra: Record<string, string> = {}): Promise<Outcome> =>
      new Promise((resolve) => {
        const options = { shell: 'bash', cwd: home.cwd, env: { ...env, ...extra }, timeout: 120_000 };
        exec(line, options, (error, stdout, stderr) => {
          const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
          resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        });
      });

    const report = await shell(command);
    console.log(report.stdout.split('\n').slice(0, 5).join('\n'));
    const problem = report.code === 0 ? '' : `: ${report.stderr}`;
    check(report.code === 0, `the report runs under Deno (exit ${report.code})${problem}`);

    // Nothing may be missing for want of a permission: the same report as under Node.
    const [underDeno, underNode] = await Promise.all([
      shell(`${command} --json`),
      run(process.execPath, [path.join(CLI, 'dist', 'keeprate.mjs'), '--json'], {
        cwd: home.cwd,
        env: childEnv(home),
      }),
    ]);
    const totals = JSON.parse(underDeno.stdout).totals;
    check(
      totals.installed === 35 && totals.used === 6,
      `it finds ${totals.installed} skills, ${totals.used} used`,
    );
    check(underDeno.stdout === underNode.stdout, 'it is the same report as under Node');

    const refused = (outcome: Outcome) =>
      outcome.code === 7 &&
      outcome.stderr.includes('Nothing was sent') &&
      !/Something went wrong|\n\s+at /.test(outcome.stderr);
    const share = await shell(`${command} share --dry-run`);
    check(
      refused(share),
      `share --dry-run without --allow-net stops cleanly (exit ${share.code}): ${share.stderr.trim()}`,
    );

    // The same command, pointed at a local server: the refusal is Deno's permission, not a missing network.
    const pointed = command.replace('--allow-env=', '--allow-env=KEEPRATE_SITE,');
    const site = { KEEPRATE_SITE: trap.origin };
    const denied = await shell(`${pointed} share --dry-run`, site);
    check(refused(denied) && requests === 0, `no request reaches the server (${requests} seen)`);
    const allowed = pointed.replace('deno run ', `deno run --allow-net=${new URL(trap.origin).host} `);
    await shell(`${allowed} share --dry-run`, site);
    check(requests > 0, 'with --allow-net the same command does reach it, so the test can tell');
  } finally {
    npm.close();
    trap.close();
    await home.cleanup();
    await rm(work, { recursive: true, force: true });
  }
}

await main();
