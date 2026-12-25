// /try/ against the CLI's engine: the same testkit homes read as a browser upload (no links followed) and
// through core's Node adapter must give the same report and receipt. Plus what the page lets core see at all.
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { analyze, buildReceipt, buildSharePayload, matchCatalog, toPublicReport } from '@keeprate/core';
import { type Catalog, canonicalPayloadJson, fingerprintSync, lockKey } from '@keeprate/protocol';
import { findCanaries, makeClaudeHome, type ScenarioName } from '@keeprate/testkit';
import { describe, expect, it } from 'vitest';
import { optionsFor } from '../../../packages/core/test/helpers/home';
import { scanUpload, sharePayloads } from '../src/scripts/try/analysis';
import { CONFIG_DIR, HOME } from '../src/scripts/try/fs-browser';
import {
  linkSkills,
  lockSkillNames,
  MAX_LOCK_BYTES,
  MAX_LOCK_NAMES,
  type PickedEntry,
  planUpload,
  type UploadPlan,
} from '../src/scripts/try/upload';

/** What a folder input gives in Chromium: every file below the folder, links left out. */
async function pick(root: string, folder = path.basename(root)): Promise<PickedEntry[]> {
  const out: PickedEntry[] = [];
  const walk = async (dir: string, relative: string): Promise<void> => {
    for (const name of await readdir(dir).catch(() => [])) {
      const full = path.join(dir, name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) await walk(full, `${relative}/${name}`);
      else {
        out.push({
          relativePath: `${relative}/${name}`,
          file: new File([await readFile(full)], name, { lastModified: info.mtimeMs }),
        });
      }
    }
  };
  await walk(root, folder);
  return out;
}

async function pickFile(file: string): Promise<File | undefined> {
  const info = await stat(file).catch(() => undefined);
  return info && new File([await readFile(file)], path.basename(file), { lastModified: info.mtimeMs });
}

const SAME: ScenarioName[] = [
  'demo',
  'skillUsage-only',
  'transcripts-only',
  'both-sources-merge',
  'plugin-namespaced-usage',
  'subagent-invocations',
  'slash-commands-incl-builtins',
  'synced-skills',
  'malformed-lines',
  'truncated-last-line',
  'crlf',
  'bom',
  'invalid-utf8',
  'huge-line',
  'hostile-names',
  'privacy-canaries',
  'when-to-use',
  'disabled-plugin',
  'too-new-skill',
  'frontmatter-variants',
];

const EMPTY_CATALOG: Catalog = { schema: 1, generatedAt: '', entries: [], plugins: {}, locks: {} };

describe('a browser upload gives the same result as the command line', () => {
  it.each(SAME)('%s', { timeout: 120_000 }, async (scenario) => {
    const home = await makeClaudeHome(scenario);
    try {
      const options = optionsFor(home);
      // The page asks for no project folder, so compare without one.
      const node = await analyze({
        ...options,
        env: { ...options.env, cwd: path.join(home.home, 'nowhere') },
      });
      const planned = planUpload({
        claude: await pick(home.cfgDir),
        claudeJson: await pickFile(home.claudeJsonPath),
        lock: await pickFile(path.join(home.home, '.agents', '.skill-lock.json')),
        agents: await pick(path.join(home.home, '.agents')),
      });
      if (!planned.ok) throw new Error(planned.problem);
      const scan = await scanUpload(planned.plan, home.now.getTime());
      const { summary } = scan;

      const expected = toPublicReport(node);
      // Which entries exist differs (no links, no junk folders), so warnings may too.
      expect({ ...summary.report, warnings: [] }).toEqual({ ...expected, warnings: [] });
      expect(summary.receipt).toEqual(buildReceipt(node));
      expect(summary.unreadable).toBe(0);
      const payloads = await sharePayloads(scan, EMPTY_CATALOG, 'web/1.0.0');
      expect(findCanaries(JSON.stringify([summary, payloads]))).toEqual([]);
    } finally {
      await home.cleanup();
    }
  });
});

const entry = (relativePath: string, content = 'x'): PickedEntry => ({
  relativePath,
  file: new File([content], relativePath.split('/').pop() as string),
});

