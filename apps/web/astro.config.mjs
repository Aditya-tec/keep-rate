// Static output only (spec 9). Nothing may be emitted inline: the CSP has no 'unsafe-inline' (spec 9.4).
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import securityTxt from './integrations/security-txt.mjs';
import { readSiteInfo } from './scripts/lib/site-info.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const { site } = readSiteInfo(root);

export default defineConfig({
  site,
  output: 'static',
  trailingSlash: 'always',
  compressHTML: true,
  devToolbar: { enabled: false },
  markdown: { syntaxHighlight: false }, // Shiki would add style="" attributes.
  build: { format: 'directory', inlineStylesheets: 'never' },
  integrations: [securityTxt()],
  vite: {
    define: { __KR_WEB_ROOT__: JSON.stringify(root) },
    build: { assetsInlineLimit: 0, modulePreload: { polyfill: false }, cssCodeSplit: false },
  },
});
