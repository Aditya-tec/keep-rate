import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LOG_HEADER, moderate, main as moderateMain, parseModeration } from '../src/admin/moderate';
import { DEPLOY_COMMAND, main as pause, setPaused, WRANGLER_FILE } from '../src/admin/pause';
import { fakeFetch, json, tempDir, writeAll } from './fixtures/a/helpers';

const env = { CF_ACCOUNT_ID: 'a', CF_D1_DATABASE_ID: 'd', CF_TOKEN_D1_JOBS: 't' };
const NOW = new Date('2026-12-24T12:00:00.000Z');

function d1(status = 200) {
  const server = fakeFetch(() =>
    json({ success: status === 200, result: [{ success: true, results: [] }] }, status),
  );
  return { calls: server.calls, options: { env, retry: { fetchImpl: server.fetchImpl } } };
}

describe('admin:moderate (SR-27)', () => {
  it('records the action in D1 and in the public log', async () => {
    const logFile = join(tempDir(), 'data', 'moderation-log.md');
    const server = d1();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const options = { d1: server.options, logFile, now: NOW };
    await moderateMain(
      ['skill', 'gh:a/b:skills/x', 'exclude', '--reason', 'spam | <b>\nsecond line'],
      options,
    );
    await moderateMain(['net', '2026-Q4:65535', 'flag', '--reason=burst'], options);
    log.mockRestore();
    expect(server.calls[0]?.body).toEqual({
      sql: 'INSERT INTO moderation (created_at, target_type, target, action, reason) VALUES (?, ?, ?, ?, ?)',
      params: [NOW.toISOString(), 'skill', 'gh:a/b:skills/x', 'exclude', 'spam | <b> second line'],
    });
    expect(readFileSync(logFile, 'utf8')).toBe(
      `${LOG_HEADER}| ${NOW.toISOString()} | skill | gh:a/b:skills/x | exclude | spam \\| &lt;b> second line |\n` +
        `| ${NOW.toISOString()} | net | 2026-Q4:65535 | flag | burst |\n`,
    );
  });

  it('logs nothing when D1 refuses', async () => {
    const logFile = join(tempDir(), 'log.md');
    const entry = parseModeration(['sig', '0123456789abcdef', 'clear', '--reason', 'ok']);
    await expect(moderate(entry, { d1: d1(403).options, logFile })).rejects.toThrow(/HTTP 403/);
    expect(() => readFileSync(logFile)).toThrow();
  });

  it('validates every argument', () => {
    const bad = [
      [],
      ['skill', 'gh:a/b:x', 'flag'],
      ['skill', 'gh:a/b:../x', 'flag', '--reason', 'r'],
      ['sig', 'xyz', 'flag', '--reason', 'r'],
      ['net', '65536', 'flag', '--reason', 'r'],
      ['net', '-1', 'flag', '--reason', 'r'],
      // A bucket means nothing without its quarter.
      ['net', '1', 'exclude', '--reason', 'r'],
      ['net', '2026-Q5:1', 'exclude', '--reason', 'r'],
      ['net', '2026-Q4:65536', 'exclude', '--reason', 'r'],
      ['net', '2026-Q4:01', 'exclude', '--reason', 'r'],
      ['user', 'x', 'flag', '--reason', 'r'],
      ['net', '2026-Q4:1', 'delete', '--reason', 'r'],
      ['net', '2026-Q4:1', 'flag', 'extra', '--reason', 'r'],
      ['net', '2026-Q4:1', 'flag', '--force'],
      ['net', '2026-Q4:1', 'flag', '--reason', ' \u200b '],
      ['net', '2026-Q4:1', 'flag', '--reason', 'x'.repeat(501)],
    ];
    for (const argv of bad) expect(() => parseModeration(argv), argv.join(' ')).toThrow();
    // An entry from before quarters can still be cleared.
    expect(parseModeration(['net', '1', 'clear', '--reason', 'r']).target).toBe('1');
  });
});

const TOML = [
  '[env.staging.vars]',
  'KR_SUBMISSIONS_PAUSED = "false"',
  '',
  '[env.production]',
  'name = "api"',
  '',
  '[env.production.vars]',
  '# KR_SUBMISSIONS_PAUSED = "true" stops writes',
  'KR_SUBMISSIONS_PAUSED = "false" # kill switch',
  '',
  '[[env.production.d1_databases]]',
  'binding = "DB"',
].join('\n');

describe('admin:pause (SR-28)', () => {
  it('changes only the production value', () => {
    const paused = setPaused(TOML, true);
    expect(paused).toBe(
      TOML.replace('KR_SUBMISSIONS_PAUSED = "false" # kill', 'KR_SUBMISSIONS_PAUSED = "true" # kill'),
    );
    expect(setPaused(paused, false)).toBe(TOML);
  });

  it('handles inline tables, bare values and a missing key', () => {
    const inline = '[env.production]\nvars = { A = "1", KR_SUBMISSIONS_PAUSED = false, B = "2" }\n';
    expect(setPaused(inline, true)).toContain('KR_SUBMISSIONS_PAUSED = "true", B = "2"');
    expect(setPaused('[env.production.vars]\r\nA = "1"\r\n', true)).toBe(
      '[env.production.vars]\r\nKR_SUBMISSIONS_PAUSED = "true"\r\nA = "1"\r\n',
    );
    expect(() => setPaused('[vars]\nKR_SUBMISSIONS_PAUSED = "false"\n', true)).toThrow(/env.production.vars/);
  });

  it('works on the committed wrangler.toml', () => {
    const toml = readFileSync(WRANGLER_FILE, 'utf8');
    const changed = setPaused(toml, true).split('\n');
    const differences = toml.split('\n').filter((line, i) => line !== changed[i]);
    expect(changed).toHaveLength(toml.split('\n').length);
    expect(differences).toHaveLength(1);
  });

  it('deploys only with --deploy', () => {
    const file = join(writeAll(tempDir(), { 'wrangler.toml': TOML }), 'wrangler.toml');
    const printed: string[] = [];
    const commands: string[] = [];
    const deps = {
      wranglerFile: file,
      print: (m: string) => printed.push(m),
      deploy: (c: string) => {
        commands.push(c);
        return 0;
      },
    };
    expect(pause(['on'], deps)).toBe(0);
    expect(commands).toEqual([]);
    expect(printed.join()).toContain(DEPLOY_COMMAND);
    expect(pause(['off', '--deploy'], deps)).toBe(0);
    expect(commands).toEqual([DEPLOY_COMMAND]);
    expect(readFileSync(file, 'utf8')).toBe(TOML);
    expect(() => pause(['on', '--deploy'], { ...deps, deploy: () => 1 })).toThrow(/deploy failed/);
    expect(() => pause(['maybe'], deps)).toThrow(/usage/);
    expect(() => pause(['on', '--now'], deps)).toThrow(/usage/);
  });
});
