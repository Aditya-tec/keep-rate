// The /try/ page (spec 9.6): pick folders, have the worker read them, show the report. No step here uses the
// network; sharing (share-ui.ts) is the only part that does.
import { type KeyEnv, receiptUrl } from '@keeprate/protocol';
import { byId, el } from '../../lib/dom';
import { formatInt } from '../../lib/format';
import type { ScanSummary } from './analysis';
import { PLAN_PROBLEMS, SCAN_FAILED } from './copy';
import { renderReport } from './render-report';
import { startShareUi } from './share-ui';
import { type PickedEntry, planUpload } from './upload';
import { startWorker } from './worker-client';

const root = byId('try');
const form = byId<HTMLFormElement>('pick');
const run = byId<HTMLButtonElement>('run');
const stop = byId<HTMLButtonElement>('stop');
const claudeDir = byId<HTMLInputElement>('claude-dir');
const claudeJson = byId<HTMLInputElement>('claude-json');
const lockFile = byId<HTMLInputElement>('lock-file');
const agentsDir = byId<HTMLInputElement>('agents-dir');
const status = byId('status');
const problem = byId('problem');
const result = byId('result');

const env: KeyEnv = root.dataset.env === 'staging' ? 'staging' : 'production';
const worker = startWorker();
const share = startShareUi({ worker, api: root.dataset.api ?? '', env });

const picked = (input: HTMLInputElement): PickedEntry[] =>
  [...(input.files ?? [])].map((file) => ({ relativePath: file.webkitRelativePath || file.name, file }));

/** What the report cannot show by itself. */
function notes(summary: ScanSummary): string[] {
  const out: string[] = [];
  const many = (n: number) => (n === 1 ? '1 skill' : `${formatInt(n)} skills`);
  if (summary.linkedAdded > 0) {
    const unconfirmed = summary.unconfirmed.some(Boolean)
      ? ' They are marked in the lists and counted in this report, but left out of a shared snapshot unless you say they are installed in Claude Code.'
      : '';
    out.push(
      `${many(summary.linkedAdded)} came from your ~/.agents folder, because browsers do not follow the links skills.sh puts in ~/.claude/skills.${unconfirmed}`,
    );
  }
  if (summary.linkedMissing > 0) {
    out.push(
      `${many(summary.linkedMissing)} that skills.sh installed could not be read and are not counted. Browsers do not follow links: choose your ~/.agents folder too, or run npx keeprate-cli.`,
    );
  }
  if (summary.unreadable > 0) {
    out.push(
      `${formatInt(summary.unreadable)} files could not be read, probably because Claude Code changed them while the page was reading. For exact numbers, close Claude Code and choose the folders again.`,
    );
  }
  if (!summary.report.sources.skillUsage) {
    out.push('Without ~/.claude.json, usage comes from your transcripts only.');
  }
  return out;
}

function show(summary: ScanSummary, now: number): void {
  byId('notes').replaceChildren(...notes(summary).map((note) => el('p', {}, note)));
  byId('notes').hidden = byId('notes').childElementCount === 0;
  const unconfirmed = new Set(summary.report.skills.filter((_, i) => summary.unconfirmed[i]));
  byId('report').replaceChildren(...renderReport(summary.report, now, unconfirmed));
  byId<HTMLAnchorElement>('receipt-link').href = receiptUrl(location.origin, summary.receipt);
  share.show(summary);
  result.hidden = false;
  byId('report-title').focus();
}

/** How often reading was stopped: a scan that began before a stop reports nothing more. */
let stops = 0;

async function scan(): Promise<void> {
  problem.textContent = '';
  result.hidden = true;
  share.clear();
  const planned = planUpload({
    claude: picked(claudeDir),
    claudeJson: claudeJson.files?.[0],
    lock: lockFile.files?.[0],
    agents: picked(agentsDir),
  });
  if (!planned.ok) {
    status.textContent = '';
    problem.textContent = PLAN_PROBLEMS[planned.problem];
    return;
  }
  run.disabled = true;
  stop.hidden = false;
  const started = stops;
  status.textContent = 'Reading your files in this browser…';
  try {
    const now = Date.now();
    const { summary } = await worker.call({ type: 'scan', plan: planned.plan, now }, 'scan', (done) => {
      status.textContent = `Reading your files in this browser… ${formatInt(done)} read`;
    });
    if (stops !== started) return;
    show(summary, now);
    status.textContent = 'Report ready. Nothing was sent.';
  } catch {
    if (stops !== started) return;
    status.textContent = '';
    problem.textContent = SCAN_FAILED;
  } finally {
    if (stops === started) {
      run.disabled = false;
      stop.hidden = true;
    }
  }
}

stop.addEventListener('click', () => {
  stops++;
  worker.restart();
  status.textContent = 'Stopped. Nothing was sent.';
  stop.hidden = true;
  run.disabled = false;
  run.focus();
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void scan();
});

// Folder selection is not available on most phones.
if (!('webkitdirectory' in claudeDir)) byId('unsupported').hidden = false;
run.disabled = false;
