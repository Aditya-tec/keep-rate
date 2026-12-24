import { readFileSync } from 'node:fs';
import { base64UrlEncode, deflateRaw, encodeReceipt, type Receipt, utf8Encode } from '@keeprate/protocol';
import type { APIRequestContext } from '@playwright/test';
import { catalog, expect, expectAccessible, HOSTILE_NAME, INJECTED, siteOrigin, test } from './helpers';

const UNKNOWN = ['ffffffffffffff01', 'ffffffffffffff02'] as const;

/** Two catalog skills that resolve through the names shards, with ordinary names. */
async function publicSkills(request: APIRequestContext) {
  const found: { fp8: string; name: string }[] = [];
  for (const entry of await catalog(request)) {
    if (!/^[a-z0-9-]{3,40}$/.test(entry.n)) continue;
    const fp8 = entry.fp.slice(0, 16);
    const response = await request.get(`/data/v1/names/${fp8.slice(0, 2)}.json`);
    if (!response.ok()) continue;
    const shard = (await response.json()) as Record<string, string>;
    if (shard[fp8] === entry.n) found.push({ fp8, name: entry.n });
    if (found.length === 2) break;
  }
  expect(found).toHaveLength(2);
  return found as [{ fp8: string; name: string }, { fp8: string; name: string }];
}

function fragment(first: string, second: string): string {
  const receipt: Receipt = {
    v: 1,
    w: 30,
    i: 34,
    e: 28,
    u: 6,
    t: 2100,
    a: 'hoarder',
    f: 137,
    s: [
      [first, 41, 3],
      [second, 0, 2],
      [UNKNOWN[0], 0, 2],
      [UNKNOWN[1], 0, 0],
    ],
  };
  return encodeReceipt(receipt);
}

test('renders a receipt: public names resolved, others private', async ({ page, request }) => {
  const [first, second] = await publicSkills(request);
  await page.goto(`/r/#${fragment(first.fp8, second.fp8)}`);

  const card = page.locator('#receipt');
  await expect(card).toContainText('KEEPRATE · SKILL RECEIPT');
  const items = card.locator('.receipt-item');
  await expect(items).toHaveCount(4);
  await expect(items.nth(0)).toContainText(first.name);
  await expect(items.nth(0)).toContainText('×41');
  await expect(items.nth(1)).toContainText(second.name);
  await expect(items.nth(1)).toContainText('VOID');
  await expect(items.nth(2)).toContainText('PRIVATE SKILL');
  await expect(items.nth(3)).toContainText('NEW');
  await expect(card).toContainText('+ 30 more skills');
  await expect(card.locator('.receipt-totals')).toContainText('21%');
  await expect(card.locator('.receipt-totals')).toContainText('≈2,100');
  await expect(card).toContainText('THE SKILL HOARDER · FOUNDING CONTRIBUTOR #137');
  await expect(card.locator('.barcode rect').first()).toBeAttached();

  const distribution = (await (await request.get('/data/v1/distribution.json')).json()) as { ready: boolean };
  if (distribution.ready) await expect(page.locator('#percentile')).toContainText('higher than about');

  // The text alternative carries the same data.
  await page.getByText('Receipt as a table').click();
  await expect(page.locator('#table')).toContainText(first.name);
  await expect(page.locator('#table')).toContainText('TOKENS WASTED / TURN');
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);

  // Turning names off hides public names; private stays private.
  await page.getByLabel('Show public skill names on the image').uncheck();
  await expect(card).not.toContainText(first.name);
  await expect(items.nth(0)).toContainText('PUBLIC SKILL');
  await expect(items.nth(2)).toContainText('PRIVATE SKILL');
});

test('a used skill without a count is ✓ with ×—, never ×0 or VOID', async ({ page, request }) => {
  const [first, second] = await publicSkills(request);
  // Record what the PNG draws.
  await page.addInitScript(() => {
    const drawn: string[] = [];
    Object.assign(window, { drawn });
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      drawn.push(text);
      fillText.call(this, text, x, y, maxWidth);
    };
  });
  const hash = encodeReceipt({
    v: 1,
    w: 30,
    i: 3,
    e: 2,
    u: 1,
    t: 40,
    a: 'fresh',
    // Flags: 3 = used and eligible, 1 = used but too new to be eligible, 2 = eligible and unused.
    s: [
      [first.fp8, 0, 3],
      [second.fp8, 0, 1],
      [UNKNOWN[0], 0, 2],
    ],
  });
  await page.goto(`/r/#${hash}`);

  const items = page.locator('#receipt .receipt-item');
  await expect(items).toHaveCount(3);
  for (const used of [items.nth(0), items.nth(1)]) {
    await expect(used).toContainText('✓');
    await expect(used).toContainText('×—');
    await expect(used).not.toContainText('×0');
    await expect(used).not.toContainText('VOID');
  }
  await expect(items.nth(2)).toContainText('×0');
  await expect(items.nth(2)).toContainText('VOID');
  await expect(page.locator('#receipt .receipt-totals div').nth(1)).toHaveText('ITEMS USED1');

  await page.getByText('Receipt as a table').click();
  await expect(page.getByRole('row', { name: `${first.name} not counted used` })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PNG' }).click();
  await download;
  const drawn = await page.evaluate(() => (window as unknown as { drawn: string[] }).drawn);
  expect(drawn.filter((text) => text === '×—')).toHaveLength(2);
  expect(drawn.filter((text) => text === '×0')).toHaveLength(1);
  expect(drawn.filter((text) => text === '✓')).toHaveLength(2);
  expect(drawn.filter((text) => text === 'VOID')).toHaveLength(1);
});

