// Writes a fresh /.well-known/security.txt into the build output, so "Expires" is always one year ahead of
// the build (spec 9.1, SR-26). The copy committed under public/ is what `pnpm check:sr` reads.
import { mkdirSync, writeFileSync } from 'node:fs';
import { securityTxtContent } from '../scripts/lib/security-txt.mjs';

/** @returns {import('astro').AstroIntegration} */
export default function securityTxt() {
  return {
    name: 'keeprate-security-txt',
    hooks: {
      'astro:build:done': ({ dir }) => {
        mkdirSync(new URL('.well-known/', dir), { recursive: true });
        writeFileSync(new URL('.well-known/security.txt', dir), securityTxtContent(new Date()));
      },
    },
  };
}