describe('skills found only in ~/.agents', () => {
  const catalog: Catalog = {
    ...EMPTY_CATALOG,
    locks: {
      [lockKey('orchard-labs/agent-skills', 'frontend-polish')]:
        'gh:orchard-labs/agent-skills:skills/frontend-polish',
      [lockKey('meadow-labs/other-agent-skills', 'shell-smith')]:
        'gh:meadow-labs/other-agent-skills:skills/shell-smith',
    },
  };
  const shared = (analysis: Awaited<ReturnType<typeof analyze>>) =>
    canonicalPayloadJson(buildSharePayload(analysis, matchCatalog(analysis, catalog), 'web/1.0.0'));
  const report = (analysis: Awaited<ReturnType<typeof analyze>>) => ({
    ...toPublicReport(analysis),
    warnings: [],
  });

  it.each(['demo', 'skillssh-symlinked-with-lock'] as const)(
    '%s: they are marked, and left out of the share by default as if they were in no folder',
    { timeout: 120_000 },
    async (scenario) => {
      const home = await makeClaudeHome(scenario);
      try {
        const options = optionsFor(home);
        const cli = await analyze(options);
        // The same home without the links: what core sees of the .claude folder alone.
        const unlinked = await analyze({
          ...options,
          fs: {
            ...options.fs,
            list: async (dir) => (await options.fs.list(dir)).filter((entry) => entry.kind !== 'symlink'),
          },
        });
        expect(unlinked.totals.installed).toBeLessThan(cli.totals.installed);

        const planned = planUpload({
          claude: await pick(home.cfgDir),
          claudeJson: await pickFile(home.claudeJsonPath),
          lock: await pickFile(path.join(home.home, '.agents', '.skill-lock.json')),
          agents: await pick(path.join(home.home, '.agents')),
        });
        if (!planned.ok) throw new Error(planned.problem);
        const scan = await scanUpload(planned.plan, home.now.getTime());
        const marked = scan.summary.report.skills.filter((_, i) => scan.summary.unconfirmed[i]);
        expect(marked).toHaveLength(scan.summary.linkedAdded);
        const kept = scan.summary.report.skills.filter((_, i) => !scan.summary.unconfirmed[i]);
        expect(kept.map((skill) => skill.name).sort()).toEqual(
          report(unlinked)
            .skills.map((skill) => skill.name)
            .sort(),
        );

        expect(report(await scan.confirmed())).toEqual(report(unlinked));
        const payloads = await sharePayloads(scan, catalog, 'web/1.0.0');
        expect(payloads.confirmed.json).toBe(shared(unlinked));
        expect(payloads.confirmed.json).not.toContain('frontend-polish');
        expect(payloads.all?.json).toContain('frontend-polish');
        // skills.sh linked shell-smith for another tool only: the CLI knows, a browser cannot.
        if (scenario === 'demo') expect(payloads.all?.json).toBe(shared(cli));
        else expect(marked.map((skill) => skill.name)).toContain('shell-smith');
      } finally {
        await home.cleanup();
      }
    },
  );

  // L4 of the /try/ review: outside Windows a folder may be named "synced\x", which reads as a path.
  describe('whatever their folder is called', () => {
    const skillText = '---\nname: other-tool-skill\ndescription: belongs to another tool\n---\n';
    const catalog: Catalog = {
      ...EMPTY_CATALOG,
      entries: [
        {
          id: 'gh:a/b:skills/x',
          n: 'other-tool-skill',
          fp: fingerprintSync('other-tool-skill', 'belongs to another tool'),
          r: 'a/b',
          p: 'skills/x',
          st: 1,
        },
      ],
    };

    it('a name that reads as a path is not taken from the picked folder', () => {
      for (const folder of ['synced\\other-tool-skill', '..\\..\\other', '.', '..']) {
        const planned = planUpload({
          claude: [entry('.claude/settings.json', '{}')],
          agents: [entry(`.agents/skills/${folder}/SKILL.md`, skillText)],
        });
        if (!planned.ok) throw new Error(planned.problem);
        expect(planned.plan.agentSkills, folder).toEqual([]);
      }
    });

    it.each(['other-tool-skill', 'synced\\other-tool-skill', 'synced/other-tool-skill'])(
      '%s is known by where it came from, not by its path',
      async (folder) => {
        // Built by hand, past the check above: what core makes of the path must not matter.
        const plan: UploadPlan = {
          files: [],
          linkMarkers: [],
          agentSkills: [[folder, { path: 'unused', file: new File([skillText], 'SKILL.md'), mtimeMs: 0 }]],
        };
        const scan = await scanUpload(plan, Date.now());
        expect(scan.summary.unconfirmed).toEqual([true]);
        const payloads = await sharePayloads(scan, catalog, 'web/1.0.0');
        expect(payloads.confirmed.json).not.toContain('gh:a/b');
        expect(payloads.all?.json).toContain('gh:a/b');
      },
    );
  });

  it('are none where Safari shows which skills are links', async () => {
    const planned = planUpload({
      claude: [entry('.claude/settings.json', '{}'), entry('.claude/skills/a', '')],
      agents: [entry('.agents/skills/a/SKILL.md', '---\nname: a\n---\nText.')],
    });
    if (!planned.ok) throw new Error(planned.problem);
    const scan = await scanUpload(planned.plan, Date.now());
    expect(scan.summary).toMatchObject({ linkedAdded: 1, unconfirmed: [false] });
    await expect(scan.confirmed()).resolves.toBe(scan.analysis);
    await expect(sharePayloads(scan, EMPTY_CATALOG, 'web/1.0.0')).resolves.toMatchObject({ all: null });
  });
});

