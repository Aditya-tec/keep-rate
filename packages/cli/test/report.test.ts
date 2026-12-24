// `keeprate report`: the default output (spec 6.2, Appendix A), --json, --html and the flags.
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeReceipt } from '@keeprate/protocol';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityFile, runCli, SITE } from './helpers';

const homes: ClaudeHome[] = [];
async function make(name: Parameters<typeof makeClaudeHome>[0]): Promise<ClaudeHome> {
  const home = await makeClaudeHome(name);
  homes.push(home);
  return home;
}
afterAll(async () => {
  for (const home of homes) await home.cleanup();
});

const receiptOf = (text: string) => {
  const url = /https:\/\/\S+\/r\/#\S+/.exec(text)?.[0] as string;
  const decoded = decodeReceipt(url.slice(url.indexOf('#')));
  if (!decoded.ok) throw new Error(decoded.reason);
  return decoded.value;
};

describe('demo home', () => {
  let demo: ClaudeHome;
  beforeAll(async () => {
    demo = await make('demo');
  });

  it('prints the report of spec 6.2 with the exact copy', async () => {
    const { code, stdout, stderr } = await runCli(demo, []);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    const lines = stdout.split('\n');
    expect(lines[0]).toBe('KeepRate · your Claude Code skills · last 30 days');
    expect(lines[1]).toMatch(
      /^Sources: skillUsage ✓ {2}transcripts ✓ \(\d+d\) {2}plugins ✓ \(4\) {2}skills\.sh ✓$/,
    );
    expect(stdout).toContain('  Installed 34   Used 6   Unused 22   Too new 6\n');
    expect(stdout).toContain('  Unused skills cost ≈2,100 tokens on every turn (estimate).\n');
    expect(stdout).toMatch(/ {2}USED {30}uses \(30d\) {3}last used\n {2}frontend-polish {27}41 {6}2d ago\n/);
    expect(stdout).toMatch(
      / {2}UNUSED · installed ≥14 days {7}≈tokens\/turn {3}scope\n {2}doc-weaver +142 {3}personal\n/,
    );
    expect(stdout).toContain('pdf-wizard                                  86   plugin:paperwork\n');
    expect(stdout).toContain('  6 skills were installed less than 14 days ago, too new to judge.\n');
    expect(stdout).toContain('  You are: THE SKILL HOARDER · keep rate 21%\n');
    expect(stdout).toContain('  Your Skill Receipt (opens in your browser, nothing is uploaded):\n');
    expect(stdout).toContain(
      "  Compare with everyone → npx keeprate-cli share   (you'll see exactly what's sent first)\n",
    );
    expect(stdout).toContain('  Prune safely → run /skill-doctor inside Claude Code');
    const receipt = receiptOf(stdout);
    expect(receipt).toMatchObject({ v: 1, w: 30, i: 34, e: 28, u: 6, t: 2100, a: 'hoarder' });
    expect(receipt.f).toBeUndefined();
  });

  it('emits schema 1 JSON with sanitised names, numbers and the receipt link', async () => {
    const { code, stdout } = await runCli(demo, ['--json']);
    expect(code).toBe(0);
    const json = JSON.parse(stdout);
    expect(json).toMatchObject({
      schema: 1,
      version: '1.0.0',
      windowDays: 30,
      noData: false,
      totals: { installed: 34, eligible: 28, used: 6, unused: 22, tooNew: 6, disabled: 0 },
      tokensWasted: 2100,
      archetype: { key: 'hoarder', label: 'The Skill Hoarder', band: 'r2' },
    });
    expect(json.receiptUrl.startsWith(`${SITE}/r/#1.`)).toBe(true);
    expect(json.skills).toHaveLength(34);
    expect(Object.keys(json.skills[0]).sort()).toEqual(
      [
        'disableModelInvocation',
        'eligible',
        'invokeName',
        'lastUsedAt',
        'lifetimeCount',
        'name',
        'override',
        'scope',
        'shadowed',
        'status',
        'tokensEstimate',
        'usesWindow',
      ].sort(),
    );
    // No paths, project names or descriptions (spec 6.2).
    expect(stdout).not.toContain(demo.home);
    expect(stdout).not.toContain('orchard');
    expect(stdout).not.toContain('harbor-api');
  });

  it('honours --window and --no-receipt', async () => {
    const week = await runCli(demo, ['report', '--window=7']);
    expect(week.stdout).toContain('last 7 days');
    expect(week.stdout).toContain('uses (7d)');
    expect(receiptOf(week.stdout).w).toBe(7);
    const bare = await runCli(demo, ['--no-receipt']);
    expect(bare.stdout).not.toContain('Skill Receipt');
    expect(bare.stdout).not.toContain('/r/#');
    expect(JSON.parse((await runCli(demo, ['--json', '--no-receipt'])).stdout).receiptUrl).toBeNull();
  });

  it('adds the contributor number to the receipt once the machine has shared', async () => {
    const file = identityFile(demo);
    await mkdir(path.dirname(file), { recursive: true });
    const secret = `kr1_${'A'.repeat(43)}`;
    await writeFile(
      file,
      JSON.stringify({ v: 1, secret, createdAt: demo.now.toISOString(), contributor: 137 }),
    );
    const { stdout } = await runCli(demo, []);
    expect(receiptOf(stdout).f).toBe(137);
    expect(stdout).not.toContain(secret);
  });

  it('colours only when asked to or on a terminal', async () => {
    expect((await runCli(demo, [], { env: { NO_COLOR: '', FORCE_COLOR: '1' } })).stdout).toContain('\x1b[1m');
    expect((await runCli(demo, [], { env: { NO_COLOR: '' }, outTTY: true })).stdout).toContain('\x1b[1m');
    expect((await runCli(demo, [], { env: { NO_COLOR: '' } })).stdout).not.toContain('\x1b[');
    expect((await runCli(demo, [], { env: { FORCE_COLOR: '1' } })).stdout).not.toContain('\x1b[');
    expect(
      (await runCli(demo, [], { env: { NO_COLOR: '', FORCE_COLOR: '0' }, outTTY: true })).stdout,
    ).not.toContain('\x1b[');
  });

  it('writes an offline receipt with the real names and nothing external', async () => {
    const { code, stderr } = await runCli(demo, ['--html', 'receipt.html']);
    expect(code).toBe(0);
    expect(stderr).toBe('Wrote receipt.html (private: it shows your real skill names).\n');
    const html = await readFile(path.join(demo.cwd, 'receipt.html'), 'utf8');
    expect(html).toContain('Private file: it shows your real local skill names');
    expect(html).toContain('frontend-polish');
    expect(html).toContain('pdf-wizard');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script|<link|<img|<a |\bsrc=|\bhref=|url\(|@import|https?:\/\//i);
    // Writing again over our own file is fine.
    expect((await runCli(demo, ['--html', 'receipt.html'])).code).toBe(0);
  });

  it('never writes the HTML over Claude Code files', async () => {
    await writeFile(path.join(demo.cwd, 'notes.txt'), 'mine');
    for (const target of [
      path.join(demo.cfgDir, 'receipt.html'),
      demo.claudeJsonPath,
      path.join('.claude', 'r.html'),
      'notes.txt',
      '.',
      path.join('missing-folder', 'r.html'),
    ]) {
      const { code, stderr } = await runCli(demo, ['--html', target]);
      expect(code, target).toBe(2);
      expect(stderr).toContain('Not writing the HTML file');
    }
    expect(await readFile(path.join(demo.cwd, 'notes.txt'), 'utf8')).toBe('mine');
  });

  it('does not follow a symlinked folder into the config dir', async () => {
    const link = path.join(demo.cwd, 'shortcut');
    await symlink(demo.cfgDir, link, process.platform === 'win32' ? 'junction' : 'dir');
    const { code } = await runCli(demo, ['--html', path.join('shortcut', 'r.html')]);
    expect(code).toBe(2);
  });
});

describe('other homes', () => {
  it('exits 3 when there is no Claude data', async () => {
    const empty = await make('empty');
    const { code, stdout, stderr } = await runCli(empty, []);
    expect(code).toBe(3);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      'No Claude Code data found in ~/.claude. Have you used Claude Code on this machine? Try --config-dir <path>, or run "npx keeprate-cli doctor".\n',
    );
    const json = await runCli(empty, ['--json']);
    expect(json.code).toBe(3);
    expect(JSON.parse(json.stdout)).toMatchObject({ schema: 1, noData: true, receiptUrl: null });
  });

  it('reads --config-dir (also "~") and CLAUDE_CONFIG_DIR', async () => {
    const two = await make('two-profiles-merge');
    const argv = two.configDirs.flatMap((dir) => ['--config-dir', dir]);
    const merged = JSON.parse((await runCli(two, [...argv, '--json'])).stdout);
    expect(merged.totals.installed).toBe(two.expected.installed);
    expect(merged.totals.used).toBe(two.expected.used);
    const tilde = await runCli(two, ['--config-dir', '~/.claude-work', '--json']);
    expect(JSON.parse(tilde.stdout).totals.installed).toBeLessThan(two.expected.installed);

    const moved = await make('claude-config-dir-override');
    const json = JSON.parse((await runCli(moved, ['--json'])).stdout);
    expect(json.totals.installed).toBe(moved.expected.installed);
    for (const name of moved.expected.notInstalled) expect(JSON.stringify(json)).not.toContain(name);
  });

  it('reads other projects only with --all-projects', async () => {
    const projects = await make('project-skills');
    const without = JSON.parse((await runCli(projects, ['--json'])).stdout);
    expect(without.totals.installed).toBe(projects.expected.installed);
    const all = JSON.parse((await runCli(projects, ['--all-projects', '--json'])).stdout);
    expect(all.totals.installed).toBe(projects.expected.allProjects.installed);
  });

  it('labels lifetime counts when there are no transcripts', async () => {
    const home = await make('skillUsage-only');
    const { stdout } = await runCli(home, []);
    expect(stdout).toContain('uses (all time)');
    expect(stdout).toContain('transcripts ✗');
    expect(stdout).not.toMatch(/\(\d+d\)/);
  });

  it('shows "≥1" for a skill that only skillUsage saw, and disabled and shadowed skills', async () => {
    const home = await make('both-sources-merge');
    const { stdout } = await runCli(home, []);
    expect(stdout).toContain('≥1');

    const overrides = await make('skill-overrides');
    const off = await runCli(overrides, []);
    expect(off.stdout).toContain(`Disabled ${overrides.expected.disabled}`);
    const html = await runCli(overrides, ['--html', 'out.html']);
    expect(html.code).toBe(0);
    expect(await readFile(path.join(overrides.cwd, 'out.html'), 'utf8')).toContain(
      '<caption>DISABLED</caption>',
    );

    const duplicates = await make('duplicate-invoke-names');
    const shadowed = await runCli(duplicates, []);
    expect(shadowed.stdout).toContain('(shadowed)');
    expect(shadowed.stdout).toMatch(/\d+ warnings\. Details: npx keeprate-cli doctor/);
  });

  it('caps very long lists', async () => {
    const home = await make('many-skills-300');
    const { stdout } = await runCli(home, []);
    expect(stdout).toMatch(/… and \d+ more \(see --json\)/);
    expect(JSON.parse((await runCli(home, ['--json'])).stdout).skills).toHaveLength(home.expected.installed);
  });

  it('escapes HTML from hostile names and descriptions', async () => {
    for (const scenario of ['hostile-names', 'injection-descriptions'] as const) {
      const home = await make(scenario);
      expect((await runCli(home, ['--html', 'r.html'])).code).toBe(0);
      const html = await readFile(path.join(home.cwd, 'r.html'), 'utf8');
      for (const raw of home.expected.htmlMustEscape) expect(html).not.toContain(raw);
      const text = await runCli(home, []);
      const json = await runCli(home, ['--json']);
      for (const forbidden of home.expected.forbiddenOutput) {
        expect(text.stdout).not.toContain(forbidden);
        expect(json.stdout).not.toContain(forbidden);
      }
    }
  });

  it('works from the home folder itself and without a current folder', async () => {
    const home = await make('both-sources-merge');
    const atHome = await runCli(home, ['--json'], { cwd: home.home });
    expect(atHome.code).toBe(0);
    const gone = await runCli(home, ['--json'], { cwd: '' });
    expect(gone.code).toBe(0);
    expect(JSON.parse(gone.stdout).totals.installed).toBeGreaterThan(0);
  });
});
