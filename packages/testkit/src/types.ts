/** Public types: the declarative `ScenarioSpec` and the derived `ExpectedResult`. See README.md. */

export type SkillScope = 'managed' | 'personal' | 'synced' | 'project' | 'plugin';
export type SkillOverride = 'on' | 'name-only' | 'user-invocable-only' | 'off';
export type Archetype = 'fresh' | 'ghost' | 'minimalist' | 'power' | 'curator' | 'hoarder' | 'collector';
export type DoctorWarning =
  | 'duplicate-invoke-name'
  | 'broken-symlink'
  | 'symlink-loop'
  | 'line-too-long'
  | 'permission-denied'
  | 'truncated-line'
  | 'malformed-line';

export interface SkillSpec {
  /** Skill folder name. */
  folder: string;
  /** Ignored for plugin skills. Default `personal`. */
  scope?: 'personal' | 'synced' | 'project' | 'managed';
  /** Frontmatter `name`. Default: the folder name. `null` omits the key. */
  name?: string | null;
  /** Frontmatter `description`. Default: generated. `null` omits the key (first body line is used). */
  description?: string | null;
  whenToUse?: string;
  disableModelInvocation?: boolean;
  /** Install age in UTC days (default 45). Sets the SKILL.md mtime and, for lock/plugin, `installedAt`. */
  installedDaysAgo?: number;
  /** SKILL.md mtime when it differs from the recorded install time (lock skills: "updated later"). */
  mtimeDaysAgo?: number;
  /** Synced only: place at `synced/<bucket>/<folder>` instead of `synced/<folder>`. */
  bucketed?: boolean;
  /** Project scope only: `cwd` (default) or a name listed in `ScenarioSpec.projects`. */
  project?: string;
  /** Config dir index: 0 = primary (default), 1 = `~/.claude-work`. */
  profile?: number;
  /** Install through skills.sh: real folder in `~/.agents/skills`, linked into the config dir, lock entry. */
  skillsSh?: { source: string };
  /** Also link the skills.sh folder into this profile (same realpath, must be counted once). */
  alsoLinkInProfile?: number;
  /**
   * Exact SKILL.md content. Then `name` / `description` / `whenToUse` / `disableModelInvocation` state what a
   * correct parser must extract from it.
   */
  raw?: string | Uint8Array;
  /** Adds a nested `<folder>/references/SKILL.md` that must be ignored. */
  nestedDecoy?: boolean;
  /** Token estimate and fingerprint are not well defined (hostile or invalid text): expect `null`. */
  unassertedText?: boolean;
  /** POSIX only: chmod 000 the skill folder. */
  denied?: boolean;
  /** Extra text appended to the SKILL.md body. */
  body?: string;
}

export interface PluginSpec {
  marketplace: string;
  /** Marketplace source repo, `owner/repo`. */
  repo: string;
  plugin: string;
  version?: string;
  /** `installedAt` in installed_plugins.json (default 45). */
  installedDaysAgo?: number;
  /** `lastUpdated` and SKILL.md mtime (default `installedDaysAgo`). */
  updatedDaysAgo?: number;
  skills: SkillSpec[];
  /** Listed in installed_plugins.json but no cache folder (known Claude Code bug). Nothing is counted. */
  missingCache?: boolean;
}

/** A marketplace clone on disk. Never counts as installed. */
export interface CloneSpec {
  marketplace: string;
  repo: string;
  plugin: string;
  skills: string[];
}

export interface LinkSpec {
  /**
   * `broken`: link to a missing folder. `loop`: `<name>` and `<name>-b` link to each other.
   * `recursion`: `skills/<name>/self` links back to `skills/` (`<name>` must be a personal skill).
   * `escape`: link to a folder outside all skill roots with secrets and no SKILL.md.
   */
  kind: 'broken' | 'loop' | 'recursion' | 'escape';
  name: string;
}