describe('planUpload', () => {
  it('passes on only the files core reads', () => {
    const planned = planUpload({
      claude: [
        entry('.claude/skills/a/SKILL.md'),
        entry('.claude/skills/synced/b/SKILL.md'),
        entry('.claude/skills/synced/bucket/c/SKILL.md'),
        entry('.claude/skills/a/references/secrets.md'),
        entry('.claude/skills/a/references/deep/SKILL.md'),
        entry('.claude/plugins/installed_plugins.json'),
        entry('.claude/plugins/cache/m/p/1/.claude-plugin/plugin.json'),
        entry('.claude/plugins/cache/m/p/1/skills/d/SKILL.md'),
        entry('.claude/plugins/cache/m/p/1/.orphaned_at'),
        entry('.claude/plugins/cache/m/p/1/node_modules/z/SKILL.md'),
        entry('.claude/plugins/cache/m/p/1/index.js'),
        entry('.claude/projects/p/s.jsonl'),
        entry('.claude/projects/p/s/subagents/agent.jsonl'),
        entry('.claude/projects/p/s/other/notes.jsonl'),
        entry('.claude/history.jsonl'),
        entry('.claude/.credentials.json'),
        entry('.claude/shell-snapshots/1.sh'),
        entry('.claude/settings.json'),
        entry('.claude/settings.local.json'),
      ],
    });
    if (!planned.ok) throw new Error(planned.problem);
    expect(planned.plan.files.map((f) => f.path.slice(CONFIG_DIR.length + 1))).toEqual([
      'skills/a/SKILL.md',
      'skills/synced/b/SKILL.md',
      'skills/synced/bucket/c/SKILL.md',
      'plugins/installed_plugins.json',
      'plugins/cache/m/p/1/.claude-plugin/plugin.json',
      'plugins/cache/m/p/1/skills/d/SKILL.md',
      'plugins/cache/m/p/1/.orphaned_at',
      'projects/p/s.jsonl',
      'projects/p/s/subagents/agent.jsonl',
      'settings.json',
    ]);
  });

  it('refuses a folder that is not a Claude Code folder', () => {
    expect(planUpload({ claude: [] })).toEqual({ ok: false, problem: 'empty' });
    expect(planUpload({ claude: [entry('Downloads/photo.jpg')] })).toEqual({
      ok: false,
      problem: 'not-claude',
    });
    expect(planUpload({ claude: [entry('me/.claude/skills/a/SKILL.md')] })).toEqual({
      ok: false,
      problem: 'parent-folder',
    });
  });

  it('takes the ~/.agents folder or its skills folder, and the chosen lock file first', () => {
    for (const agents of [
      [entry('.agents/skills/a/SKILL.md'), entry('.agents/.skill-lock.json', 'from-folder')],
      [entry('skills/a/SKILL.md')],
    ]) {
      const planned = planUpload({ claude: [entry('.claude/settings.json')], agents });
      if (!planned.ok) throw new Error(planned.problem);
      expect(planned.plan.agentSkills.map(([name]) => name)).toEqual(['a']);
    }
    const planned = planUpload({
      claude: [entry('.claude/settings.json')],
      lock: new File(['chosen'], '.skill-lock.json'),
      agents: [entry('.agents/.skill-lock.json', 'from-folder')],
    });
    if (!planned.ok) throw new Error(planned.problem);
    const locks = planned.plan.files.filter((f) => f.path === `${HOME}/.agents/.skill-lock.json`);
    expect(locks.map((f) => f.file.size)).toEqual(['chosen'.length]);
  });
});

