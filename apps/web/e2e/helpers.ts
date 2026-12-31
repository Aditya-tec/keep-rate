import AxeBuilder from '@axe-core/playwright';
import type { APIRequestContext, Page } from '@playwright/test';
import { test as base, expect } from '@playwright/test';

interface Watch {
  /** Console errors, uncaught exceptions, dialogs and requests to other origins. */
  problems: string[];
}

/** A missing names or skills shard is an empty shard (jobs/SITEDATA.md), but browsers still log the 404. */
const EXPECTED_404 = /\/data\/v1\/(names|skills)\/[0-9a-f]{2}\.json$/;

export const test = base.extend<{ watch: Watch }>({
  watch: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      const origin = new URL(baseURL ?? '').origin;
      page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const url = message.location().url;
        if (EXPECTED_404.test(url)) return;
        problems.push(`console: ${message.text()} (${url})`);
      });
      page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
      page.on('dialog', (dialog) => {
        problems.push(`dialog: ${dialog.message()}`);
        void dialog.dismiss();
      });
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.protocol === 'data:' || url.protocol === 'blob:') return;
        if (url.origin !== origin) problems.push(`other origin: ${url.origin}`);
      });
      await use({ problems });
      expect(problems, 'console errors, dialogs or third-party requests').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function expectAccessible(page: Page): Promise<void> {
  // Check the settled page: with motion on, sections still waiting to fade in would be skipped as invisible.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const summary = result.violations.map((v) => ({
    rule: v.id,
    targets: v.nodes.slice(0, 5).map((node) => node.target.join(' ')),
  }));
  expect(summary).toEqual([]);
}

export interface CatalogSkill {
  id: string;
  /** name */
  n: string;
  /** fingerprint */
  fp: string;
}

export async function catalog(request: APIRequestContext): Promise<CatalogSkill[]> {
  const response = await request.get('/data/v1/catalog.json');
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { entries: CatalogSkill[] }).entries;
}

/** The configured site origin, as printed in the canonical link of the current page. */
export async function siteOrigin(page: Page): Promise<string> {
  const href = await page.locator('link[rel="canonical"]').getAttribute('href');
  return new URL(href ?? '').origin;
}

/** Elements a hostile name would create. The site's own external scripts do not count. */
export const INJECTED = 'main :is(img, b, iframe, h1 *, script:not([src^="/_astro/"]))';

export const HOSTILE_NAME = '<img src=x onerror=alert(1)><script>alert(2)</script>';
