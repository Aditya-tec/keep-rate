// The launch-week extras: compare on share pages, the stars-vs-kept chart, trend sparklines and the
// unlocking meters.
import { encodeReceipt, skillsShardPathSync } from '@keeprate/protocol';
import { expect, expectAccessible, INJECTED, test } from './helpers';

const SHARE = '/c/hoarder/r2/?i=34&e=28&u=6&t=2100';

test('compare works out both setups in the browser and links them with integers', async ({ page }) => {
  await page.goto(SHARE);
  await page.waitForLoadState('networkidle');
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));

  const result = page.locator('#compare-result');
  await expect(result).toBeHidden();
  await page.getByLabel('Skills installed', { exact: true }).fill('10');
  await page.getByLabel('Used in the last 30 days', { exact: true }).fill('8');
  await page.getByRole('button', { name: 'Compare', exact: true }).click();

  await expect(page.locator('#compare-line')).toHaveText(
    'Keep rate: 21% for this setup, 80% for your setup.',
  );
  await expect(page.locator('.compare-cards .card')).toHaveCount(2);
  await expect(page.locator('.compare-cards .card').first()).toContainText('The Skill Hoarder');
  await expect(page.locator('.compare-cards .card').last()).toContainText('The Curator');
  await expect(page.getByLabel('Comparison link')).toHaveValue(
    /\/c\/hoarder\/r2\/\?i=34&e=28&u=6&t=2100&vs=10,10,8,0$/,
  );
  await page.getByRole('button', { name: 'Copy the comparison link' }).click();
  await expect(page.locator('#compare-copied')).toHaveText(/Copied|Copy failed/);
  expect(requests).toEqual([]);
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);
});

test('compare reads a pasted receipt link, and explains what it cannot use', async ({ page }) => {
  await page.goto(SHARE);
  const link = page.getByLabel('Paste your receipt link');
  const compare = page.getByRole('button', { name: 'Compare', exact: true });

  await link.fill('https://keeprate.example/r/#1.nonsense');
  await compare.click();
  await expect(page.getByRole('alert')).toContainText('not a whole receipt link');
  await expect(page.locator('#compare-result')).toBeHidden();

  const fragment = encodeReceipt({ v: 1, w: 30, i: 20, e: 20, u: 12, t: 900, a: 'power', s: [] });
  await link.fill(`https://keeprate.example/r/#${fragment}`);
  await compare.click();
  await expect(page.getByRole('alert')).toHaveText('');
  await expect(page.locator('.compare-cards .card').last()).toContainText('60%');
  await expect(page.getByLabel('Comparison link')).toHaveValue(/&vs=20,20,12,900$/);

  await link.fill('');
  await page.getByLabel('Skills installed', { exact: true }).fill('3');
  await page.getByLabel('Used in the last 30 days', { exact: true }).fill('9');
  await compare.click();
  await expect(page.getByRole('alert')).toContainText('cannot be more');
  await expect(page.locator('#compare-result')).toBeHidden();
});

test('a comparison link opens compared; a hostile vs does nothing', async ({ page }) => {
  await page.goto(`${SHARE}&vs=12,10,8,300`);
  await expect(page.locator('#compare-line')).toHaveText(
    'Keep rate: 21% for this setup, 80% for the compared setup.',
  );
  for (const vs of ['<img src=x onerror=alert(1)>,1,1,1', '1,1,1', '-1,1,1,1', '1e9,1,1,1']) {
    await page.goto(`${SHARE}&vs=${encodeURIComponent(vs)}`);
    await expect(page.locator('#compare')).toBeVisible();
    await expect(page.locator('#compare-result')).toBeHidden();
    await expect(page.locator(INJECTED)).toHaveCount(0);
  }
  // Without numbers of the other side there is nothing to compare with.
  await page.goto('/c/hoarder/r2/?vs=12,10,8,300');
  await expect(page.locator('#compare')).toBeHidden();
});

