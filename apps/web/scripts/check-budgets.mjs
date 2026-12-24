// node scripts/check-budgets.mjs [dist]  Fails when a page is over its JavaScript or request budget.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBudgets } from './lib/budgets.mjs';

const dist = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)));
const { groups, errors } = checkBudgets(dist);
console.log('page            pages  JS bytes (max)  budget  requests');
for (const g of groups) {
  console.log(
    `${g.label.padEnd(16)}${String(g.pages).padStart(5)}${String(g.bytes).padStart(16)}` +
      `${String(g.maxBytes).padStart(8)}${String(g.requests).padStart(10)}` +
      (g.maxRequests === undefined ? '' : ` / ${g.maxRequests}`),
  );
}
for (const error of errors.slice(0, 30)) console.error(`error: ${error}`);
if (errors.length > 30) console.error(`... ${errors.length - 30} more`);
process.exitCode = errors.length > 0 ? 1 : 0;
