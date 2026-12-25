// Numbers on a share page come from the query: integers only, validated and clamped (spec 4.9).
import { parseShareQuery } from '@keeprate/protocol';
import { byId, el } from '../lib/dom';
import { formatInt, formatPercent } from '../lib/format';
import { initCompare } from './compare';

const query = new URLSearchParams(location.search);
const numbers = parseShareQuery(query);
if (numbers) {
  const { i, e, u, t, f } = numbers;
  const cards: [string, string][] = [
    [formatInt(i), 'skills installed'],
    [formatInt(u), 'used in the last 30 days'],
    [e > 0 ? formatPercent(u / e) : '—', 'keep rate'],
    [`≈${formatInt(t)}`, 'tokens per turn on unused skills'],
  ];
  byId('number-cards').replaceChildren(
    ...cards.map(([value, label]) =>
      el(
        'li',
        { class: 'card' },
        el('span', { class: 'stat-value' }, value),
        el('span', { class: 'muted' }, label),
      ),
    ),
  );
  if (f !== undefined) {
    byId('contributor').textContent = `${f <= 1000 ? 'Founding contributor' : 'Contributor'} #${f}`;
  }
  byId('numbers').hidden = false;
  initCompare(numbers, query.get('vs'));
}
