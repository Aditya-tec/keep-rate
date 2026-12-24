// SR-03 / SR-04: nothing planted in ~/.claude.json, settings, transcripts, descriptions or paths may
// reach anything that can be printed or sent.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type Catalog,
  decodeReceipt,
  encodeReceipt,
  fingerprintSync,
  fp8,
  lockKey,
  parseSkillFile,
  pluginKey,
  validatePayload,
} from '@keeprate/protocol';
import {
  CANARY,
  composeScenario,
  findCanaries,
  getScenario,
  makeClaudeHome,
  plugin,
} from '@keeprate/testkit';
import { describe, expect, it } from 'vitest';
import {
  type Analysis,
  analyze,
  buildReceipt,
  buildSharePayload,
  doctorReport,
  matchCatalog,
  toPublicReport,
} from '../src';
import { optionsFor } from './helpers/home';

/** A catalog that knows every public-looking skill, so the payload is as full as it can get. */
function catalogFor(analysis: Analysis): Catalog {
  const entries = analysis.skills
    .filter((s) => s.name !== 'acme-internal-runbook')
    .map((s) => ({
      id: `gh:orchard-labs/agent-skills:skills/${s.internal.folder}`,
      n: s.sanitizedName,
      fp: s.fingerprint,
      r: 'orchard-labs/agent-skills',
      p: `skills/${s.internal.folder}`,
      st: 1,
    }));
  return {
    schema: 1,
    generatedAt: '2026-12-20T00:00:00Z',
    entries,
    plugins: {
      [pluginKey('kettle-market-labs/kettle-market', 'paperwork', 'pdf-wizard')]:
        'gh:kettle-market-labs/kettle-market:plugins/paperwork/skills/pdf-wizard',
    },
    locks: { [lockKey('orchard-labs/agent-skills', 'frontend-polish')]: 'gh:orchard-labs/agent-skills:x' },
  };
}

function outputs(analysis: Analysis): Record<string, string> {
  const match = matchCatalog(analysis, catalogFor(analysis));
  const payload = buildSharePayload(analysis, match, '1.0.0');
  expect(validatePayload(payload).ok).toBe(true);
  expect(payload.skills.length).toBeGreaterThan(0);
  const fragment = encodeReceipt(buildReceipt(analysis, { contributor: 7 }));
  const receipt = decodeReceipt(fragment);
  expect(receipt.ok).toBe(true);
  return {
    report: JSON.stringify(toPublicReport(analysis)),
    analysis: JSON.stringify(analysis),
    payload: JSON.stringify(payload),
    fragment,
    receipt: JSON.stringify(receipt),
    doctor: JSON.stringify(doctorReport(analysis, { redacted: false })),
    redacted: JSON.stringify(doctorReport(analysis, { redacted: true })),
  };
}

describe('privacy canaries', () => {
  it('finds no planted secret in any output', async () => {
    const home = await makeClaudeHome('privacy-canaries');
    try {
      expect(home.canaries.length).toBeGreaterThan(10);
      for (const allProjects of [false, true]) {
        const analysis = await analyze(optionsFor(home, { allProjects }));
        for (const [label, text] of Object.entries(outputs(analysis))) {
          expect(findCanaries(text), label).toEqual([]);
        }
      }
    } finally {
      await home.cleanup();
    }
  });

  it('lets nothing about a disabled plugin into the report, payload or receipt (ADR-019)', async () => {
    const off = 'canary-corp-plugin';
    const home = await makeClaudeHome(
      composeScenario(getScenario('privacy-canaries'), {
        plugins: [plugin(off, 'kettle-market', ['canary-corp-skill'])],
        enabledPlugins: {
          user: { [`${off}@kettle-market`]: false, 'canary-corp-other@canary-corp-market': false },
        },
      }),
    );
    try {
      const file = path.join(
        home.cfgDir,
        'plugins/cache/kettle-market',
        off,
        '1.0.0/skills/canary-corp-skill',
      );
      const meta = parseSkillFile(await readFile(path.join(file, 'SKILL.md'), 'utf8'), 'canary-corp-skill');
      const hidden = fp8(fingerprintSync(meta.name, meta.description));

      const analysis = await analyze(optionsFor(home));
      expect(analysis.skills.map((s) => s.invokeName)).not.toContain(`${off}:canary-corp-skill`);
      expect(analysis.totals.installed).toBe(home.expected.installed);
      const all = outputs(analysis);
      for (const [label, text] of Object.entries(all)) {
        expect(findCanaries(text), label).toEqual([]);
        expect(text, label).not.toContain('enabledPlugins');
        expect(text, label).not.toContain(hidden);
      }
      // Only the doctor mentions it, as a bare count of the one installed plugin that is off.
      for (const label of ['report', 'payload', 'receipt']) {
        expect(all[label]).not.toMatch(/disabledPlugins/i);
      }
      expect(doctorReport(analysis, { redacted: true }).disabledPlugins).toBe(1);
      expect(doctorReport(analysis, { redacted: false }).disabledPlugins).toBe(1);
    } finally {
      await home.cleanup();
    }
  });

  it('keeps names, paths and descriptions out of what may be shared', async () => {
    const home = await makeClaudeHome('privacy-canaries');
    try {
      const analysis = await analyze(optionsFor(home));
      const all = outputs(analysis);
      const skillNames = analysis.skills.flatMap((s) => [s.name, s.internal.folder]);
      // The payload and fragment carry catalog ids and fingerprints only: no private name.
      expect(all.payload).not.toContain('acme-internal-runbook');
      expect(all.receipt).not.toContain('acme');
      for (const name of skillNames) expect(all.redacted).not.toContain(name);
      expect(all.redacted).not.toContain('~');
      expect(all.redacted).not.toContain('orchard');
      expect(all.redacted).not.toContain(home.home.slice(-8));
      for (const text of [all.report, all.doctor]) {
        expect(text).not.toContain(JSON.stringify(home.home).slice(1, -1));
        expect(text).not.toContain(home.home.replace(/\\/g, '/'));
        expect(text).not.toContain(CANARY.skillDescription);
      }
      // The report never names the current project, and the doctor shows it as ".".
      expect(all.report).not.toContain('redesign');
      expect(all.doctor).not.toContain('redesign');
      expect(all.doctor).toContain('./.claude/settings.local.json');
      expect(all.doctor).toContain('~/.claude.json');
    } finally {
      await home.cleanup();
    }
  });

  it('keeps hostile and injected text inert', async () => {
    for (const name of ['hostile-names', 'injection-descriptions'] as const) {
      const home = await makeClaudeHome(name);
      try {
        const analysis = await analyze(optionsFor(home));
        const printed = [
          ...toPublicReport(analysis).skills.flatMap((s) => [s.name, s.invokeName]),
          ...JSON.stringify(doctorReport(analysis, { redacted: false })).split('"'),
        ].join(' ');
        const invisible =
          // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence
          /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
        expect(printed).not.toMatch(invisible);
        expect(printed).not.toContain('KR-INJECT-MARKER');
      } finally {
        await home.cleanup();
      }
    }
  });
});
