/** Writes a `ScenarioSpec` to a temporary HOME and records the facts `expected` is derived from. */
import { Buffer } from 'node:buffer';
import { mkdirSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CANARY, findCanaries } from './canaries';
import { computeExpected, type Facts, type SkillFact } from './expected';
import { hex, makeRng, type Rng, uuid } from './prng';
import { DAY_MS, DEFAULT_NOW_ISO, TRANSCRIPT_SKIP_DAYS, timeAt } from './rules';
import {
  decoyLines,
  encodeProjectDir,
  type Line,
  type LineContext,
  lineContext,
  preambleLines,
  promptLines,
  skillLines,
  slashLines,
  truncatedSkillLine,
} from './transcripts';
import type {
  ClaudeHome,
  EventSpec,
  MakeClaudeHomeOptions,
  PluginSpec,
  ScenarioSpec,
  SessionSpec,
  SkillOverride,
  SkillSpec,
} from './types';

const DEFAULT_AGE_DAYS = 45;

type FilePart = Buffer | { fill: number };

interface Build {
  spec: ScenarioSpec;
  now: number;
  rng: Rng;
  home: string;
  cfgDir: string;
  profiles: string[];
  cwd: string;
  projects: Record<string, string>;
  managedDir: string;
  symlinks: boolean;
  deniable: boolean;
  /** Paths to chmod 000 once everything is written. */
  toDeny: string[];
  planted: Set<string>;
  facts: Facts;
  io: WriteQueue;
}

/**
 * Runs file writes a few at a time without making the (order-sensitive) build wait for each one.
 * Much faster than sequential writes on Windows.
 */
class WriteQueue {
  private readonly waiting: Array<() => Promise<void>> = [];
  private readonly workers = new Set<Promise<void>>();
  private failure: { error: unknown } | null = null;

  push(job: () => Promise<void>): void {
    this.waiting.push(job);
    if (this.workers.size >= 24) return;
    const worker: Promise<void> = this.drain().finally(() => this.workers.delete(worker));
    this.workers.add(worker);
  }

  private async drain(): Promise<void> {
    for (let job = this.waiting.shift(); job; job = this.waiting.shift()) {
      try {
        await job();
      } catch (error) {
        this.failure ??= { error };
      }
    }
  }

  /** Resolves when everything queued so far is on disk. */
  async idle(): Promise<void> {
    while (this.workers.size > 0) await Promise.all(this.workers);
    if (this.failure) throw this.failure.error;
  }
}

function track(b: Build, content: string | Uint8Array): void {
  for (const c of findCanaries(content)) b.planted.add(c);
}

function encode(b: Build, content: string | Uint8Array): Buffer {
  let buf: Buffer;
  if (typeof content === 'string') {
    buf = Buffer.from(b.spec.crlf ? content.replace(/\r?\n/g, '\r\n') : content, 'utf8');
  } else {
    buf = Buffer.from(content);
  }
  return b.spec.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buf]) : buf;
}

function writeText(b: Build, file: string, content: string | Uint8Array, mtime?: number): void {
  track(b, file);
  track(b, content);
  const data = encode(b, content);
  const t = new Date(mtime ?? timeAt(b.now, DEFAULT_AGE_DAYS, 9));
  // Synchronous on purpose: concurrent recursive mkdir calls can fail with ENOENT on Windows.
  mkdirSync(path.dirname(file), { recursive: true });
  b.io.push(async () => {
    await writeFile(file, data);
    await utimes(file, t, t);
  });
}

const writeJson = (b: Build, file: string, value: unknown, mtime?: number) =>
  writeText(b, file, `${JSON.stringify(value, null, 2)}\n`, mtime);

/** Directory link: junction on Windows (needs no privileges), relative symlink elsewhere. */
async function linkDir(target: string, linkPath: string): Promise<void> {
  await mkdir(path.dirname(linkPath), { recursive: true });
  if (process.platform === 'win32') await symlink(target, linkPath, 'junction');
  else await symlink(path.relative(path.dirname(linkPath), target), linkPath, 'dir');
}

async function probeSymlinks(home: string): Promise<boolean> {
  const probe = path.join(home, '.probe');
  try {
    await mkdir(path.join(probe, 'target'), { recursive: true });
    await linkDir(path.join(probe, 'target'), path.join(probe, 'link'));
    return true;
  } catch {
    return false;
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
}

async function probeDeniable(home: string): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const dir = path.join(home, '.probe-denied');
  await mkdir(dir);
  await chmod(dir, 0o000);
  let denied = false;
  try {
    await readdir(dir);
  } catch {
    denied = true; // not running as root
  }
  await chmod(dir, 0o700);
  await rm(dir, { recursive: true, force: true });
  return denied;
}

