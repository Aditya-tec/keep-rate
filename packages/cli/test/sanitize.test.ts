// SR-07: nothing from disk or network can put control, ANSI or bidi characters on the terminal.
import { composeScenario, makeClaudeHome, plugin, session, skill, toolUse } from '@keeprate/testkit';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { terminalJson } from '../src/terminal';
import { FORBIDDEN_CHARS, identityFile, type Result, runCli, webFor } from './helpers';

const HOSTILE = [
  '\u001b[31m',
  '\u001b]0;title\u0007',
  '\u009b2J',
  '\u202e',
  '\u2066',
  '\u200b',
  '\u2028',
  '\ufeff',
  '\r',
  '\n',
  '\t',
  '\u0000',
  '\u007f',
  '\u{e0001}',
  '<script>',
  'é',
  'क्षि',
  '漢字',
  '👩‍💻',
  'a',
  ' ',
];

const hostileText = fc.oneof(
  fc.string({ unit: 'binary', minLength: 1, maxLength: 80 }),
  fc.array(fc.constantFrom(...HOSTILE), { minLength: 1, maxLength: 20 }).map((parts) => parts.join('')),
);

const output = (result: Result) => `${result.stdout}${result.stderr}`;

describe('SR-07', () => {
  it('holds for any skill, plugin and description text', async () => {
    await fc.assert(
      fc.asyncProperty(hostileText, hostileText, async (name, description) => {
        const home = await makeClaudeHome(
          composeScenario(
            {
              skills: [skill('odd-one', { name, description, unassertedText: true }), skill('plain')],
              sessions: [session([toolUse('plain', 2)])],
            },
            {
              plugins: [
                plugin('paperwork', 'kettle-market', [skill('other', { name, unassertedText: true })]),
              ],
            },
          ),
        );
        try {
          const web = webFor(home);
          for (const argv of [[], ['--json'], ['doctor'], ['doctor', '--redacted'], ['share', '--dry-run']]) {
            const result = await runCli(home, argv, { web });
            expect(result.code).toBe(0);
            expect(output(result)).not.toMatch(FORBIDDEN_CHARS);
          }
          const report = JSON.parse((await runCli(home, ['--json'])).stdout);
          for (const item of report.skills) expect(JSON.stringify(item)).not.toMatch(FORBIDDEN_CHARS);
        } finally {
          await home.cleanup();
        }
      }),
      { numRuns: 12 },
    );
  });

  it('holds for any text the site or the API sends', async () => {
    const home = await makeClaudeHome('both-sources-merge');
    try {
      await fc.assert(
        fc.asyncProperty(hostileText, hostileText, async (message, secondMessage) => {
          const web = webFor(home, { config: { message } });
          const dry = await runCli(home, ['share', '--dry-run'], { web });
          expect(dry.code).toBe(0);
          expect(output(dry)).not.toMatch(FORBIDDEN_CHARS);

          web.apiOverride = () =>
            new Response(JSON.stringify({ ok: false, error: secondMessage, message: secondMessage }), {
              status: 400,
            });
          const tty = { stdinTTY: true, outTTY: true, answer: 'y', env: { TERM: 'dumb' } };
          const sent = await runCli(home, ['share'], { web, ...tty });
          expect(sent.code).toBe(6);
          expect(output(sent)).not.toMatch(FORBIDDEN_CHARS);

          web.apiOverride = () =>
            new Response(JSON.stringify({ ok: true, snapshot: { [secondMessage]: message } }));
          const whoami = await runCli(home, ['whoami', '--remote'], { web });
          expect(whoami.code).toBe(0);
          expect(output(whoami)).not.toMatch(FORBIDDEN_CHARS);
        }),
        { numRuns: 12 },
      );
      expect(identityFile(home)).toContain('identity.json');
    } finally {
      await home.cleanup();
    }
  });

  it('escapes JSON without changing its value', async () => {
    await fc.assert(
      fc.property(fc.dictionary(hostileText, hostileText), (value) => {
        const text = terminalJson(value);
        expect(text).not.toMatch(FORBIDDEN_CHARS);
        expect(JSON.parse(text)).toEqual(value);
      }),
    );
    expect(terminalJson(undefined)).toBe('null');
  });
});
