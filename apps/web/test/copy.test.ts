// The strings the spec requires verbatim (12.1, Appendix A), compared with the spec itself. The only allowed
// difference is that commands are written as users type them (`npx keeprate-cli`, docs/CONTRACTS.md).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultShareText, FOOTER_DISCLAIMER, LEADERBOARD_NOTE, PRIVACY_PROMISE, TAGLINE } from '../src/copy';

const spec = readFileSync(new URL('../../../docs/SPEC.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');

/** The text of an Appendix A bullet: "- **Name:** `text`". */
function bullet(name: string): string {
  const line = spec.split('\n').find((candidate) => candidate.startsWith(`- **${name}:** \``));
  return line?.slice(line.indexOf('`') + 1, line.lastIndexOf('`')) ?? `missing: ${name}`;
}

describe('copy', () => {
  it('shows the privacy promise verbatim', () => {
    const section = spec.slice(spec.indexOf('### 12.1'), spec.indexOf('### 12.2'));
    const quoted = section
      .split('\n')
      .filter((line) => line.startsWith('> '))
      .map((line) =>
        line.slice(2).replaceAll('**', '').replaceAll('`keeprate ', 'npx keeprate-cli ').replaceAll('`', ''),
      );
    const shown = PRIVACY_PROMISE.map((paragraph) =>
      paragraph
        .map((part) => (typeof part === 'string' ? part : 'code' in part ? part.code : part.strong))
        .join(''),
    );
    expect(quoted).toHaveLength(3);
    expect(shown).toEqual(quoted);
  });

  it('uses the Appendix A strings', () => {
    expect(LEADERBOARD_NOTE).toBe(bullet('Leaderboard note'));
    expect(FOOTER_DISCLAIMER).toBe(bullet('Footer disclaimer'));
    expect(spec).toContain(`Tagline: **"${TAGLINE}"**`);
  });

  it('builds the default post from the Appendix A text', () => {
    const block = spec.slice(spec.indexOf('- **Default X post**'));
    const template = block
      .slice(block.indexOf('```') + 3, block.indexOf('```', block.indexOf('```') + 3))
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
    const expected = template
      .replace('{i}', '34')
      .replace('{u}', '6')
      .replace('{t}', '2,100')
      .replace('{archetype}', 'The Skill Hoarder');
    expect(defaultShareText({ i: 34, u: 6, t: 2100, archetype: 'The Skill Hoarder' })).toBe(expected);
  });
});