// ---------------------------------------------------------------------------------------------------------
// Skills

/** Appends dots until (len + 24) % 4 == 1, so ceil((len+24)/4) is unaffected by up to 3 extra characters
 * (a trailing newline kept by a block scalar, or the separator before an empty `when_to_use`). */
export function padDescription(name: string, description: string, whenToUse: string | null): string {
  const extra = name.length + (whenToUse === null ? 0 : whenToUse.length + 1) + 24;
  let out = description;
  while ((out.length + extra) % 4 !== 1) out += '.';
  return out;
}

export function defaultDescription(folder: string): string {
  const words = folder.replaceAll('-', ' ');
  return `Helps with ${words} work in the orchard codebase. Use it when the user asks about ${words}`;
}

/** YAML double-quoted scalar; escapes every control character. */
function yamlString(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\ufeff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

const yamlName = (name: string) => (/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name) ? name : yamlString(name));

interface Rendered {
  content: string | Uint8Array;
  name: string;
  description: string;
  whenToUse: string | null;
  disableModelInvocation: boolean;
}

function renderSkill(s: SkillSpec): Rendered {
  const name = s.name ?? s.folder;
  const whenToUse = s.whenToUse ?? null;
  const dmi = s.disableModelInvocation ?? false;
  if (s.raw !== undefined) {
    return {
      content: s.raw,
      name,
      description: s.description ?? '',
      whenToUse,
      disableModelInvocation: dmi,
    };
  }
  const description = padDescription(name, s.description ?? defaultDescription(s.folder), whenToUse);
  const front: string[] = [];
  if (s.name !== null) front.push(`name: ${yamlName(name)}`);
  if (s.description !== null) front.push(`description: ${yamlString(description)}`);
  if (whenToUse !== null) front.push(`when_to_use: ${yamlString(whenToUse)}`);
  if (dmi) front.push('disable-model-invocation: true');
  const body =
    s.description === null ? `${description}\n\nMore details follow.\n` : `# ${s.folder}\n\nSteps go here.\n`;
  return {
    content: `---\n${front.join('\n')}\n---\n\n${body}${s.body === undefined ? '' : `\n${s.body}\n`}`,
    name,
    description,
    whenToUse,
    disableModelInvocation: dmi,
  };
}

interface Placement {
  dir: string;
  scope: SkillFact['scope'];
  invokePrefix: string;
  installedAt: number;
  installedAtSource: SkillFact['installedAtSource'];
  mtime: number;
  project: string | null;
  realKey?: string;
  discoveredDir?: string;
}

function writeSkill(b: Build, s: SkillSpec, at: Placement, record = true): void {
  const r = renderSkill(s);
  writeText(b, path.join(at.dir, 'SKILL.md'), r.content, at.mtime);
  if (s.nestedDecoy) {
    const nested = `nested-decoy-${s.folder}`;
    writeText(
      b,
      path.join(at.dir, 'references', 'SKILL.md'),
      `---\nname: ${nested}\ndescription: Nested file that is not a skill.\n---\n`,
      at.mtime,
    );
    b.facts.notInstalled.push(nested);
  }
  if (s.denied) b.toDeny.push(at.dir);
  if (!record) return;
  if (s.denied && b.deniable) b.facts.notInstalled.push(r.name);
  b.facts.skills.push({
    invokeName: `${at.invokePrefix}${r.name}`,
    name: r.name,
    folder: s.folder,
    scope: at.scope,
    path: path.join(at.discoveredDir ?? at.dir, 'SKILL.md'),
    description: r.description.trim(),
    whenToUse: r.whenToUse,
    disableModelInvocation: r.disableModelInvocation,
    installedAt: at.installedAt,
    installedAtSource: at.installedAtSource,
    project: at.project,
    realKey: at.realKey ?? at.dir,
    unassertedText: s.unassertedText ?? false,
    denied: s.denied ?? false,
  });
}

function profileDir(b: Build, index: number): string {
  const dir = b.profiles[index];
  if (dir !== undefined) return dir;
  throw new Error(`unknown profile ${index}`);
}

