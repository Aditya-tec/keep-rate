// Runs core's analysis with this machine's paths (spec 5.1).
import { type Analysis, analyze, type WindowDays } from '@keeprate/core';
import type { Args } from './args';
import type { Context } from './context';
import { noData } from './copy';
import { CliError, EXIT } from './errors';
import { nodeFs } from './fs-node';
import { analyzeEnv } from './paths';
import { displayPath } from './terminal';

export function analyzeHome(context: Context, args: Args, windowDays: WindowDays): Promise<Analysis> {
  const { io } = context;
  return analyze({
    fs: nodeFs,
    now: io.now(),
    env: analyzeEnv({
      env: io.env,
      platform: io.platform,
      cwd: io.cwd,
      configDirFlags: args.configDirs,
      managedDirs: io.managedDirs,
    }),
    windowDays,
    allProjects: args.allProjects,
  });
}

/** Exit code 3, naming the first folder that was looked in. */
export function noDataError(analysis: Analysis): CliError {
  const { configDirs, home } = analysis.roots;
  return new CliError(EXIT.noData, noData(displayPath(configDirs[0] ?? '~/.claude', home)));
}
