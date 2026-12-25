// Runs core over the picked files (spec 9.6). Used inside the Web Worker; it makes no network calls and has
// no DOM.
import {
  type Analysis,
  analyze,
  buildReceipt,
  buildSharePayload,
  matchCatalog,
  type PublicReport,
  toPublicReport,
} from '@keeprate/core';
import { type Catalog, canonicalPayloadJson, type Receipt, validatePayload } from '@keeprate/protocol';
import { AGENTS_DIR, BrowserFs, CONFIG_DIR, HOME, type VirtualFile } from './fs-browser';
import { linkSkills, lockSkillNames, MAX_LOCK_BYTES, type UploadPlan } from './upload';

export interface ScanSummary {
  /** Sanitised names and numbers only. */
  report: PublicReport;
  receipt: Receipt;
  /** How many skills were read from ~/.agents in place of the links browsers skip. */
  linkedAdded: number;
  /**
   * For each of report.skills: found only in ~/.agents, with nothing to show that Claude Code has it. Such a
   * skill is left out of what is shared unless the user says otherwise.
   */
  unconfirmed: boolean[];
  linkedMissing: number;
  unreadable: number;
  /** KeepRate itself is installed in Claude Code, so this computer may already have shared. */
  keeprateInstalled: boolean;
}

const LOCK_PATH = `${AGENTS_DIR}/.skill-lock.json`;

async function analyzeFiles(
  files: readonly VirtualFile[],
  now: number,
  onRead?: (filesRead: number) => void,
) {
  const fs = new BrowserFs(files, onRead);
  const analysis = await analyze({
    fs,
    now: new Date(now),
    env: {
      home: HOME,
      configDirs: [CONFIG_DIR],
      claudeJsonCandidates: [`${CONFIG_DIR}/.claude.json`, `${HOME}/.claude.json`],
      // Project skills live in project folders, which the page does not ask for.
      cwd: `${HOME}/no-project`,
      agentsLockCandidates: [LOCK_PATH],
      managedDirs: [],
    },
    windowDays: 30,
    allProjects: false,
  });
  return { analysis, fs };
}

/** For each row of the report, whether it is one of `some`. Rows that are alike cannot be told apart. */
function rowsOf(analysis: Analysis, report: PublicReport, some: Analysis['skills']): boolean[] {
  const left = toPublicReport({ ...analysis, skills: some }).skills.map((skill) => JSON.stringify(skill));
  return report.skills.map((skill) => {
    const at = left.indexOf(JSON.stringify(skill));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

export interface Scan {
  /** Everything, as the report shows it. */
  analysis: Analysis;
  summary: ScanSummary;
  /**
   * The analysis without the unconfirmed skills, as if they were in no folder, so that they change no total
   * and take no usage from another skill. `analysis` itself when there are none.
   */
  confirmed(): Promise<Analysis>;
}

export async function scanUpload(
  plan: UploadPlan,
  now: number,
  onRead?: (filesRead: number) => void,
): Promise<Scan> {
  const lock = plan.files.find((entry) => entry.path === LOCK_PATH);
  const lockNames = lock ? lockSkillNames(await lock.file.slice(0, MAX_LOCK_BYTES).text()) : null;
  const linked = linkSkills(plan, lockNames);
  const { analysis, fs } = await analyzeFiles(linked.files, now, onRead);

  // By which input the file came from, never by what its path looks like.
  const unconfirmed = analysis.skills.filter((skill) => fs.isUnconfirmed(skill.internal.realPath));
  const report = toPublicReport(analysis);

  let without: Promise<Analysis> | undefined;
  const readWithout = async () => {
    const again = await analyzeFiles(
      linked.files.filter((entry) => !entry.unconfirmed),
      now,
    );
    // A file that could be read for the report and no longer can would silently change the numbers.
    if ([...again.fs.unreadable].some((path) => !fs.unreadable.has(path)))
      throw new Error('the files changed');
    return again.analysis;
  };

  return {
    analysis,
    summary: {
      report,
      receipt: buildReceipt(analysis),
      linkedAdded: linked.added.length,
      unconfirmed: rowsOf(analysis, report, unconfirmed),
      linkedMissing: linked.missing,
      unreadable: fs.unreadable.size,
      keeprateInstalled: analysis.skills.some(
        (skill) => skill.plugin?.name === 'keeprate' || /^keeprate(?::|$)/i.test(skill.invokeName),
      ),
    },
    confirmed() {
      if (unconfirmed.length === 0) return Promise.resolve(analysis);
      without ??= readWithout();
      return without;
    },
  };
}

export interface SharePayload {
  /** The exact text that would be sent. */
  json: string;
  /** Spec Appendix A "Won't count yet". */
  wontCount: boolean;
}

export interface SharePayloads {
  /** Without the unconfirmed skills: what is sent unless the user adds them. */
  confirmed: SharePayload;
  /** With them; null when there are none. */
  all: SharePayload | null;
}

export async function sharePayloads(scan: Scan, catalog: Catalog, client: string): Promise<SharePayloads> {
  return {
    confirmed: sharePayload(await scan.confirmed(), catalog, client),
    all: scan.summary.unconfirmed.some(Boolean) ? sharePayload(scan.analysis, catalog, client) : null,
  };
}

export function sharePayload(analysis: Analysis, catalog: Catalog, client: string): SharePayload {
  const payload = buildSharePayload(analysis, matchCatalog(analysis, catalog), client);
  const checked = validatePayload(payload);
  if (!checked.ok) throw new Error(`built an invalid payload at ${checked.path}`);
  return { json: canonicalPayloadJson(payload), wontCount: payload.observed < 14 || payload.active < 5 };
}
