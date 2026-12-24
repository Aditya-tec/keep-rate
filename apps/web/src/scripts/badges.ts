// Client-side search over badges-index.json. Catalog strings are inserted as text only.
import { sanitizeName } from '@keeprate/protocol';
import { copyText } from '../lib/clipboard';
import { byId, el, getJson, isRecord } from '../lib/dom';
import { badgeMarkdown, isSafeSlug } from '../lib/format';

const MAX_RESULTS = 25;
const site = byId('badges').dataset.site ?? location.origin;
const query = byId<HTMLInputElement>('query');
const count = byId('count');
const results = byId('results');

interface Entry {
  slug: string;
  name: string;
  repo: string;
  search: string;
}

let entries: Entry[] | undefined;

function row(entry: Entry): HTMLLIElement {
  const markdown = badgeMarkdown(site, entry.slug);
  const copy = el(
    'button',
    { type: 'button', 'aria-label': `Copy badge Markdown for ${entry.name}` },
    'Copy',
  );
  copy.addEventListener('click', async () => {
    count.textContent = (await copyText(markdown)) ? `Copied the badge for ${entry.name}.` : 'Copy failed.';
  });
  return el(
    'li',
    {},
    el(
      'span',
      { class: 'meter-name' },
      el('strong', {}, entry.name),
      ' ',
      el('span', { class: 'muted small' }, entry.repo),
      el('br'),
      el('code', {}, markdown),
    ),
    copy,
  );
}

function search(): void {
  if (!entries) return;
  const needle = query.value.trim().toLowerCase();
  const found = needle === '' ? entries : entries.filter((entry) => entry.search.includes(needle));
  results.replaceChildren(...found.slice(0, MAX_RESULTS).map(row));
  const shown = found.length > MAX_RESULTS ? `, showing ${MAX_RESULTS}` : '';
  count.textContent = `${found.length} ${found.length === 1 ? 'badge' : 'badges'}${shown}.`;
}

async function load(): Promise<void> {
  const data = await getJson('/data/v1/badges-index.json');
  if (!Array.isArray(data)) {
    count.textContent = 'The badge list could not be loaded. Try again later.';
    return;
  }
  entries = data.flatMap((value) => {
    if (!isRecord(value) || !isSafeSlug(value.slug)) return [];
    if (typeof value.name !== 'string' || typeof value.repo !== 'string') return [];
    const name = sanitizeName(value.name);
    return [{ slug: value.slug, name, repo: value.repo, search: `${name} ${value.repo}`.toLowerCase() }];
  });
  search();
}

query.addEventListener('input', search);
void load();