test('share links carry integers only', async ({ page, request, browserName, context }) => {
  const [first, second] = await publicSkills(request);
  await page.goto(`/r/#${fragment(first.fp8, second.fp8)}`);
  await expect(page.locator('#receipt')).toContainText(first.name);
  const share = `${await siteOrigin(page)}/c/hoarder/r2/?i=34&e=28&u=6&t=2100&f=137`;

  const x = new URL((await page.getByRole('link', { name: 'Post on X' }).getAttribute('href')) ?? '');
  expect(x.origin).toBe('https://x.com');
  expect(x.searchParams.get('url')).toBe(share);
  expect(x.searchParams.get('text')).toContain('I have 34 Claude Code skills installed. I used 6 of them');
  expect(x.searchParams.get('text')).toContain('"The Skill Hoarder"');
  expect(x.href).not.toContain(first.name);

  await page.getByLabel('Post text').fill('my own words');
  for (const [link, host] of [
    ['Post on X', 'x.com'],
    ['LinkedIn', 'www.linkedin.com'],
    ['Bluesky', 'bsky.app'],
  ] as const) {
    const href = new URL((await page.getByRole('link', { name: link }).getAttribute('href')) ?? '');
    expect(href.hostname).toBe(host);
    if (link !== 'LinkedIn') expect(href.searchParams.get('text')).toContain('my own words');
  }

  if (browserName === 'chromium') {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Copy link' }).click();
    await expect(page.locator('#action-status')).toHaveText('Link copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(share);
    await page.getByRole('button', { name: 'Copy image' }).click();
    await expect(page.locator('#action-status')).toHaveText('Image copied.');
  } else {
    await page.getByRole('button', { name: 'Copy link' }).click();
    await expect(page.locator('#action-status')).toContainText(/Link copied|Copy this link/);
  }
});

test('buttons work from the keyboard and the PNG is 2×', async ({ page, request, browserName }) => {
  const [first, second] = await publicSkills(request);
  await page.goto(`/r/#${fragment(first.fp8, second.fp8)}`);
  await expect(page.locator('#receipt')).toContainText(first.name);

  // Safari on macOS only tabs to links with Option.
  const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
  await page.getByLabel('Show public skill names on the image').focus();
  const order = [
    page.getByRole('button', { name: 'Download PNG' }),
    page.getByRole('button', { name: 'Copy image' }),
    page.getByLabel('Post text'),
    page.getByRole('link', { name: 'Post on X' }),
    page.getByRole('link', { name: 'LinkedIn' }),
    page.getByRole('link', { name: 'Bluesky' }),
    page.getByRole('button', { name: 'Copy link' }),
  ];
  for (const target of order) {
    await page.keyboard.press(tab);
    await expect(target).toBeFocused();
  }

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PNG' }).focus();
  await page.keyboard.press('Enter');
  const file = await download;
  expect(file.suggestedFilename()).toBe('keeprate-receipt.png');
  const bytes = readFileSync(await file.path());
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  expect(bytes.readUInt32BE(16)).toBe(960);
  await expect(page.locator('#action-status')).toHaveText('PNG downloaded.');
});

const packed = (text: string) => `1.${base64UrlEncode(deflateRaw(utf8Encode(text)))}`;
const BROKEN: [string, string][] = [
  ['nothing', ''],
  ['garbage', 'hello%20world'],
  ['bad base64', '1.!!!!'],
  ['not deflate', '1.AAAAAAAA'],
  ['not JSON', packed('not json')],
  ['wrong types', packed('{"v":1,"w":30,"i":"<img src=x onerror=alert(1)>","s":[]}')],
  ['unknown key', packed('{"v":1,"w":30,"i":1,"e":1,"u":1,"t":1,"a":"fresh","s":[],"x":1}')],
  ['zip bomb', packed(' '.repeat(3_000_000))],
  ['oversize', `1.${'A'.repeat(200_000)}`],
];

for (const [name, hash] of BROKEN) {
  test(`broken link (${name}) shows a friendly message`, async ({ page }) => {
    await page.goto(`/r/#${hash}`);
    await expect(page.getByRole('heading', { name: 'No receipt here' })).toBeVisible();
    await expect(page.locator('#result')).toBeHidden();
  });
}

test('a newer version is reported, and hashchange re-renders', async ({ page }) => {
  await page.goto('/r/#2.AAAA');
  await expect(page.locator('#problem-text')).toContainText('newer version');
  await expectAccessible(page);
  await page.evaluate(
    (hash) => {
      location.hash = hash;
    },
    fragment(UNKNOWN[0], UNKNOWN[1]),
  );
  await expect(page.locator('#receipt .receipt-item')).toHaveCount(4);
  await expect(page.locator('#problem')).toBeHidden();
});

test('hostile names in a shard are shown as text', async ({ page }) => {
  const fp8 = 'aa00000000000001';
  await page.route('**/data/v1/names/aa.json', (route) => route.fulfill({ json: { [fp8]: HOSTILE_NAME } }));
  await page.goto(`/r/#${fragment(fp8, UNKNOWN[0])}`);
  await expect(page.locator('#receipt .ri-name').first()).toHaveText(HOSTILE_NAME.slice(0, 64));
  await expect(page.locator(INJECTED)).toHaveCount(0);
});