export type EventSpec =
  /** Model invocation: assistant `tool_use` block named `Skill`. */
  | { type: 'skill'; skill: string; daysAgo: number; subagent?: boolean }
  /** User invocation: user line with `<command-name>/x</command-name>`. */
  | { type: 'slash'; command: string; daysAgo: number; blocks?: boolean; invalidUtf8?: boolean }
  /** Plain activity (counts for active days only). */
  | { type: 'prompt'; daysAgo: number; subagent?: boolean }
  /** A mention that must NOT count as an invocation. */
  | { type: 'decoy'; skill: string; daysAgo: number; where: 'assistant-text' | 'tool-result' }
  /** A raw line (no line ending). Must not produce any invocation. */
  | { type: 'raw'; data: string | Uint8Array }
  /** A Skill invocation inside a line larger than 16 MB: must be skipped. Streamed to disk. */
  | { type: 'huge'; skill: string; daysAgo: number; bytes: number };

export interface SessionSpec {
  /** `cwd` (default) or a project name. Unknown names become a cwd that does not exist on disk. */
  project?: string;
  /** Literal `cwd` string (not created on disk). Overrides `project`. */
  cwdRaw?: string;
  /** Config dir index, or `decoy`: the default `~/.claude` when CLAUDE_CONFIG_DIR points elsewhere. */
  profile?: number | 'decoy';
  events: EventSpec[];
  /** File mtime in days ago. Default: the newest event. */
  fileDaysAgo?: number;
  /** Appends an incomplete last line (no newline) invoking this skill. */
  truncatedTail?: { skill: string; daysAgo: number };
  /** POSIX only: chmod 000 the transcript file. */
  denied?: boolean;
  /** Start the file directly with the first event (no title/attachment lines). */
  noPreamble?: boolean;
}

export interface UsageSpec {
  count: number;
  daysAgo: number;
}

export interface ScenarioSpec {
  name?: string;
  description?: string;
  /** Generation takes noticeably long; skipped by default tests. */
  slow?: boolean;
  /** Folder name of the synthetic current project (default `orchard-app`). */
  cwdName?: string;
  /** Other projects created under `~/code/`. */
  projects?: string[];
  skills?: SkillSpec[];
  plugins?: PluginSpec[];
  clones?: CloneSpec[];
  links?: LinkSpec[];
  /** Lock entries with no link in any config dir (installed for another agent): must not count. */
  unlinkedLockSkills?: string[];
  /** Write the lock file to `~/.local/share/skills/` instead of `~/.agents/`. */
  xdgLock?: boolean;
  /** `false`: no `.claude.json`. Default: written with canaries. */
  claudeJson?: boolean;
  /** `skillUsage` entries; omit to leave the key out. */
  skillUsage?: Record<string, UsageSpec>;
  /** Skills named by nested/string `skillUsage` decoys that a correct reader ignores. */
  usageDecoys?: string[];
  /** `skillOverrides` per settings file: user `$CFG`, project `.claude/settings.json`, project local. */
  overrides?: {
    user?: Record<string, SkillOverride>;
    project?: Record<string, SkillOverride>;
    local?: Record<string, SkillOverride>;
  };
  /** Skills named by nested `skillOverrides` decoys that a correct reader ignores. */
  overrideDecoys?: string[];
  /** `enabledPlugins` ("<plugin>@<marketplace>": boolean) per settings file, like `overrides`. */
  enabledPlugins?: {
    user?: Record<string, boolean>;
    project?: Record<string, boolean>;
    local?: Record<string, boolean>;
  };
  /** Write all three settings files (with secrets in `env`) even without overrides. */
  settingsSecrets?: boolean;
  sessions?: SessionSpec[];
  /** Use `CLAUDE_CONFIG_DIR=~/claude-alt`; `~/.claude` then holds a decoy skill. */
  configDirOverride?: boolean;
  /** Apply to every generated text file. */
  bom?: boolean;
  crlf?: boolean;
  /** Create no Claude data at all. */
  bare?: boolean;
  /** Extra noise files, path relative to the primary config dir. */
  extraFiles?: Record<string, string>;
  /** Extra expectations that cannot be derived from the files. */
  expect?: {
    warnings?: DoctorWarning[];
    optionalWarnings?: DoctorWarning[];
    /** `tokensWasted` is not well defined: expect `null`. */
    unassertedTokens?: boolean;
    forbiddenOutput?: string[];
    htmlMustEscape?: string[];
  };
}

