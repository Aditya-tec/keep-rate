// Spec 6.10 / SR-34: hand the receipt link to the OS, after checking it and without any shell.
import path from 'node:path';
import { isReceiptUrl } from '@keeprate/protocol';
import type { SpawnFn } from './context';
import { type Env, readEnv } from './paths';

function launcher(platform: NodeJS.Platform, env: Env, url: string): [string, string[]] {
  if (platform === 'win32') {
    // By full path: Windows would otherwise look for rundll32.exe in the current folder first.
    const root = readEnv(env, 'SystemRoot') ?? readEnv(env, 'SYSTEMROOT') ?? 'C:\\Windows';
    return [path.win32.join(root, 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]];
  }
  if (platform === 'darwin') return ['/usr/bin/open', [url]];
  return ['xdg-open', [url]];
}

/** True when the launcher started. Never throws. */
export async function openReceipt(options: {
  url: string;
  site: string;
  platform: NodeJS.Platform;
  env: Env;
  spawn: SpawnFn;
}): Promise<boolean> {
  const { url, site, platform, env, spawn } = options;
  if (!isReceiptUrl(url, site)) return false;
  const [command, args] = launcher(platform, env, url);
  try {
    const child = spawn(command, args, { shell: false, stdio: 'ignore', detached: true });
    return await new Promise((resolve) => {
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    });
  } catch {
    return false;
  }
}