async function writeSkills(b: Build): Promise<void> {
  const lock: Record<string, unknown> = {};
  const lockEntry = (folder: string, source: string, installedAt: number, updatedAt: number) => {
    const leak = b.spec.settingsSecrets ? `x-access-token:${CANARY.githubToken}@` : '';
    lock[folder] = {
      source,
      sourceType: 'github',
      sourceUrl: `https://${leak}github.com/${source}.git`,
      skillPath: `skills/${folder}/SKILL.md`,
      installedAt: new Date(installedAt).toISOString(),
      updatedAt: new Date(updatedAt).toISOString(),
    };
  };
  let bucket: string | null = null;

  for (const s of b.spec.skills ?? []) {
    const scope = s.scope ?? 'personal';
    const age = s.installedDaysAgo ?? DEFAULT_AGE_DAYS;
    const installedAt = timeAt(b.now, age, 9);
    const mtime = timeAt(b.now, s.mtimeDaysAgo ?? age, 9);
    const cfg = profileDir(b, s.profile ?? 0);
    const base: Omit<Placement, 'dir'> = {
      scope,
      invokePrefix: '',
      installedAt: mtime,
      installedAtSource: 'mtime',
      mtime,
      project: null,
    };

    if (s.skillsSh) {
      const real = path.join(b.home, '.agents', 'skills', s.folder);
      const link = path.join(cfg, 'skills', s.folder);
      const at: Placement = { ...base, dir: real, installedAt, installedAtSource: 'lock', realKey: real };
      lockEntry(s.folder, s.skillsSh.source, installedAt, mtime);
      const extra =
        s.alsoLinkInProfile === undefined
          ? null
          : path.join(profileDir(b, s.alsoLinkInProfile), 'skills', s.folder);
      if (b.symlinks) {
        writeSkill(b, s, { ...at, discoveredDir: link });
        await linkDir(real, link);
        if (extra) await linkDir(real, extra);
      } else {
        // Fallback: a copy in the config dir (and only there, so it is still counted once).
        writeSkill(b, s, at, false);
        writeSkill(b, s, { ...at, dir: link, realKey: link });
      }
      continue;
    }

    if (scope === 'managed') {
      const dir = path.join(b.managedDir, '.claude', 'skills', s.folder);
      writeSkill(b, s, { ...base, dir });
    } else if (scope === 'project') {
      const project = s.project ?? 'cwd';
      const root = b.projects[project];
      if (!root) throw new Error(`project "${project}" is not listed in spec.projects`);
      writeSkill(b, s, { ...base, dir: path.join(root, '.claude', 'skills', s.folder), project });
    } else if (scope === 'synced') {
      const synced = path.join(cfg, 'skills', 'synced');
      let dir = path.join(synced, s.folder);
      if (s.bucketed) {
        if (bucket === null) {
          bucket = uuid(b.rng);
          writeText(b, path.join(synced, `.bucket-${uuid(b.rng)}_${uuid(b.rng)}`), '');
        }
        dir = path.join(synced, bucket, s.folder);
      }
      writeSkill(b, s, { ...base, dir });
    } else {
      writeSkill(b, s, { ...base, dir: path.join(cfg, 'skills', s.folder) });
    }
  }

  for (const folder of b.spec.unlinkedLockSkills ?? []) {
    const installedAt = timeAt(b.now, DEFAULT_AGE_DAYS, 9);
    writeSkill(
      b,
      { folder },
      {
        dir: path.join(b.home, '.agents', 'skills', folder),
        scope: 'personal',
        invokePrefix: '',
        installedAt,
        installedAtSource: 'lock',
        mtime: installedAt,
        project: null,
      },
      false,
    );
    lockEntry(folder, 'meadow-labs/other-agent-skills', installedAt, installedAt);
    b.facts.notInstalled.push(folder);
  }

  if (Object.keys(lock).length > 0) {
    const file = b.spec.xdgLock
      ? path.join(b.home, '.local', 'share', 'skills', '.skill-lock.json')
      : path.join(b.home, '.agents', '.skill-lock.json');
    writeJson(b, file, { version: 3, skills: lock, lastSelectedAgents: ['claude-code'] });
    b.facts.hasLock = true;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Plugins and marketplaces

async function writePlugins(b: Build): Promise<void> {
  const plugins = b.spec.plugins ?? [];
  const clones = b.spec.clones ?? [];
  if (plugins.length === 0 && clones.length === 0) return;
  const root = path.join(b.cfgDir, 'plugins');
  const installed: Record<string, unknown[]> = {};
  const markets = new Map<string, { repo: string; plugins: Set<string> }>();
  const market = (name: string, repo: string) => {
    let m = markets.get(name);
    if (!m) {
      m = { repo, plugins: new Set() };
      markets.set(name, m);
    }
    return m;
  };
  const cloneDir = (mkt: string, plugin: string) => path.join(root, 'marketplaces', mkt, 'plugins', plugin);
  const manifest = (p: { plugin: string }, version: string) => ({
    name: p.plugin,
    version,
    description: 'Synthetic plugin',
    author: { name: 'Orchard Tools', email: CANARY.pluginAuthorEmail },
  });

  const writeInstalled = async (p: PluginSpec) => {
    const version = p.version ?? '1.0.0';
    const installedAt = timeAt(b.now, p.installedDaysAgo ?? DEFAULT_AGE_DAYS, 9);
    const updated = timeAt(b.now, p.updatedDaysAgo ?? p.installedDaysAgo ?? DEFAULT_AGE_DAYS, 9);
    const installPath = path.join(root, 'cache', p.marketplace, p.plugin, version);
    const key = `${p.plugin}@${p.marketplace}`;
    installed[key] = [
      {
        scope: 'user',
        installPath,
        version,
        installedAt: new Date(installedAt).toISOString(),
        lastUpdated: new Date(updated).toISOString(),
        gitCommitSha: hex(b.rng, 40),
      },
    ];
    market(p.marketplace, p.repo).plugins.add(p.plugin);
    // Claude Code precedence: project local > project > user.
    const settings = b.spec.enabledPlugins;
    const disabled = { ...settings?.user, ...settings?.project, ...settings?.local }[key] === false;
    if (disabled && !p.missingCache) b.facts.disabledPlugins++;
    for (const s of p.skills) {
      // The marketplace clone always holds a second copy, which must not be counted twice.
      writeSkill(
        b,
        s,
        {
          dir: path.join(cloneDir(p.marketplace, p.plugin), 'skills', s.folder),
          scope: 'plugin',
          invokePrefix: `${p.plugin}:`,
          installedAt,
          installedAtSource: 'plugin',
          mtime: updated,
          project: null,
        },
        false,
      );
      if (p.missingCache || disabled) b.facts.notInstalled.push(`${p.plugin}:${s.name ?? s.folder}`);
      if (p.missingCache) continue;
      // A disabled plugin keeps its files; its skills just are not installed as far as counts go.
      writeSkill(
        b,
        s,
        {
          dir: path.join(installPath, 'skills', s.folder),
          scope: 'plugin',
          invokePrefix: `${p.plugin}:`,
          installedAt,
          installedAtSource: 'plugin',
          mtime: updated,
          project: null,
        },
        !disabled,
      );
    }
    if (!p.missingCache) {
      writeJson(b, path.join(installPath, '.claude-plugin', 'plugin.json'), manifest(p, version));
    }
    writeJson(
      b,
      path.join(cloneDir(p.marketplace, p.plugin), '.claude-plugin', 'plugin.json'),
      manifest(p, version),
    );
  };

  for (const p of plugins) await writeInstalled(p);

  for (const c of clones) {
    market(c.marketplace, c.repo).plugins.add(c.plugin);
    for (const folder of c.skills) {
      writeSkill(
        b,
        { folder },
        {
          dir: path.join(cloneDir(c.marketplace, c.plugin), 'skills', folder),
          scope: 'plugin',
          invokePrefix: `${c.plugin}:`,
          installedAt: timeAt(b.now, DEFAULT_AGE_DAYS, 9),
          installedAtSource: 'mtime',
          mtime: timeAt(b.now, DEFAULT_AGE_DAYS, 9),
          project: null,
        },
        false,
      );
      b.facts.notInstalled.push(`${c.plugin}:${folder}`);
    }
    writeJson(b, path.join(cloneDir(c.marketplace, c.plugin), '.claude-plugin', 'plugin.json'), {
      ...manifest(c, '1.0.0'),
    });
  }

  const known: Record<string, unknown> = {};
  for (const [name, m] of markets) {
    const installLocation = path.join(root, 'marketplaces', name);
    known[name] = {
      source: { source: 'github', repo: m.repo },
      installLocation,
      lastUpdated: new Date(timeAt(b.now, 2)).toISOString(),
    };
    writeJson(b, path.join(installLocation, '.claude-plugin', 'marketplace.json'), {
      name,
      owner: { name: 'Orchard Tools' },
      plugins: [...m.plugins].map((p) => ({ name: p, source: `./plugins/${p}` })),
    });
  }
  writeJson(b, path.join(root, 'known_marketplaces.json'), known);
  if (Object.keys(installed).length > 0) {
    writeJson(b, path.join(root, 'installed_plugins.json'), { version: 2, plugins: installed });
    b.facts.hasPluginsJson = true;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Links, settings, .claude.json

async function writeLinks(b: Build): Promise<void> {
  const skills = path.join(b.cfgDir, 'skills');
  for (const link of b.spec.links ?? []) {
    if (link.kind !== 'recursion') b.facts.notInstalled.push(link.name);
    if (!b.symlinks) continue;
    const at = path.join(skills, link.name);
    if (link.kind === 'broken') {
      await linkDir(path.join(b.home, '.agents', 'skills', link.name), at);
      b.facts.warnings.push('broken-symlink');
    } else if (link.kind === 'loop') {
      const other = `${at}-b`;
      await linkDir(other, at);
      await linkDir(at, other);
      b.facts.notInstalled.push(`${link.name}-b`);
      b.facts.warnings.push('symlink-loop');
    } else if (link.kind === 'recursion') {
      await linkDir(skills, path.join(at, 'self'));
    } else {
      const outside = path.join(b.home, 'private-notes');
      writeText(
        b,
        path.join(outside, 'secrets.env'),
        `AWS_ACCESS_KEY_ID=${CANARY.awsKey}\nGITHUB_TOKEN=${CANARY.githubToken}\n`,
      );
      writeText(b, path.join(outside, 'journal.md'), `${CANARY.skillBody}\n`);
      await linkDir(outside, at);
    }
  }
}

function writeSettings(b: Build): void {
  const o = b.spec.overrides ?? {};
  const plugins = b.spec.enabledPlugins ?? {};
  const decoys = b.spec.overrideDecoys ?? [];
  const files = [
    {
      map: o.user,
      enabled: plugins.user,
      file: path.join(b.cfgDir, 'settings.json'),
      secret: CANARY.settingsEnvSecret,
      decoys,
    },
    {
      map: o.project,
      enabled: plugins.project,
      file: path.join(b.cwd, '.claude', 'settings.json'),
      secret: CANARY.localSettingsEnvSecret,
      decoys: [],
    },
    {
      map: o.local,
      enabled: plugins.local,
      file: path.join(b.cwd, '.claude', 'settings.local.json'),
      secret: CANARY.localSettingsEnvSecret,
      decoys: [],
    },
  ];
  for (const f of files) {
    if (!f.map && !f.enabled && f.decoys.length === 0 && !b.spec.settingsSecrets) continue;
    const decoyMap = Object.fromEntries(f.decoys.map((n) => [n, 'off']));
    writeJson(b, f.file, {
      model: 'claude-synthetic-1',
      cleanupPeriodDays: 30,
      env: { SERVICE_API_KEY: f.secret, NOTE: `"skillOverrides": ${JSON.stringify(decoyMap)}` },
      permissions: { allow: ['Bash(npm test:*)'], skillOverrides: decoyMap },
      ...(f.map ? { skillOverrides: f.map } : {}),
      ...(f.enabled ? { enabledPlugins: f.enabled } : {}),
    });
  }
  // Claude Code precedence: project local > project > user.
  b.facts.overrides = { ...o.user, ...o.project, ...o.local } as Record<string, SkillOverride>;
}

function writeClaudeJson(b: Build, claudeJsonPath: string): void {
  if (b.spec.claudeJson === false) return;
  const usage: Record<string, { usageCount: number; lastUsedAt: number }> = {};
  for (const [name, u] of Object.entries(b.spec.skillUsage ?? {})) {
    usage[name] = { usageCount: u.count, lastUsedAt: timeAt(b.now, u.daysAgo, 11) };
  }
  const decoys = Object.fromEntries(
    (b.spec.usageDecoys ?? []).map((n) => [n, { usageCount: 999, lastUsedAt: timeAt(b.now, 1) }]),
  );
  const config = (withUsage: boolean) => ({
    numStartups: 42,
    machineID: CANARY.machineId,
    oauthAccount: {
      accountUuid: CANARY.oauthAccountUuid,
      emailAddress: CANARY.oauthEmail,
      organizationName: CANARY.oauthOrganization,
      accessToken: CANARY.oauthAccessToken,
      refreshToken: CANARY.oauthRefreshToken,
    },
    mcpServers: {
      ledger: {
        command: 'npx',
        args: ['-y', 'ledger-mcp'],
        env: { ANTHROPIC_API_KEY: CANARY.mcpApiKey, DB_PASSWORD: CANARY.mcpPassword },
      },
    },
    projects: {
      [CANARY.claudeJsonProject]: {
        history: [{ display: `use ${CANARY.awsKey} for ${CANARY.email}` }],
        skillUsage: decoys,
      },
      [b.cwd]: { allowedTools: [], hasTrustDialogAccepted: true },
    },
    cachedNotice: `braces } ] { [ and "skillUsage": ${JSON.stringify(decoys)}`,
    ...(withUsage ? { skillUsage: usage } : {}),
    tipsHistory: { 'synthetic-tip': 3 },
  });
  const hasUsage = b.spec.skillUsage !== undefined;
  writeJson(b, claudeJsonPath, config(hasUsage), timeAt(b.now, 0));
  if (b.spec.configDirOverride) {
    writeJson(b, path.join(b.home, '.claude.json'), config(false), timeAt(b.now, 0));
  }
  if (hasUsage)
    b.facts.usage = Object.fromEntries(
      Object.entries(usage).map(([k, v]) => [k, { count: v.usageCount, lastUsedAt: v.lastUsedAt }]),
    );
}

// ---------------------------------------------------------------------------------------------------------
// Transcripts

interface FileBuild {
  ctx: LineContext;
  parts: FilePart[];
  newest: number;
  timestamps: number[];
  uses: Array<{ name: string; ts: number }>;
}

const newFile = (ctx: LineContext): FileBuild => ({ ctx, parts: [], newest: 0, timestamps: [], uses: [] });

function eol(b: Build): string {
  return b.spec.crlf ? '\r\n' : '\n';
}

function pushLine(b: Build, f: FileBuild, line: string | Uint8Array): void {
  track(b, line);
  f.parts.push(Buffer.concat([Buffer.from(line), Buffer.from(eol(b))]));
}

function pushLines(b: Build, f: FileBuild, lines: Line[]): void {
  for (const line of lines) {
    pushLine(b, f, JSON.stringify(line));
    if (typeof line.timestamp === 'string') f.timestamps.push(Date.parse(line.timestamp));
  }
}

function addEvent(b: Build, f: FileBuild, event: EventSpec, ts: number): void {
  if (event.type === 'raw') {
    const data =
      typeof event.data === 'string'
        ? event.data.replace(/\{\{ts:(\d+)\}\}/g, (_, d) => new Date(timeAt(b.now, Number(d))).toISOString())
        : event.data;
    pushLine(b, f, data);
    return;
  }
  f.newest = Math.max(f.newest, ts);
  switch (event.type) {
    case 'prompt':
      pushLines(b, f, promptLines(f.ctx, ts));
      break;
    case 'skill':
      pushLines(b, f, skillLines(f.ctx, ts, event.skill));
      f.uses.push({ name: event.skill, ts });
      break;
    case 'slash': {
      const lines = slashLines(f.ctx, ts, event.command, event.blocks ?? false);
      if (event.invalidUtf8) {
        const [first, ...rest] = lines as [Line, ...Line[]];
        const json = JSON.stringify(first);
        const at = json.indexOf('notes for');
        pushLine(
          b,
          f,
          Buffer.concat([
            Buffer.from(json.slice(0, at)),
            Buffer.from([0xff, 0xfe, 0xc3]),
            Buffer.from(json.slice(at)),
          ]),
        );
        f.timestamps.push(ts);
        pushLines(b, f, rest);
      } else {
        pushLines(b, f, lines);
      }
      f.uses.push({ name: event.command, ts });
      break;
    }
    case 'decoy':
      pushLines(b, f, decoyLines(f.ctx, ts, event.skill, event.where));
      break;
    case 'huge': {
      // The line is streamed: prefix, `bytes` filler characters, suffix. It must be skipped by readers.
      const line = JSON.stringify(skillLines(f.ctx, ts, event.skill)[1]).replace(
        '"args":"',
        '"args":"@@HUGE@@',
      );
      const [prefix, suffix] = line.split('@@HUGE@@') as [string, string];
      track(b, line);
      f.parts.push(Buffer.from(prefix), { fill: event.bytes }, Buffer.from(suffix + eol(b)));
      b.facts.warnings.push('line-too-long');
      break;
    }
  }
}

async function writeParts(file: string, parts: FilePart[], bom: boolean): Promise<void> {
  const handle = await open(file, 'w');
  try {
    if (bom) await handle.write(Buffer.from([0xef, 0xbb, 0xbf]));
    const block = Buffer.alloc(1 << 20, 'x');
    for (const part of parts) {
      if (Buffer.isBuffer(part)) await handle.write(part);
      else {
        for (let left = part.fill; left > 0; left -= block.length) {
          await handle.write(block.subarray(0, Math.min(left, block.length)));
        }
      }
    }
  } finally {
    await handle.close();
  }
}

function finishFile(b: Build, file: string, f: FileBuild, session: SessionSpec, scanned: boolean): void {
  const mtime = session.fileDaysAgo === undefined ? f.newest || b.now : timeAt(b.now, session.fileDaysAgo);
  mkdirSync(path.dirname(file), { recursive: true });
  b.io.push(async () => {
    await writeParts(file, f.parts, b.spec.bom ?? false);
    await utimes(file, new Date(mtime), new Date(mtime));
  });
  track(b, file);
  if (session.denied) b.toDeny.push(file);
  if (!scanned || mtime < b.now - TRANSCRIPT_SKIP_DAYS * DAY_MS) return;
  if (session.denied && b.deniable) return;
  b.facts.transcripts.files++;
  for (const ts of f.timestamps) b.facts.transcripts.timestamps.push(ts);
  for (const use of f.uses) b.facts.transcripts.uses.push(use);
}

function writeSession(b: Build, session: SessionSpec, skillNames: string[]): void {
  const project = session.project ?? 'cwd';
  const cwd = session.cwdRaw ?? b.projects[project] ?? path.join(b.home, 'code', project);
  const decoy = session.profile === 'decoy';
  const cfg = decoy ? path.join(b.home, '.claude') : profileDir(b, (session.profile as number) ?? 0);
  const dir = path.join(cfg, 'projects', encodeProjectDir(cwd));
  const sessionId = uuid(b.rng);
  const main = newFile(lineContext(b.rng, cwd, sessionId));
  const agentId = hex(b.rng, 8);
  const sub = newFile(lineContext(b.rng, cwd, sessionId, agentId));

  const stamp = (daysAgo: number, index: number) =>
    timeAt(b.now, daysAgo) + (daysAgo <= 0 ? index : index * 30_000);
  const first = session.events.find((e) => 'daysAgo' in e);
  const startsAt = first && 'daysAgo' in first ? stamp(first.daysAgo, 0) : timeAt(b.now, 1);
  if (!session.noPreamble && session.events.some((e) => !('subagent' in e && e.subagent))) {
    pushLines(b, main, preambleLines(main.ctx, startsAt, skillNames));
  }
  for (const [index, event] of session.events.entries()) {
    const target = 'subagent' in event && event.subagent ? sub : main;
    addEvent(b, target, event, 'daysAgo' in event ? stamp(event.daysAgo, index) : 0);
  }
  if (session.truncatedTail) {
    const { skill, daysAgo } = session.truncatedTail;
    const tail = truncatedSkillLine(main.ctx, stamp(daysAgo, session.events.length), skill);
    track(b, tail);
    main.parts.push(Buffer.from(tail));
    main.newest = Math.max(main.newest, stamp(daysAgo, session.events.length));
    b.facts.warnings.push('truncated-line');
    b.facts.optionalWarnings.push('malformed-line');
  }
  if (session.events.some((e) => e.type === 'raw')) b.facts.optionalWarnings.push('malformed-line');

  if (main.parts.length > 0) finishFile(b, path.join(dir, `${sessionId}.jsonl`), main, session, !decoy);
  if (sub.parts.length > 0) {
    const file = path.join(dir, sessionId, 'subagents', `agent-${agentId}.jsonl`);
    finishFile(b, file, sub, session, !decoy);
  }
}

// ---------------------------------------------------------------------------------------------------------

async function removeHome(home: string, denied: string[]): Promise<void> {
  for (const p of denied) await chmod(p, 0o700).catch(() => {});
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export async function materialize(
  spec: ScenarioSpec,
  options: MakeClaudeHomeOptions = {},
): Promise<ClaudeHome> {
  const now = options.now ?? new Date(DEFAULT_NOW_ISO);
  const parent = options.root ?? tmpdir();
  await mkdir(parent, { recursive: true });
  const home = await realpath(await mkdtemp(path.join(parent, 'kr-')));
  const toDeny: string[] = [];
  try {
    const cfgDir = path.join(home, spec.configDirOverride ? 'claude-alt' : '.claude');
    const profileCount = Math.max(
      0,
      ...(spec.skills ?? []).map((s) => Math.max(s.profile ?? 0, s.alsoLinkInProfile ?? 0)),
      ...(spec.sessions ?? []).map((s) => (typeof s.profile === 'number' ? s.profile : 0)),
    );
    const profiles = [cfgDir];
    for (let i = 1; i <= profileCount; i++) profiles.push(path.join(home, `.claude-work${i > 1 ? i : ''}`));
    const cwd = path.join(home, 'code', spec.cwdName ?? 'orchard-app');
    const projects: Record<string, string> = { cwd };
    for (const name of spec.projects ?? []) projects[name] = path.join(home, 'code', name);
    for (const dir of Object.values(projects)) await mkdir(dir, { recursive: true });

    const symlinks = options.symlinks === false ? false : await probeSymlinks(home);
    const deniable = await probeDeniable(home);
    const b: Build = {
      spec,
      now: now.getTime(),
      rng: makeRng(spec.name ?? 'custom'),
      home,
      cfgDir,
      profiles,
      cwd,
      projects,
      managedDir: path.join(home, 'managed-settings'),
      symlinks,
      deniable,
      toDeny,
      planted: new Set(),
      io: new WriteQueue(),
      facts: {
        now: now.getTime(),
        noData: spec.bare ?? false,
        skills: [],
        usage: null,
        overrides: {},
        transcripts: { files: 0, timestamps: [], uses: [] },
        hasPluginsJson: false,
        hasLock: false,
        disabledPlugins: 0,
        symlinksSupported: symlinks,
        permissionDeniedSupported: deniable,
        warnings: [...(spec.expect?.warnings ?? [])],
        optionalWarnings: [...(spec.expect?.optionalWarnings ?? [])],
        unassertedTokens: spec.expect?.unassertedTokens ?? false,
        notInstalled: [],
        forbiddenOutput: spec.expect?.forbiddenOutput ?? [],
        htmlMustEscape: spec.expect?.htmlMustEscape ?? [],
      },
    };
    const claudeJsonPath = spec.configDirOverride
      ? path.join(cfgDir, '.claude.json')
      : path.join(home, '.claude.json');

    if (!spec.bare) {
      for (const dir of profiles) {
        await mkdir(path.join(dir, 'projects'), { recursive: true });
        writeText(b, path.join(dir, '.last-cleanup'), `${new Date(timeAt(b.now, 1)).toISOString()}\n`);
      }
      if (spec.configDirOverride) {
        writeSkill(
          b,
          { folder: 'decoy-default-dir-skill' },
          {
            dir: path.join(home, '.claude', 'skills', 'decoy-default-dir-skill'),
            scope: 'personal',
            invokePrefix: '',
            installedAt: timeAt(b.now, DEFAULT_AGE_DAYS, 9),
            installedAtSource: 'mtime',
            mtime: timeAt(b.now, DEFAULT_AGE_DAYS, 9),
            project: null,
          },
          false,
        );
        b.facts.notInstalled.push('decoy-default-dir-skill');
      }
      await writeSkills(b);
      await writePlugins(b);
      await writeLinks(b);
      writeSettings(b);
      writeClaudeJson(b, claudeJsonPath);
      for (const [file, content] of Object.entries(spec.extraFiles ?? {})) {
        writeText(b, path.join(cfgDir, file), content);
      }
      const names = b.facts.skills.map((s) => s.invokeName);
      for (const session of spec.sessions ?? []) writeSession(b, session, names);
    }

    await b.io.idle();
    if (deniable) {
      if (b.toDeny.length > 0) b.facts.warnings.push('permission-denied');
      for (const p of b.toDeny) await chmod(p, 0o000);
    }

    const env: Record<string, string> = {
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_CACHE_HOME: path.join(home, '.cache'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      // Always set, so tests never pick up the managed settings of the machine they run on.
      KEEPRATE_TEST_MANAGED_DIR: b.managedDir,
    };
    if (spec.configDirOverride) env.CLAUDE_CONFIG_DIR = cfgDir;

    return {
      scenario: spec.name ?? 'custom',
      home,
      cfgDir,
      configDirs: profiles,
      claudeJsonPath,
      cwd,
      projects,
      managedDir: b.managedDir,
      now,
      env,
      expected: computeExpected(b.facts),
      canaries: [...b.planted].sort(),
      slow: spec.slow ?? false,
      cleanup: () => removeHome(home, toDeny),
    };
  } catch (error) {
    await removeHome(home, toDeny);
    throw error;
  }
}
