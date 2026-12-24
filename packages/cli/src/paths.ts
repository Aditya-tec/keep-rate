// Where things are (spec 5.1, 6.4). Every environment read goes through readEnv: a variable that the
// runtime refuses to show (Deno without --allow-env) counts as unset.
import { homedir } from 'node:os';
import path from 'node:path';
import type { AnalyzeEnv } from '@keeprate/core';

export type Env = Readonly<Record<string, string | undefined>>;

/** The raw value, which may be "", or undefined. Never throws. */
export function readEnvRaw(env: Env, name: string): string | undefined {
  try {
    const value = env[name];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** A non-empty value, or undefined. */
export function readEnv(env: Env, name: string): string | undefined {
  return readEnvRaw(env, name) || undefined;
}

export function homeDir(env: Env, platform: NodeJS.Platform, fallback: () => string = homedir): string {
  const fromEnv =
    platform === 'win32'
      ? (readEnv(env, 'USERPROFILE') ?? readEnv(env, 'HOME'))
      : (readEnv(env, 'HOME') ?? readEnv(env, 'USERPROFILE'));
  if (fromEnv) return fromEnv;
  try {
    return fallback();
  } catch {
    return '';
  }
}

export interface Locations {
  home: string;
  /** `<config>/keeprate`: holds identity.json. */
  configDir: string;
  identityFile: string;
  /** `<cache>/keeprate`: holds the signed public data. */
  cacheDir: string;
}

/** An XDG (or AppData) directory: relative values are ignored, as the XDG spec requires. */
function base(env: Env, name: string, fallback: string): string {
  const value = readEnv(env, name);
  return value && path.isAbsolute(value) ? value : fallback;
}

export function locations(env: Env, platform: NodeJS.Platform): Locations {
  const home = homeDir(env, platform);
  const windows = platform === 'win32';
  const configBase = windows
    ? base(env, 'APPDATA', path.join(home, 'AppData', 'Roaming'))
    : base(env, 'XDG_CONFIG_HOME', path.join(home, '.config'));
  const cacheBase = windows
    ? base(env, 'LOCALAPPDATA', path.join(home, 'AppData', 'Local'))
    : base(env, 'XDG_CACHE_HOME', path.join(home, '.cache'));
  const configDir = path.join(configBase, 'keeprate');
  return {
    home,
    configDir,
    identityFile: path.join(configDir, 'identity.json'),
    cacheDir: path.join(cacheBase, 'keeprate'),
  };
}

export function managedDirs(platform: NodeJS.Platform): string[] {
  if (platform === 'win32') return ['C:\\Program Files\\ClaudeCode'];
  if (platform === 'darwin') return ['/Library/Application Support/ClaudeCode'];
  return ['/etc/claude-code'];
}

/** Resolves a path typed by the user: "~" is the home folder (cmd.exe does not expand it). */
export function userPath(input: string, home: string, cwd: string): string {
  const expanded = /^~($|[\\/])/.test(input) ? path.join(home, input.slice(1)) : input;
  return path.resolve(cwd, expanded);
}

export function analyzeEnv(options: {
  env: Env;
  platform: NodeJS.Platform;
  cwd: string;
  configDirFlags: readonly string[];
  managedDirs?: readonly string[] | undefined;
}): AnalyzeEnv {
  const { env, platform, cwd, configDirFlags } = options;
  const home = homeDir(env, platform);
  const fromEnv = readEnv(env, 'CLAUDE_CONFIG_DIR');
  const envDir = fromEnv ? userPath(fromEnv, home, cwd) : undefined;
  const configDirs =
    configDirFlags.length > 0
      ? configDirFlags.map((dir) => userPath(dir, home, cwd))
      : [envDir ?? path.join(home, '.claude')];
  const claudeJson = [...configDirs, ...(envDir ? [envDir] : []), home];
  const pluginCache = readEnv(env, 'CLAUDE_CODE_PLUGIN_CACHE_DIR');
  return {
    home,
    cwd: cwd || home,
    configDirs,
    claudeJsonCandidates: [...new Set(claudeJson.map((dir) => path.join(dir, '.claude.json')))],
    agentsLockCandidates: [
      path.join(home, '.agents', '.skill-lock.json'),
      path.join(base(env, 'XDG_DATA_HOME', path.join(home, '.local', 'share')), 'skills', '.skill-lock.json'),
    ],
    managedDirs: options.managedDirs ?? managedDirs(platform),
    pluginCacheDir: pluginCache ? userPath(pluginCache, home, cwd) : undefined,
  };
}
