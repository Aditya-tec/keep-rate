// The /r/ page (spec 4.9, 9.2). Everything from the fragment and the data files is rendered as text.
import {
  ARCHETYPES,
  decodeReceipt,
  namesShardPath,
  type Receipt,
  sanitizeName,
  sha256Sync,
  shareUrl,
  utf8Encode,
} from '@keeprate/protocol';
import { defaultShareText } from '../copy';
import { copyText } from '../lib/clipboard';
import { byId, el, getJson, isRecord, svg } from '../lib/dom';
import { isBins, percentileBelow } from '../lib/percentile';
import {
  BARCODE_WIDTH,
  barcodeBars,
  HIDDEN_NAME,
  MARK_TEXT,
  MARKS,
  PRIVATE_NAME,
  type ReceiptView,
  receiptView,
  sharePair,
  usesMark,
  usesText,
  type ViewItem,
} from '../lib/receipt-view';
import { receiptImage } from './receipt-canvas';

const status = byId('status');
const problem = byId('problem');
const result = byId('result');
const card = byId('receipt');
const showNames = byId<HTMLInputElement>('show-names');
const shareText = byId<HTMLTextAreaElement>('share-text');
const actionStatus = byId('action-status');
const site = result.dataset.site ?? location.origin;

interface State {
  view: ReceiptView;
  hash: Uint8Array;
  url: string;
}

let state: State | undefined;
let generation = 0;

const PROBLEMS: Record<string, string> = {
  empty:
    'This address has no receipt in it. A receipt link looks like /r/#1.… and is printed by the KeepRate CLI.',
  version: 'This receipt was made by a newer version of KeepRate. Reload the page, or run the CLI again.',
  invalid: 'This receipt link is damaged or incomplete. Copy the whole link, or run the CLI again.',
};

/** fp8 to public name, from the few shards the receipt needs. */
async function publicNames(receipt: Receipt): Promise<Map<string, string>> {
  const paths = [...new Set(receipt.s.map(([fp8]) => namesShardPath(fp8)))];
  const shards = new Map(
    await Promise.all(paths.map(async (path) => [path, await getJson(`/data/v1/${path}`)] as const)),
  );
  const names = new Map<string, string>();
  for (const [fp8] of receipt.s) {
    const shard = shards.get(namesShardPath(fp8));
    const name = isRecord(shard) && Object.hasOwn(shard, fp8) ? shard[fp8] : undefined;
    if (typeof name === 'string') names.set(fp8, sanitizeName(name));
  }
  return names;
}

const displayName = (item: ViewItem): string =>
  item.isPrivate ? PRIVATE_NAME : showNames.checked ? item.name : HIDDEN_NAME;

function rule(): HTMLElement {
  return el('hr', { class: 'receipt-rule' });
}

function barcode(hash: Uint8Array): SVGElement {
  return svg(
    'svg',
    {
      class: 'barcode',
      viewBox: `0 0 ${BARCODE_WIDTH} 40`,
      preserveAspectRatio: 'none',
      'aria-hidden': 'true',
    },
    ...barcodeBars(hash).map((bar) =>
      svg('rect', { x: String(bar.x), y: '0', width: String(bar.w), height: '40' }),
    ),
  );
}

function renderCard({ view, hash }: State): void {
  const items = view.items.map((item) =>
    el(
      'li',
      { class: 'receipt-item' },
      el('span', { class: 'ri-name' }, displayName(item)),
      el('span', {}, usesMark(item)),
      el(
        'span',
        { class: `ri-mark mark-${item.state}` },
        el('span', { 'aria-hidden': 'true' }, MARKS[item.state]),
        el('span', { class: 'sr-only' }, MARK_TEXT[item.state]),
      ),
    ),
  );
  const totals = view.totals.map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, value)));
  card.replaceChildren(
    el('p', { class: 'receipt-title' }, 'KEEPRATE · SKILL RECEIPT'),
    el('p', { class: 'receipt-sub' }, `~/.claude · last ${view.window} days`),
    rule(),
    el('ul', { 'aria-label': 'Skills' }, ...items),
    ...(view.more > 0 ? [el('p', { class: 'receipt-more' }, `+ ${view.more} more skills`)] : []),
    rule(),
    el('dl', { class: 'receipt-totals' }, ...totals),
    rule(),
    el('p', {}, view.footerLine),
    barcode(hash),
    el('p', { class: 'receipt-foot' }, `${view.host} · npx keeprate-cli`),
  );
}

