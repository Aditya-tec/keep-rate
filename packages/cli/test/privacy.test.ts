// SR-03 and SR-04: no canary (tokens, settings env, transcript secrets, paths, project names) in any
// output, file, payload, receipt fragment or request. Plus the text of `keeprate privacy`.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeReceipt, validatePayload } from '@keeprate/protocol';
import { type ClaudeHome, findCanaries, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATA_INVENTORY, DATA_READ, PRIVACY_NOTES, PRIVACY_PROMISE } from '../src/copy';
import { identityFile, type Result, runCli, webFor } from './helpers';

let home: ClaudeHome;
beforeAll(async () => {
  home = await makeClaudeHome('privacy-canaries');
});
afterAll(() => home.cleanup());

/** Everything a run produced, with the receipt fragments decoded. */
function everything(result: Result): string {
  const text = `${result.stdout}\n${result.stderr}\n${result.questions.join('\n')}`;
  const fragments = [...text.matchAll(/\/r\/#(1\.[A-Za-z0-9_-]+)/g)].map((match) => {
    const decoded = decodeReceipt(match[1] as string);
    if (!decoded.ok) throw new Error('bad receipt');
    return JSON.stringify(decoded.value);
  });
  return [text, ...fragments].join('\n');
}

describe('canaries', () => {
  it('are planted in this home', () => {
    expect(home.canaries.length).toBeGreaterThan(10);
  });

  it('never appear, in any command', async () => {
    const web = webFor(home);
    const runs: [string[], number][] = [
      [[], 0],
      [['--json'], 0],
      [['--all-projects', '--json'], 0],
      [['--all-projects'], 0],
      [['--html', 'canary.html'], 0],
      [['--open'], 0],
      [['doctor'], 0],
      [['doctor', '--redacted'], 0],
      [['doctor', '--all-projects'], 0],
      [['privacy'], 0],
      [['share', '--dry-run'], 0],
      [['share', '--dry-run', '--json'], 0],
      [['share'], 5],
      [['whoami'], 0],
    ];
    for (const [argv, expected] of runs) {
      const result = await runCli(home, argv, { web });
      expect(result.code, argv.join(' ')).toBe(expected);
      expect(findCanaries(everything(result)), argv.join(' ')).toEqual([]);
    }
    const html = await readFile(path.join(home.cwd, 'canary.html'), 'utf8');
    expect(findCanaries(html)).toEqual([]);

    // A real submission, then everything that reads it back.
    const dry = JSON.parse((await runCli(home, ['share', '--dry-run', '--json'], { web })).stdout);
    const sent = await runCli(home, ['share', '--confirm', dry.sha256.slice(0, 16)], { web });
    expect(sent.code).toBe(0);
    expect(findCanaries(everything(sent))).toEqual([]);
    expect(dry.payload.skills.length).toBeGreaterThan(0);
    expect(validatePayload(dry.payload).ok).toBe(true);
    for (const argv of [['whoami'], ['whoami', '--remote'], [], ['forget']]) {
      const result = await runCli(home, argv, { web });
      expect(result.code).toBe(0);
      expect(findCanaries(everything(result))).toEqual([]);
    }

    expect(web.requests.length).toBeGreaterThan(5);
    const wire = web.requests
      .map((r) => `${r.method} ${r.url} ${JSON.stringify(r.headers)} ${Buffer.from(r.body).toString('utf8')}`)
      .join('\n');
    expect(findCanaries(wire)).toEqual([]);
  });

  it('names no private skill and sends no name, path or description', async () => {
    const web = webFor(home, { entries: [] });
    const { stdout } = await runCli(home, ['share', '--dry-run', '--json'], { web });
    const { payload } = JSON.parse(stdout);
    expect(payload.skills).toEqual([]);
    expect(payload.unmatched).toBeGreaterThan(0);
    for (const skill of home.expected.skills) expect(stdout).not.toContain(skill.name);
  });

  it('writes no canary into its own files', async () => {
    const web = webFor(home);
    const dry = JSON.parse((await runCli(home, ['share', '--dry-run', '--json'], { web })).stdout);
    await runCli(home, ['share', '--confirm', dry.sha256], { web });
    expect(findCanaries(await readFile(identityFile(home), 'utf8'))).toEqual([]);
  });
});

describe('keeprate privacy', () => {
  it('prints the promise of spec 12.1 verbatim', async () => {
    const spec = await readFile(new URL('../../../docs/SPEC.md', import.meta.url), 'utf8');
    const section = spec.slice(spec.indexOf('### 12.1'), spec.indexOf('### 12.2'));
    const quoted = section
      .split(/\r?\n/)
      .filter((line) => line.startsWith('> '))
      .map((line) => line.slice(2).replaceAll('**', ''));
    expect(quoted).toHaveLength(3);
    expect(PRIVACY_PROMISE).toEqual(quoted);
    const { code, stdout } = await runCli(home, ['privacy']);
    expect(code).toBe(0);
    for (const paragraph of quoted) expect(stdout).toContain(paragraph);
    expect(stdout).toContain('npx keeprate-cli forget');
  });

  it('lists what is read, kept and written', async () => {
    const { stdout } = await runCli(home, ['privacy']);
    expect(stdout).toContain(
      'Claude Code settings files\n    Only the skillOverrides and enabledPlugins keys',
    );
    for (const [source] of DATA_READ) expect(stdout).toContain(source);
    for (const [data] of DATA_INVENTORY) expect(stdout).toContain(data);
    expect(stdout).toContain('identity.json');
    expect(stdout).not.toContain(home.home);
  });

  it('says what the promise leaves out: npx, private counts, receipt hashes, backups, the minute', async () => {
    const { stdout } = await runCli(home, ['privacy']);
    for (const note of PRIVACY_NOTES) expect(stdout).toContain(note);
    const doc = await readFile(new URL('../../../docs/PRIVACY.md', import.meta.url), 'utf8');
    const flat = doc.replaceAll(/[`*]/g, '').replaceAll(/\s+/g, ' ');
    for (const text of [stdout, flat]) {
      expect(text).toContain('npx itself contacts the npm registry');
      expect(text).toContain('how many private skills you have');
      expect(text).toContain('short hashes');
      expect(text).toMatch(/up to 7 days/);
      expect(text).toContain('updated_minute');
    }
  });

  it('matches the settings row of docs/PRIVACY.md', async () => {
    const doc = await readFile(new URL('../../../docs/PRIVACY.md', import.meta.url), 'utf8');
    const row = doc.split(/\r?\n/).find((line) => line.startsWith('| Claude Code settings files'));
    const text = row?.split('|')[2]?.trim().replaceAll('`', '').replace(' (ADR-019)', '');
    expect(DATA_READ.find(([source]) => source === 'Claude Code settings files')?.[1]).toBe(text);
  });
});

describe('README', () => {
  it('quotes the promise exactly', async () => {
    const promise = async (file: string, from: string, to: string) => {
      const text = await readFile(new URL(file, import.meta.url), 'utf8');
      const section = text.slice(text.indexOf(from), text.indexOf(to));
      return section.split(/\r?\n/).filter((line) => line.startsWith('> '));
    };
    const spec = await promise('../../../docs/SPEC.md', '### 12.1', '### 12.2');
    expect(await promise('../README.md', '## Privacy', '## Commands')).toEqual(spec);
  });
});