test('the stars-vs-kept chart is static, described and has its table', async ({ page }) => {
  await page.goto('/leaderboard/gap/');
  const chart = page.locator('svg.scatter');
  test.skip((await chart.count()) === 0, 'no ranked skills in this data');
  await expect(page.getByRole('img', { name: 'GitHub stars against keep rate' })).toBeVisible();
  await expect(chart.locator('desc')).toContainText('ranked skills');
  await expect(page.locator('script')).toHaveCount(0);
  const dots = await chart.locator('circle').count();
  await page.getByText('Chart data as a table').click();
  const table = page.getByRole('region', { name: 'Stars vs kept chart data' });
  await expect(table.locator('tbody tr')).toHaveCount(dots);
  await expect(page.locator(INJECTED)).toHaveCount(0);
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);
});

test('the landing page teases the chart, and fits a small screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const teaser = page.locator('svg.scatter-teaser');
  test.skip((await teaser.count()) === 0, 'no ranked skills in this data');
  await expect(teaser).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole('link', { name: 'See the full chart, its table and the biggest gaps' }).click();
  await expect(page).toHaveURL(/\/leaderboard\/gap\/$/);
});

test('a skill page with three or more weeks has a sparkline with its numbers', async ({ page, request }) => {
  await page.goto('/leaderboard/');
  const hrefs = await page
    .locator('tbody th a[href^="/s/"]')
    .evaluateAll((links) => links.slice(0, 8).map((a) => a.getAttribute('href') ?? ''));
  let found: string | undefined;
  for (const href of hrefs) {
    if ((await (await request.get(href)).text()).includes('class="sparkline"')) {
      found = href;
      break;
    }
  }
  test.skip(found === undefined, 'no skill has three weeks of history yet');
  await page.goto(found ?? '');
  await expect(page.getByRole('heading', { name: 'Weekly trend' })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Weekly keep rate, on a scale of 0 to 100%' })).toBeVisible();
  await expect(page.locator('section[aria-labelledby="trend"] p')).toContainText('Keep rate by week, ');
  await page.getByText('Weekly numbers').click();
  expect(await page.locator('section[aria-labelledby="trend"] tbody tr').count()).toBeGreaterThanOrEqual(3);
  await expectAccessible(page);
});

test('unlocking skills show one installs meter and what unlocks, never a rate', async ({ page }) => {
  await page.goto('/leaderboard/');
  const items = page.locator('.meter-list li');
  test.skip((await items.count()) === 0, 'nothing is unlocking in this data');
  const first = items.first();
  await expect(first.getByRole('progressbar')).toHaveCount(1);
  await expect(first.getByRole('progressbar', { name: /: \d+ of 25 installs$/ })).toBeVisible();
  await expect(first).not.toContainText('%');
  await expect(first).not.toContainText('networks');
  const note = 'Published at 25 installs from 10+ networks.';
  await expect(page.locator('section[aria-labelledby="unlocking"]')).toContainText(note);
  // Closest first.
  const installs = await items
    .locator('progress')
    .evaluateAll((all) => all.map((p) => Number(p.getAttribute('value'))));
  expect(installs[0]).toBe(Math.max(...installs));

  await first.getByRole('link').click();
  await expect(page.locator('.big')).toHaveText(/^Unlocking \d+\/25$/);
  await expect(page.getByRole('progressbar')).toHaveCount(1);
  await expect(page.locator('main')).toContainText(note);
  await expectAccessible(page);
});

test('the lookup shell shows the same meter and note', async ({ page }) => {
  const id = 'gh:fx-evil/repo:skills/soon';
  await page.route(`**/data/v1/${skillsShardPathSync(id)}`, (route) =>
    route.fulfill({
      json: {
        [id]: {
          id,
          slug: 'fx-evil/repo/soon-123456',
          name: 'soon',
          repo: 'fx-evil/repo',
          path: 'skills/soon',
          stars: 1,
          status: 'unlocking',
          n: 14,
          nets: 6,
        },
      },
    }),
  );
  await page.goto(`/s/?id=${encodeURIComponent(id)}`);
  await expect(page.getByRole('progressbar')).toHaveCount(1);
  await expect(page.getByRole('progressbar', { name: '14/25 installs' })).toBeVisible();
  await expect(page.locator('main')).toContainText('Published at 25 installs from 10+ networks.');
  await expect(page.locator('main')).not.toContainText('6/10');
  await expectAccessible(page);
});
