import { PRIVACY_PROMISE } from '../src/copy';
import { expect, expectAccessible, siteOrigin, test } from './helpers';

const TEMPLATES = [
  '/',
  '/r/',
  '/c/fresh/na/',
  '/leaderboard/',
  '/leaderboard/stars/',
  '/leaderboard/gap/',
  '/badges/',
  '/s/',
  '/methodology/',
  '/privacy/',
  '/security/',
  '/faq/',
  '/data/',
  '/try/',
];

const promiseText = PRIVACY_PROMISE.map((paragraph) =>
  paragraph
    .map((part) => (typeof part === 'string' ? part : 'code' in part ? part.code : part.strong))
    .join(''),
);

for (const path of TEMPLATES) {
  test(`${path} is accessible, self-contained and has its metadata`, async ({ page }) => {
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    expect(await page.title()).not.toBe('');
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${await siteOrigin(page)}${path}`,
    );
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      'content',
      /^https:\/\/.+\/og\/.+\.png$/,
    );
    await expect(page.getByRole('contentinfo')).toContainText('not affiliated with or endorsed by Anthropic');
    await page.waitForLoadState('networkidle');
    await expectAccessible(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectAccessible(page);
  });
}

test('a skill page is accessible', async ({ page }) => {
  await page.goto('/leaderboard/');
  const link = page.locator('tbody th a[href^="/s/"], .meter-name a[href^="/s/"]').first();
  test.skip((await link.count()) === 0, 'no skill pages in this data');
  await page.goto((await link.getAttribute('href')) ?? '');
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);
});

test('unknown addresses get the 404 page', async ({ page, watch }) => {
  const response = await page.goto('/no/such/page/');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expectAccessible(page);
  // The browser logs the 404 of the document itself.
  watch.problems.splice(0, watch.problems.length, ...watch.problems.filter((p) => !p.includes('404')));
});

test('the landing page has the hero, the command, the promise and structured data', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText("Stars lie. Keep rate doesn't.");
  const copy = page.getByRole('button', { name: 'Copy the command npx keeprate-cli' });
  await expect(copy).toBeVisible();
  await copy.click();
  await expect(page.locator('.command [role="status"]').first()).toHaveText(/Copied|Copy failed/);
  for (const paragraph of promiseText) await expect(page.getByTestId('promise')).toContainText(paragraph);
  await expect(page.locator('main')).toContainText('npm:keeprate-cli');
  await expect(page.locator('main')).toContainText(/As of \d\d:\d\d UTC/);
  const data = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? '');
  expect(data['@type']).toBe('SoftwareApplication');
});

test('the privacy page shows the same promise', async ({ page }) => {
  await page.goto('/privacy/');
  for (const paragraph of promiseText) await expect(page.getByTestId('promise')).toContainText(paragraph);
});

test('the skip link is the first thing focused', async ({ page, browserName }) => {
  await page.goto('/faq/');
  await page.keyboard.press(browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
});

test('pages fit a small screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of [
    '/',
    '/leaderboard/',
    '/methodology/',
    '/privacy/',
    '/data/',
    '/c/fresh/na/',
    '/try/',
  ]) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    await expectAccessible(page);
  }
});
