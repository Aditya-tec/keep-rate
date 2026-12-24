// Public shapes of the engine. Fields that hold paths, descriptions or project names are defined as
// non-enumerable properties (see `hide`), so that serialising an Analysis cannot leak them by accident.
// Anything meant to be printed goes through toPublicReport() or doctorReport().
import type { ActiveBucket, ArchetypeKey, Band, ObservedBucket, SkillOverride } from '@keeprate/protocol';
import type { DiagnosticCode } from './diagnostics';
import type { FileSystem } from './fs';

export type WindowDays = 7 | 14 | 30;

export type SkillScope = 'managed' | 'personal' | 'synced' | 'plugin' | 'project';

export type SkillStatus = 'used' | 'unused' | 'too-new' | 'disabled';

export type InstalledAtMethod = 'plugin' | 'lock' | 'birthtime' | 'mtime' | 'unknown';

export interface AnalyzeEnv {
  home: string;
  /** Already resolved: --config-dir, else CLAUDE_CONFIG_DIR, else ~/.claude. */
  configDirs: readonly string[];
  /** Files that may hold `skillUsage`, e.g. `<cfg>/.claude.json` and `~/.claude.json`. */
  claudeJsonCandidates: readonly string[];
  cwd: string;
  /** `~/.agents/.skill-lock.json` and the XDG variant. */
  agentsLockCandidates: readonly string[];
  /** OS managed-settings directories; skills are read from `<dir>/.claude/skills`. */
  managedDirs: readonly string[];
  /** Overrides `<cfg>/plugins/cache` (CLAUDE_CODE_PLUGIN_CACHE_DIR). */
  pluginCacheDir?: string | undefined;
}

export interface Limits {
  maxSkills: number;
  maxSkillFileBytes: number;
  maxJsonBytes: number;
  maxLineBytes: number;
  /** Transcript files read at the same time. */
  transcriptConcurrency: number;
  /** Project directories looked at with allProjects. */
  maxProjects: number;
}

export interface AnalyzeOptions {
  fs: FileSystem;
  now: Date;
  env: AnalyzeEnv;
  windowDays: WindowDays;
  allProjects: boolean;
  limits?: Partial<Limits> | undefined;
}

export interface SkillInternal {
  /** For fingerprint and token estimate only. Never print it. */
  description: string;
  whenToUse: string;
  folder: string;
  /** SKILL.md as discovered (through links). */
  path: string;
  realPath: string;
  /** Project root for project skills, else null. */
  project: string | null;
}

export interface PluginSource {
  name: string;
  marketplace: string | null;
  /** owner/repo of the marketplace, when it is on GitHub. */
  repo: string | null;
}

export interface LockSource {
  /** Key of the entry in the lock file. */
  name: string;
  repo: string;
}

export interface Skill {
  /** Unique within one Analysis. */
  ref: string;
  scope: SkillScope;
  /** Frontmatter name, else folder name. Untrusted: print `sanitizedName`. */
  name: string;
  sanitizedName: string;
  /** How Claude Code invokes it (`plugin:skill` for plugins). Untrusted: print `sanitizedInvokeName`. */
  invokeName: string;
  sanitizedInvokeName: string;
  override: SkillOverride;
  disableModelInvocation: boolean;
  installedAt: number | null;
  installedAtMethod: InstalledAtMethod;
  eligible: boolean;
  disabled: boolean;
  /** Another skill with the same invokeName takes precedence; usage goes to that one. */
  shadowed: boolean;
  /** Raw in-window signal, also set for skills that are too new or disabled. */
  used: boolean;
  status: SkillStatus;
  /** Transcript invocations in the window; null when there are no transcripts. */
  usesWindow: number | null;
  lifetimeCount: number | null;
  lastUsedAt: number | null;
  tokensEstimate: number;
  fingerprint: string;
  fp8: string;
  plugin: PluginSource | null;
  lock: LockSource | null;
  /** Non-enumerable. */
  readonly internal: SkillInternal;
}

export interface Totals {
  installed: number;
  eligible: number;
  used: number;
  unused: number;
  tooNew: number;
  disabled: number;
}

export interface ScanStats {
  skillFiles: number;
  projectDirs: number;
  transcriptFiles: number;
  transcriptFilesSkippedOld: number;
  transcriptFilesFailed: number;
  lines: number;
  parsedLines: number;
  prefilterSkippedLines: number;
  tooLongLines: number;
  /** Total size of the transcript files that were read. */
  bytesRead: number;
}

export interface Diagnostic {
  code: DiagnosticCode;
  count: number;
  /** Raw paths (at most 20). Non-enumerable. */
  readonly paths: readonly string[];
}

export interface Location {
  path: string;
  found: boolean;
}

export interface FileProbe extends Location {
  /** Read and understood. */
  ok: boolean;
  entries: number;
  /** `key:type` of known fields seen inside entries. Never values or skill names. */
  entryKeys: string[];
  /** Number of entry fields KeepRate does not know. */
  unknownKeys: number;
  formatVersion: number | null;
}

export interface SourceDetail {
  configDirs: Location[];
  claudeJson: FileProbe[];
  settings: FileProbe[];
  installedPlugins: FileProbe[];
  knownMarketplaces: FileProbe[];
  lock: FileProbe[];
  managedDirs: Location[];
  pluginCache: Location[];
  /** Config dirs that have a `plugins/synced` folder (not parsed in v1). */
  syncedPluginDirs: number;
  /** Installed plugins switched off by `enabledPlugins`. A count only: their names are not kept. */
  disabledPlugins: number;
  /** Claude Code versions seen in transcripts. */
  claudeCodeVersions: string[];
}

export interface Analysis {
  windowDays: WindowDays;
  now: number;
  allProjects: boolean;
  /** No Claude Code data at all (CLI exit code 3). */
  noData: boolean;
  /** Spec 4.8 bitmask: 1 skillUsage, 2 transcripts, 4 installed_plugins.json, 8 skills.sh lock. */
  sources: number;
  skills: Skill[];
  totals: Totals;
  keep: number | null;
  tokensWasted: number;
  archetype: ArchetypeKey;
  archetypeLabel: string;
  band: Band;
  observedDays: number;
  observedBucket: ObservedBucket;
  activeDays: number;
  activeBucket: ActiveBucket;
  /** Whole days between the oldest and newest transcript line in the window; null without any. */
  transcriptDays: number | null;
  /** Distinct plugins that contribute skills. */
  pluginCount: number;
  diagnostics: Diagnostic[];
  stats: ScanStats;
  /** Non-enumerable. */
  readonly sourceDetail: SourceDetail;
  /** Distinct `cwd` values from transcripts, only collected with allProjects. Non-enumerable. */
  readonly cwdsFromTranscripts: readonly string[];
  /** Non-enumerable; used to shorten paths in the doctor report. */
  readonly roots: { home: string; cwd: string; configDirs: readonly string[] };
}

/** Defines `value` as a non-enumerable property: invisible to JSON.stringify and object spread. */
export function hide<T extends object, K extends string, V>(target: T, key: K, value: V): T & Record<K, V> {
  Object.defineProperty(target, key, { value, enumerable: false });
  return target as T & Record<K, V>;
}