export interface ExpectedSkill {
  invokeName: string;
  /** Frontmatter name, else folder name (unsanitised). */
  name: string;
  folder: string;
  scope: SkillScope;
  /** Absolute path of SKILL.md as discovered (through links, not resolved). */
  path: string;
  /** Parsed description, trimmed (frontmatter value, else first non-empty body line). */
  description: string;
  whenToUse: string | null;
  disableModelInvocation: boolean;
  override: SkillOverride;
  /** Epoch ms. */
  installedAt: number;
  installedAtSource: 'plugin' | 'lock' | 'mtime';
  eligible: boolean;
  status: 'used' | 'unused' | 'too-new' | 'disabled';
  /** Usage signal inside the window, regardless of eligibility. Always false when shadowed. */
  used: boolean;
  /** A higher-precedence skill has the same invokeName; usage goes to that one. */
  shadowed: boolean;
  /** Transcript invocations in the window; `null` when there are no transcripts. */
  usesWindow: number | null;
  /** `skillUsage.usageCount`, else `null`. */
  lifetimeCount: number | null;
  /** max(skillUsage.lastUsedAt, newest in-window transcript invocation), else `null`. Epoch ms. */
  lastUsedAt: number | null;
  tokensEstimate: number | null;
  fingerprint: string | null;
}

export interface ExpectedReport {
  installed: number;
  eligible: number;
  used: number;
  unused: number;
  tooNew: number;
  disabled: number;
  /** Sorted invokeNames per status. A duplicated name appears once per skill. */
  usedInvokeNames: string[];
  unusedInvokeNames: string[];
  tooNewInvokeNames: string[];
  disabledInvokeNames: string[];
  /** Sum of `tokensEstimate` over unused skills; `null` when not well defined. */
  tokensWasted: number | null;
  archetype: Archetype;
  band: string;
  skills: ExpectedSkill[];
}

export interface ExpectedResult extends ExpectedReport {
  windowDays: 30;
  /** Installed plugins switched off by `enabledPlugins`; their skills are not listed. */
  disabledPlugins: number;
  /** No Claude Code data at all (CLI exit code 3). */
  noData: boolean;
  /** Bitmask: 1 skillUsage, 2 transcripts, 4 installed_plugins.json, 8 skills.sh lock. */
  sources: number;
  /** floor(days), capped at 30. Assert on the bucket; the day value may differ by one. */
  observedDays: number;
  observedBucket: 0 | 7 | 14 | 30;
  activeDays: number;
  activeBucket: 0 | 1 | 5 | 10 | 20;
  warnings: DoctorWarning[];
  /** May also be reported. */
  optionalWarnings: DoctorWarning[];
  /** Names that must not show up as installed skills. */
  notInstalled: string[];
  /** Substrings that must not appear in terminal or JSON output (run with NO_COLOR). */
  forbiddenOutput: string[];
  /** Substrings that must appear only escaped in HTML output. */
  htmlMustEscape: string[];
  /** `false`: links could not be created, folders were copied instead; skip link assertions. */
  symlinksSupported: boolean;
  /** `false` on Windows or as root: "denied" items are readable and counted. */
  permissionDeniedSupported: boolean;
  /** Result with `--all-projects`. Equal to the top-level report when there are no other projects. */
  allProjects: ExpectedReport;
}

export interface ClaudeHome {
  scenario: string;
  /** Temporary HOME directory (real path). */
  home: string;
  /** Primary config dir. */
  cfgDir: string;
  /** All config dirs to analyse. More than one: pass each as `--config-dir`. */
  configDirs: string[];
  /** Where `skillUsage` lives (the file may not exist). */
  claudeJsonPath: string;
  /** Synthetic current project directory: run the tool from here. */
  cwd: string;
  /** Project name to path, including `cwd`. */
  projects: Record<string, string>;
  /**
   * Stand-in for the OS managed-settings directory (exists only with managed skills). Also in
   * `env.KEEPRATE_TEST_MANAGED_DIR`. Test-only: pass it to core through its options.
   */
  managedDir: string;
  now: Date;
  /** Environment overrides. Use `childEnv(home)` for subprocesses. */
  env: Record<string, string>;
  expected: ExpectedResult;
  /** Canaries actually planted in this home. */
  canaries: string[];
  slow: boolean;
  cleanup(): Promise<void>;
}

export interface MakeClaudeHomeOptions {
  /** Default 2026-12-20T12:00:00Z. */
  now?: Date;
  /** Parent directory for the temporary HOME (default: os.tmpdir()). */
  root?: string;
  /** Force the no-symlink fallback (`false`). Default: detect. */
  symlinks?: boolean;
}