describe('linked skills', () => {
  const plan = (claude: PickedEntry[], agents: string[]) => {
    const planned = planUpload({
      claude: [entry('.claude/settings.json'), ...claude],
      agents: agents.map((name) => entry(`.agents/skills/${name}/SKILL.md`)),
    });
    if (!planned.ok) throw new Error(planned.problem);
    return planned.plan;
  };
  const added = (files: { path: string }[]) =>
    files.filter((f) => f.path.startsWith(`${CONFIG_DIR}/skills/`)).map((f) => f.path.split('/')[4]);

  it('takes those of the lock file that the .claude folder lacks', () => {
    const linked = linkSkills(plan([entry('.claude/skills/real/SKILL.md')], ['a', 'other-tool']), [
      'a',
      'real',
      'gone',
    ]);
    expect(added(linked.files)).toEqual(['real', 'a']);
    expect(linked).toMatchObject({ added: ['a'], assumed: true, missing: 1 });
  });

  it('takes exactly the links Safari marks', () => {
    const linked = linkSkills(plan([entry('.claude/skills/a', '')], ['a', 'b']), ['a', 'b']);
    expect(added(linked.files)).toEqual(['a']);
    expect(linked).toMatchObject({ added: ['a'], assumed: false, missing: 0 });
  });

  it('is not misled by a stray empty file, and counts a marked link it cannot read', () => {
    const stray = linkSkills(plan([entry('.claude/skills/placeholder', '')], ['a']), ['a']);
    expect(stray).toMatchObject({ added: ['a'], assumed: true, missing: 1 });
    expect(linkSkills(plan([entry('.claude/skills/a', '')], []), null)).toMatchObject({
      added: [],
      missing: 1,
    });
  });

  it('takes every one without a lock file, and counts what is missing without the folder', () => {
    expect(linkSkills(plan([], ['a', 'b']), null)).toMatchObject({ added: ['a', 'b'], missing: 0 });
    expect(linkSkills(plan([], []), ['a', 'b'])).toMatchObject({ added: [], missing: 2 });
  });

  // L5 of the /try/ review: the lock file is chosen by the user, but may be written by anyone.
  it('takes time in proportion to the names, however many there are', () => {
    const names = Array.from({ length: 200_000 }, (_, i) => `skill-${i}`);
    const markers = names.slice(0, 50_000);
    const started = performance.now();
    const linked = linkSkills({ files: [], linkMarkers: [], agentSkills: [] }, names);
    const marked = linkSkills({ files: [], linkMarkers: markers, agentSkills: [] }, names);
    // Quadratic work took over half a minute here.
    expect(performance.now() - started).toBeLessThan(2000);
    expect(linked.missing).toBe(200_000);
    expect(marked.missing).toBe(50_000);
  });

  it('bounds what a lock file can ask for', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_LOCK_NAMES + 10 }, (_, i) => [`s${i}`, {}]));
    expect(lockSkillNames(JSON.stringify({ skills: many }))).toHaveLength(MAX_LOCK_NAMES);
    expect(lockSkillNames(JSON.stringify({ skills: { ['n'.repeat(256)]: {}, ok: {} } }))).toEqual(['ok']);

    const huge = new File([new Uint8Array(MAX_LOCK_BYTES + 1)], '.skill-lock.json');
    for (const picks of [
      { lock: huge },
      { agents: [{ relativePath: '.agents/.skill-lock.json', file: huge }] },
    ]) {
      const planned = planUpload({ claude: [entry('.claude/settings.json', '{}')], ...picks });
      if (!planned.ok) throw new Error(planned.problem);
      expect(planned.plan.files.map((f) => f.path)).toEqual([`${CONFIG_DIR}/settings.json`]);
    }
  });

  it('reads the names of either lock file shape', () => {
    expect(lockSkillNames('\uFEFF{"skills":{"a":{},"b":{}}}')).toEqual(['a', 'b']);
    expect(lockSkillNames('{"skills":[{"name":"a"},{},5]}')).toEqual(['a']);
    expect(lockSkillNames('{}')).toBeNull();
    expect(lockSkillNames('not json')).toBeNull();
  });
});
