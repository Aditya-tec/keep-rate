// How a caller (the CLI) resolves a testkit home into analyze() options.
import path from 'node:path';
import type { ClaudeHome } from '@keeprate/testkit';
import type { AnalyzeOptions } from '../../src';
import { nodeFs } from './node-fs';

export function optionsFor(home: ClaudeHome, extra: Partial<AnalyzeOptions> = {}): AnalyzeOptions {
  return {
    fs: nodeFs,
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
