// SR-01: report, doctor, privacy, whoami and forget --local-only make no network call of any kind.
import dns from 'node:dns';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { type ClaudeHome, makeClaudeHome } from '@keeprate/testkit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { identityFile, runCli } from './helpers';

let home: ClaudeHome;
beforeAll(async () => {
  home = await makeClaudeHome('demo');
});
afterAll(() => home.cleanup());

const attempts: string[] = [];
function forbid(name: string) {
  return () => {
    attempts.push(name);
    throw new Error(`network call: ${name}`);
  };
}

beforeEach(() => {
  attempts.length = 0;
  vi.stubGlobal('fetch', forbid('fetch'));
  vi.spyOn(http, 'request').mockImplementation(forbid('http.request') as never);
  vi.spyOn(http, 'get').mockImplementation(forbid('http.get') as never);
  vi.spyOn(https, 'request').mockImplementation(forbid('https.request') as never);
  vi.spyOn(https, 'get').mockImplementation(forbid('https.get') as never);
  vi.spyOn(net, 'connect').mockImplementation(forbid('net.connect') as never);
  vi.spyOn(net, 'createConnection').mockImplementation(forbid('net.createConnection') as never);
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(forbid('socket.connect') as never);
  vi.spyOn(tls, 'connect').mockImplementation(forbid('tls.connect') as never);
  vi.spyOn(dns, 'lookup').mockImplementation(forbid('dns.lookup') as never);
  vi.spyOn(dns.promises, 'lookup').mockImplementation(forbid('dns.promises.lookup') as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The CLI's own default: whatever the global fetch is at call time.
const io = { fetch: ((input: string, init?: RequestInit) => fetch(input, init)) as typeof fetch };

async function seedIdentity(): Promise<void> {
  const file = identityFile(home);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    JSON.stringify({ v: 1, secret: `kr1_${'B'.repeat(43)}`, createdAt: home.now.toISOString() }),
  );
}

describe('SR-01: no network', () => {
  it.each([
    [[]],
    [['report']],
    [['--json']],
    [['--window', '7']],
    [['--all-projects']],
    [['--html', 'net.html']],
    [['--open']],
    [['doctor']],
    [['doctor', '--redacted']],
    [['privacy']],
    [['--help']],
    [['--version']],
    [['whoami']],
    [['forget']],
  ])('%j', async (argv) => {
    const { code } = await runCli(home, argv as string[], { io });
    expect(code).toBe(0);
    expect(attempts).toEqual([]);
  });

  it('whoami and forget --local-only with an identity', async () => {
    await seedIdentity();
    expect((await runCli(home, ['whoami'], { io })).code).toBe(0);
    expect((await runCli(home, [], { io })).code).toBe(0);
    expect((await runCli(home, ['forget', '--local-only'], { io })).code).toBe(0);
    expect(attempts).toEqual([]);
  });

  it('the stubs do catch a command that uses the network', async () => {
    await seedIdentity();
    const { code } = await runCli(home, ['whoami', '--remote'], { io });
    expect(code).toBe(7);
    expect(attempts).toContain('fetch');
  });
});
