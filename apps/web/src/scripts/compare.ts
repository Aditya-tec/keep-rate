// The comparison form of a share page. No request is made; every value is inserted as text.
import { isArchetypeKey, isBand, type ShareNumbers } from '@keeprate/protocol';
import { copyText } from '../lib/clipboard';
import { compareUrl, type Entry, fromFields, fromReceiptLink, parseVersus, setupView } from '../lib/compare';
import { byId, el } from '../lib/dom';

const input = (id: string) => byId<HTMLInputElement>(id);

function card(title: string, numbers: ShareNumbers): HTMLElement {
  const view = setupView(numbers);
  return el(
    'li',
    { class: 'card' },
    el('h3', {}, title),
    el('p', { class: 'big' }, view.keep),
    el('p', {}, `keep rate · ${view.archetype}`),
    el('dl', {}, ...view.rows.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)])),
  );
}

function read(): Entry {
  const link = input('cmp-link').value;
  if (link.trim() !== '') return fromReceiptLink(link);
  const ids = ['cmp-installed', 'cmp-used', 'cmp-eligible', 'cmp-tokens'];
  // A number field with text in it reports an empty value: that is not the same as left empty.
  const [installed = '', used = '', eligible = '', tokens = ''] = ids.map((id) =>
    input(id).validity.badInput ? 'x' : input(id).value,
  );
  return fromFields({ installed, used, eligible, tokens });
}

/** `first` are the numbers this page was opened with. */
export function initCompare(first: ShareNumbers, versus: string | null): void {
  const section = byId('compare');
  const { site = location.origin, archetype, band } = section.dataset;
  if (!isArchetypeKey(archetype) || !isBand(band)) return;
  const result = byId('compare-result');
  const error = byId('compare-error');

  const show = (second: ShareNumbers, title: string) => {
    byId('compare-cards').replaceChildren(card('This setup', first), card(title, second));
    byId('compare-line').textContent =
      `Keep rate: ${setupView(first).keep} for this setup, ${setupView(second).keep} for ${title.toLowerCase()}.`;
    input('compare-link').value = compareUrl(site, { key: archetype, band }, first, second);
    byId('compare-copied').textContent = '';
    result.hidden = false;
  };

  byId('compare-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const entry = read();
    error.textContent = entry.ok ? '' : entry.message;
    if (entry.ok) show(entry.numbers, 'Your setup');
    else result.hidden = true;
  });
  byId('compare-copy').addEventListener('click', async () => {
    const link = input('compare-link');
    const copied = await copyText(link.value);
    if (!copied) link.select();
    byId('compare-copied').textContent = copied ? 'Copied' : 'Copy failed. Copy the selected link yourself.';
  });

  section.hidden = false;
  const shared = parseVersus(versus);
  if (shared) show(shared, 'The compared setup');
}
