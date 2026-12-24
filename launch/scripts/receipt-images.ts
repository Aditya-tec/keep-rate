// Renders the 1080x1350 receipt sample images in launch/images/ from the fictional demo home, by
// screenshotting the real /r/ page (the built site) in headless Chromium.
//
//   pnpm exec tsx launch/scripts/receipt-images.ts
//
// Build the site first (launch/README.md, "Regenerate"). The page is served from launch/.preview on
// 127.0.0.1; the script fails if the page requests anything else.

import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { encodeReceipt, RECEIPT_FLAGS, type Receipt } from '../../packages/protocol/src/index';
import { buildDemo, PREVIEW_DIR, preparePreview, REPO } from './demo-receipt';

const IMAGES = path.join(REPO, 'launch', 'images');
/** 540x675 CSS pixels at 2x gives a 1080x1350 PNG (4:5, the tallest ratio feeds show uncropped). */
const VIEW = { width: 540, height: 675 };
/** How many unused skills the feed images list; the page prints "+ N more skills" for the rest. */
const FEED_UNUSED = 8;
const CAPTION = 'Sample receipt · fictional demo skills';

// The little of Playwright used here. It is a dependency of apps/web, so launch/ cannot import its types.
interface Page {
  on(event: 'console', listener: (message: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', listener: (error: Error) => void): void;
  on(event: 'request', listener: (request: { url(): string }) => void): void;
  goto(url: string, options: { waitUntil: 'networkidle' }): Promise<unknown>;
  locator(selector: string): {
    waitFor(): Promise<void>;
    uncheck(): Promise<void>;
    innerText(): Promise<string>;
  };
  evaluate<A>(run: (argument: A) => void, argument: A): Promise<void>;
  addStyleTag(tag: { content: string }): Promise<unknown>;
  screenshot(options: { path: string }): Promise<unknown>;
}

interface Browser {
  newContext(options: object): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}

interface Shot {
  file: string;
  receipt: Receipt;
  showNames: boolean;
}

/** Fewer unused rows, so the text stays readable in a phone feed. The totals are unchanged. */
function forFeed(receipt: Receipt): Receipt {
  const used = receipt.s.filter(([, , flags]) => flags & RECEIPT_FLAGS.used);
  const unused = receipt.s.filter(([, , flags]) => !(flags & RECEIPT_FLAGS.used));
  return { ...receipt, s: [...used, ...unused.slice(0, FEED_UNUSED)] };
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port')),
      );
    });
  });

async function serve(port: number): Promise<() => void> {
  const script = path.join(REPO, 'apps', 'web', 'scripts', 'serve.mjs');
  const server = spawn(process.execPath, [script, '--dir', PREVIEW_DIR, '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout.once('data', () => resolve());
    server.once('exit', (code) => reject(new Error(`preview server exited with ${code}`)));
  });
  return () => void server.kill();
}

async function shoot(browser: Browser, origin: string, shot: Shot): Promise<void> {
  // bypassCSP only so the framing stylesheet below can be injected; the page's own code is unchanged.
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2, bypassCSP: true });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('request', (request) => {
    if (!request.url().startsWith(`${origin}/`)) problems.push(`request to ${request.url()}`);
  });

  await page.goto(`${origin}/r/#${encodeReceipt(shot.receipt)}`, { waitUntil: 'networkidle' });
  await page.locator('#receipt .receipt-title').waitFor();
  if (!shot.showNames) await page.locator('#show-names').uncheck();
  const text = await page.locator('#receipt').innerText();
  if (text.includes('frontend-polish') !== shot.showNames) throw new Error(`${shot.file}: wrong names`);

  // Frame: only the receipt card, centred, with a caption saying the data is made up.
  await page.evaluate((caption) => {
    const card = document.getElementById('receipt');
    const stage = document.createElement('div');
    stage.id = 'stage';
    const note = document.createElement('p');
    note.id = 'stage-caption';
    note.textContent = caption;
    stage.append(card as HTMLElement, note);
    document.body.replaceChildren(stage);
  }, CAPTION);
  await page.addStyleTag({
    content: `
      body { background: #121317; overflow: hidden; }
      #stage { width: ${VIEW.width}px; height: ${VIEW.height}px; display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 10px; }
      #stage .receipt { margin: 0; width: 416px; max-width: none; flex: none; }
      #stage-caption { margin: 0; color: #bbbcc6; font: 11px var(--mono); }
    `,
  });
  await page.evaluate((height) => {
    const card = document.getElementById('receipt') as HTMLElement;
    const room = height - 56; // margins plus the caption
    card.style.zoom = String(Math.min(1, room / card.getBoundingClientRect().height));
  }, VIEW.height);

  const file = path.join(IMAGES, shot.file);
  await page.screenshot({ path: file });
  await context.close();

  if (problems.length > 0) throw new Error(`${shot.file}: ${problems.join('; ')}`);
  const png = await readFile(file);
  const size = `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
  if (size !== '1080x1350') throw new Error(`${shot.file} is ${size}`);
  console.log(`launch/images/${shot.file} (${size}, ${Math.round(png.length / 1024)} KiB)`);
}

const demo = await buildDemo();
let stop: (() => void) | undefined;
let browser: Browser | undefined;
try {
  await preparePreview(demo);
  await mkdir(IMAGES, { recursive: true });
  const port = await freePort();
  stop = await serve(port);
  const { chromium } = createRequire(path.join(REPO, 'apps', 'web', 'package.json'))('@playwright/test') as {
    chromium: { launch(): Promise<Browser> };
  };
  browser = await chromium.launch();
  const feed = forFeed(demo.receipt);
  for (const shot of [
    { file: 'receipt-demo.png', receipt: feed, showNames: true },
    { file: 'receipt-demo-names-hidden.png', receipt: feed, showNames: false },
    { file: 'receipt-demo-full.png', receipt: demo.receipt, showNames: true },
  ]) {
    await shoot(browser, `http://127.0.0.1:${port}`, shot);
  }
} finally {
  await browser?.close();
  stop?.();
  await demo.home.cleanup();
}
