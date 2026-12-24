// Bundles the CLI with protocol and core into one ESM file with a shebang (spec 6.8).
import { chmodSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { defines } from './build-info.mjs';

const outfile = fileURLToPath(new URL('./dist/keeprate.mjs', import.meta.url));

await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['src/main.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20.11',
  charset: 'utf8',
  legalComments: 'none',
  // Keeps names and line structure readable: people should be able to audit what they run.
  minifySyntax: true,
  define: defines(),
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});
chmodSync(outfile, 0o755);
console.log(`dist/keeprate.mjs ${statSync(outfile).size} bytes`);
