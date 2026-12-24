import { existsSync } from 'node:fs';
import { reachablePairs } from '@keeprate/protocol';
import { expect, expectAccessible, siteOrigin, test } from './helpers';

const PATH = '/c/hoarder/r2/';

test('share page unfurls with the pair image and renders the numbers', async ({ page, request }) => {
  await page.goto(`${PATH}?i=34&e=28&u=6&t=2100&f=137`);
  const origin = await siteOrigin(page);
  const meta = (key: string) => page.locator(`meta[property="${key}"], meta[name="${key}"]`);

  await expect(page).toHaveTitle('The Skill Hoarder · keep rate 20–29% · KeepRate');
  await expect(meta('og:title')).toHaveAttribute('content', 'The Skill Hoarder · keep rate 20–29%');
  await expect(meta('og:image')).toHaveAttribute('content', `${origin}/og/c/hoarder/r2.png`);
  await expect(meta('twitter:card')).toHaveAttribute('content', 'summary_large_image');
  await expect(meta('twitter:image')).toHaveAttribute('content', `${origin}/og/c/hoarder/r2.png`);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${origin}${PATH}`);

  const numbers = page.locator('#numbers');
  await expect(numbers).toBeVisible();
  for (const text of ['34', 'skills installed', '21%', '≈2,100', 'Founding contributor #137']) {
    await expect(numbers).toContainText(text);
  }
  await expect(page.getByRole('heading', { name: 'Get your receipt' })).toBeVisible();
  await expectAccessible(page);

  if (process.env.E2E_BASE_URL || existsSync(new URL('../dist/og/c/hoarder/r2.png', import.meta.url))) {
    expect((await request.get('/og/c/hoarder/r2.png')).status()).toBe(200);
  }
});

test('a hostile or partial query shows no numbers', async ({ page }) => {
  for (const query of [
    '',
    '?i=%3Cscript%3Ealert(1)%3C/script%3E&e=1&u=1&t=1',
    '?i=1&e=1&u=1',
    '?i=-1&e=1e9&u=x&t=0',
  ]) {
    await page.goto(`${PATH}${query}`);
    await expect(page.locator('#numbers')).toBeHidden();
    await expect(page.locator('main')).not.toContainText('alert(1)');
  }
});

test('every reachable pair has a page', async ({ request }) => {
  const statuses = await Promise.all(
    reachablePairs().map(async ({ key, band }) => (await request.get(`/c/${key}/${band}/`)).status()),
  );
  expect(statuses).toEqual(reachablePairs().map(() => 200));
});
