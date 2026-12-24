// Pages and files built from the generated data, including hostile catalog strings (SR-18).
import { skillsShardPathSync } from '@keeprate/protocol';
import { catalog, expect, HOSTILE_NAME, INJECTED, test } from './helpers';

test('leaderboard views render without JavaScript', async ({ page }) => {
  for (const [path, tab] of [
    ['/leaderboard/', 'Most kept'],
    ['/leaderboard/stars/', 'Most starred'],
    ['/leaderboard/gap/', 'Stars vs kept'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('link', { name: tab, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('Ranked by the lower bound of a 95% confidence interval')).toBeVisible();
    await expect(page.locator('script')).toHaveCount(0);
    const rows = page.locator('tbody tr');
    if ((await rows.count()) === 0) await expect(page.getByTestId('empty')).toBeVisible();
    // Catalog names are text: nothing in them became an element.
    await expect(page.locator(INJECTED)).toHaveCount(0);
  }
});

test('a skill page renders from the leaderboard', async ({ page }) => {
  await page.goto('/leaderboard/');
  const link = page.locator('tbody th a[href^="/s/"], .meter-name a[href^="/s/"]').first();
  test.skip((await link.count()) === 0, 'no skill pages in this data');
  const name = (await link.textContent()) ?? '';
  const href = (await link.getAttribute('href')) ?? '';
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${href.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`));
  await expect(page.locator('h1')).toHaveText(name);
  await expect(page.getByRole('heading', { name: 'Real-world usage' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Install' })).toBeVisible();
  await expect(page.locator('main')).toContainText(`/badge/${href.slice(3, -1)}.svg`);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    'content',
    /\/og\/(s\/.+|leaderboard)\.png$/,
  );
});

test('hostile skill names stay text on their own pages', async ({ page }) => {
  await page.goto('/leaderboard/');
  const hostile = page.locator('a[href^="/s/"]').filter({ hasText: '<' });
  const hrefs = await hostile.evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
  test.skip(hrefs.length === 0, 'no hostile names in this data (real data)');
  for (const href of new Set(hrefs)) {
    await page.goto(href);
    await expect(page.locator('h1')).toContainText('<');
    await expect(page.locator(INJECTED)).toHaveCount(0);
    expect(await page.title()).toContain('<');
  }
});

test('badges are valid SVG and shields are valid JSON', async ({ page, request }) => {
  const index = (await (await request.get('/data/v1/badges-index.json')).json()) as {
    slug: string;
    name: string;
  }[];
  test.skip(index.length === 0, 'no badges yet');
  const sample = [...index.slice(0, 3), ...index.filter((entry) => entry.name.includes('<'))];
  await page.goto('/badges/');
  for (const { slug } of sample) {
    const response = await request.get(`/badge/${slug}.svg`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('image/svg+xml');
    const root = await page.evaluate(
      (source) => {
        const document = new DOMParser().parseFromString(source, 'image/svg+xml');
        const failed = document.getElementsByTagName('parsererror').length > 0;
        return failed ? 'parsererror' : document.documentElement.tagName;
      },
      await response.text(),
    );
    expect(root).toBe('svg');
  }
  const board = (await (await request.get('/data/v1/stats.json')).json()) as { skillsPublished: number };
  if (board.skillsPublished > 0) {
    await page.goto('/leaderboard/');
    const href = (await page.locator('tbody th a[href^="/s/"]').first().getAttribute('href')) ?? '';
    const shield = await (await request.get(`/shields/${href.slice(3, -1)}.json`)).json();
    expect(shield).toMatchObject({ schemaVersion: 1, label: 'keep rate' });
  }
});

test('badge search finds a skill and offers Markdown', async ({ page, request }) => {
  const index = (await (await request.get('/data/v1/badges-index.json')).json()) as {
    slug: string;
    name: string;
  }[];
  await page.goto('/badges/');
  await expect(page.locator('#count')).toContainText(/\d+ badges?/);
  test.skip(index.length === 0, 'no badges yet');
  const target = index.find((entry) => /^[a-z-]+$/.test(entry.name)) ?? index[0];
  await page.getByLabel('Search by skill or repository name').fill(target?.name ?? '');
  await expect(page.locator('#results li').first()).toContainText('![keep rate](');
  await expect(page.locator('#results')).toContainText(`/badge/${target?.slug}.svg`);
  await page.getByLabel('Search by skill or repository name').fill('no-such-skill-zzz');
  await expect(page.locator('#count')).toHaveText('0 badges.');
});

test('hostile badge entries are text, bad slugs are dropped', async ({ page }) => {
  await page.route('**/data/v1/badges-index.json', (route) =>
    route.fulfill({
      json: [
        { slug: 'a/b/c-123456', name: HOSTILE_NAME, repo: '<b>x</b>/y' },
        { slug: 'javascript:alert(1)', name: 'bad-slug', repo: 'a/b' },
        { slug: '../../x', name: 'bad-slug', repo: 'a/b' },
      ],
    }),
  );
  await page.goto('/badges/');
  await expect(page.locator('#results li')).toHaveCount(1);
  await expect(page.locator('#results strong')).toHaveText(HOSTILE_NAME.slice(0, 64));
  await expect(page.locator('#results')).not.toContainText('bad-slug');
  await expect(page.locator(INJECTED)).toHaveCount(0);
});

test('the lookup shell shows a catalog skill, and rejects unknown ids', async ({ page, request }) => {
  const [skill] = (await catalog(request)).filter((entry) => /^[a-z0-9-]+$/.test(entry.n));
  expect(skill).toBeDefined();
  await page.goto(`/s/?id=${encodeURIComponent(skill?.id ?? '')}`);
  await expect(page.locator('h1')).toHaveText(skill?.n ?? '');
  await expect(page.locator('main')).toContainText('GitHub stars');

  await page.goto('/s/?id=gh:nobody/nothing:skills/none');
  await expect(page.locator('h1')).toHaveText('Skill not found');
  await page.goto('/s/?id=%3Cscript%3Ealert(1)%3C/script%3E');
  await expect(page.locator('h1')).toHaveText('Skill not found');
  await page.goto('/s/');
  await expect(page.locator('h1')).toHaveText('Skill lookup');
});

test('the lookup shell shows hostile shard strings as text', async ({ page }) => {
  const id = 'gh:fx-evil/repo:skills/evil';
  await page.route(`**/data/v1/${skillsShardPathSync(id)}`, (route) =>
    route.fulfill({
      json: {
        [id]: {
          id,
          slug: '"><img src=x onerror=alert(1)>',
          name: HOSTILE_NAME,
          repo: 'javascript:alert(1)',
          path: '"><script>alert(2)</script>',
          stars: 1,
          license: '<b>MIT</b>',
          status: 'collecting',
        },
      },
    }),
  );
  await page.goto(`/s/?id=${encodeURIComponent(id)}`);
  await expect(page.locator('h1')).toHaveText(HOSTILE_NAME.slice(0, 64));
  await expect(page.locator('#skill a')).toHaveCount(0);
  await expect(page.locator(INJECTED)).toHaveCount(0);
});

// Stable examples of the synthetic catalog (jobs/SITEDATA.md). Absent from real data.
test('an under-review skill shows no numbers', async ({ page, request }) => {
  const path = '/s/fx-meadow/toolbox/quick-linter-eb9b10/';
  test.skip((await request.get(path)).status() === 404, 'fixture data only');
  await page.goto(path);
  await expect(page.locator('.big')).toHaveText('Under review');
  await expect(page.locator('.interval')).toHaveCount(0);
});

test('hostile fixture names are text, and a retired badge still resolves', async ({ page, request }) => {
  const pages = [
    ['fx-amber/skills/xss-script-3e09d0', '<script>alert(1)</script>'],
    ['fx-birch/agent-kit/xss-img-78a96c', '<img src=x onerror=alert(1)>'],
  ] as const;
  test.skip((await request.get(`/s/${pages[0][0]}/`)).status() === 404, 'fixture data only');
  for (const [slug, name] of pages) {
    await page.goto(`/s/${slug}/`);
    await expect(page.locator('h1')).toHaveText(name);
    await expect(page.locator('main img, main h1 *')).toHaveCount(0);
  }
  expect((await request.get('/badge/fx-retired/old-skills/gone-skill-0abc12.svg')).status()).toBe(200);
});
