// How a caller (the CLI) resolves a testkit home into analyze() options.
import path from 'node:path';
import type { ClaudeHome } from '@keeprate/testkit';
import type { AnalyzeOptions, FileSystem } from '../../src';
import { nodeFs } from './node-fs';

// testkit sets mtimes relative to the scenario's `now`, but a creation time comes from the machine's clock
// and cannot be set. With a clock behind `now` it would be the earlier one and win, so it is left out then.
const fixtureFs: FileSystem = {
  ...nodeFs,
  async stat(file) {
    const stat = await nodeFs.stat(file);
    const beforeMtime = stat.birthtimeMs !== undefined && stat.birthtimeMs < stat.mtimeMs;
    return beforeMtime ? { ...stat, birthtimeMs: undefined } : stat;
  },
};

export function optionsFor(home: ClaudeHome, extra: Partial<AnalyzeOptions> = {}): AnalyzeOptions {
  return {
    fs: fixtureFs,
    now: home.now,
    env: {
      home: home.home,
      configDirs: home.configDirs,
      claudeJsonCandidates: [
        ...home.configDirs.map((dir) => path.join(dir, '.claude.json')),
        path.join(home.home, '.claude.json'),
      ],
      cwd: home.cwd,
      agentsLockCandidates: [
        path.join(home.home, '.agents', '.skill-lock.json'),
        path.join(home.home, '.local', 'share', 'skills', '.skill-lock.json'),
      ],
      managedDirs: [home.managedDir],
    },
    windowDays: 30,
    allProjects: false,
    ...extra,
  };
}