function renderTable({ view }: State): void {
  const header = (...labels: string[]) =>
    el('thead', {}, el('tr', {}, ...labels.map((label) => el('th', { scope: 'col' }, label))));
  const row = (head: string, ...cells: string[]) =>
    el('tr', {}, el('th', { scope: 'row' }, head), ...cells.map((cell) => el('td', {}, cell)));
  byId('table').replaceChildren(
    el(
      'table',
      {},
      el('caption', {}, `Skills on this receipt, last ${view.window} days`),
      header('Skill', 'Uses', 'Status'),
      el(
        'tbody',
        {},
        ...view.items.map((item) => row(displayName(item), usesText(item), MARK_TEXT[item.state])),
      ),
    ),
    el(
      'table',
      {},
      el('caption', {}, 'Totals'),
      header('Measure', 'Value'),
      el('tbody', {}, ...view.totals.map(([label, value]) => row(label, value))),
    ),
  );
}

async function renderPercentile(receipt: Receipt, run: number): Promise<void> {
  const target = byId('percentile');
  target.textContent = '';
  const data = await getJson('/data/v1/distribution.json');
  if (run !== generation || !isRecord(data) || data.ready !== true) return;
  const sentences: string[] = [];
  if (receipt.e >= 3 && isBins(data.keepRatio)) {
    const below = percentileBelow(data.keepRatio, Math.round((receipt.u / receipt.e) * 100));
    if (below !== undefined)
      sentences.push(`Your keep rate is higher than about ${below}% of shared setups.`);
  }
  if (isBins(data.installed)) {
    const below = percentileBelow(data.installed, receipt.i);
    if (below !== undefined) sentences.push(`You have more skills installed than about ${below}% of them.`);
  }
  target.textContent = sentences.join(' ');
}

function updateLinks(): void {
  if (!state) return;
  const text = shareText.value;
  const x = new URLSearchParams({ text, url: state.url });
  byId<HTMLAnchorElement>('post-x').href = `https://x.com/intent/tweet?${x}`;
  const linkedIn = new URLSearchParams({ url: state.url });
  byId<HTMLAnchorElement>('post-linkedin').href =
    `https://www.linkedin.com/sharing/share-offsite/?${linkedIn}`;
  const bluesky = new URLSearchParams({ text: `${text}\n${state.url}` });
  byId<HTMLAnchorElement>('post-bluesky').href = `https://bsky.app/intent/compose?${bluesky}`;
}

function showProblem(kind: string): void {
  state = undefined;
  status.textContent = '';
  result.hidden = true;
  problem.hidden = false;
  byId('problem-text').textContent = PROBLEMS[kind] ?? '';
}

async function render(): Promise<void> {
  const run = ++generation;
  actionStatus.textContent = '';
  if (location.hash.length <= 1) return showProblem('empty');
  const decoded = decodeReceipt(location.hash);
  if (!decoded.ok) return showProblem(decoded.reason === 'version' ? 'version' : 'invalid');
  const receipt = decoded.value;
  status.textContent = 'Reading your receipt…';
  const names = await publicNames(receipt);
  if (run !== generation) return;

  const items = receipt.s.map(([fp8, uses, flags]): ViewItem => {
    const name = names.get(fp8);
    return {
      name: name ?? '',
      uses,
      state: flags & 1 ? 'kept' : flags & 2 ? 'void' : 'new',
      isPrivate: name === undefined,
    };
  });
  const view = receiptView({ ...receipt, items }, new URL(site).host);
  const pair = sharePair(receipt);
  const url = shareUrl(site, pair.key, pair.band, receipt);
  state = { view, hash: sha256Sync(utf8Encode(location.hash.slice(1))), url };

  problem.hidden = true;
  result.hidden = false;
  renderCard(state);
  renderTable(state);
  shareText.value = defaultShareText({ ...receipt, archetype: ARCHETYPES[receipt.a] });
  updateLinks();
  status.textContent = '';
  await renderPercentile(receipt, run);
}

function canvas(): HTMLCanvasElement | undefined {
  return state && receiptImage(state.view, state.hash, displayName);
}

const pngBlob = (image: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) =>
    image.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no image'))), 'image/png'),
  );

byId('download').addEventListener('click', async () => {
  const image = canvas();
  if (!image) return;
  try {
    const url = URL.createObjectURL(await pngBlob(image));
    const link = el('a', { href: url, download: 'keeprate-receipt.png' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    actionStatus.textContent = 'PNG downloaded.';
  } catch {
    actionStatus.textContent = 'This browser could not create the image.';
  }
});

byId('copy-image').addEventListener('click', async () => {
  const image = canvas();
  if (!image) return;
  try {
    // The blob promise is passed straight in: Safari requires the write to start inside the click.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(image) })]);
    actionStatus.textContent = 'Image copied.';
  } catch {
    actionStatus.textContent = 'This browser cannot copy images. Use Download PNG instead.';
  }
});

byId('copy-link').addEventListener('click', async () => {
  if (!state) return;
  actionStatus.textContent = (await copyText(state.url)) ? 'Link copied.' : `Copy this link: ${state.url}`;
});

showNames.addEventListener('change', () => {
  if (!state) return;
  renderCard(state);
  renderTable(state);
});
shareText.addEventListener('input', updateLinks);
window.addEventListener('hashchange', () => void render());
void render();
