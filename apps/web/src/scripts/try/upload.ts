// Which of the picked files core may see, and where they go in the made-up home. Everything else stays in the
// browser's file list and is never opened.
import { AGENTS_DIR, CONFIG_DIR, HOME, type VirtualFile } from './fs-browser';

/** A file from a folder input. `relativePath` starts with the name of the chosen folder. */
export interface PickedEntry {
  relativePath: string;
  file: File;
}

export interface Picks {
  claude: readonly PickedEntry[];
  claudeJson?: File | undefined;
  lock?: File | undefined;
  agents?: readonly PickedEntry[] | undefined;
}

export interface UploadPlan {
  files: VirtualFile[];
  /** `skills/<name>` entries the browser shows as empty files because they are links (Safari). */
  linkMarkers: string[];
  /** Skills found in the chosen ~/.agents folder, by folder name. */
  agentSkills: [name: string, file: VirtualFile][];
}

export type PlanProblem = 'empty' | 'parent-folder' | 'not-claude';
export type PlanResult = { ok: true; plan: UploadPlan } | { ok: false; problem: PlanProblem };

/** A real skills.sh lock file is a few KB. A larger file is not read at all. */
export const MAX_LOCK_BYTES = 1024 * 1024;
/** Core reads at most 2,000 skills, and no file system has a longer folder name. */
export const MAX_LOCK_NAMES = 5000;
const MAX_NAME_CHARS = 255;

/** Relative to the .claude folder: the files core reads (spec 5.1). */
const WANTED = [
  /^skills\/(?:synced\/[^/]+\/(?:[^/]+\/)?|[^/]+\/)SKILL\.md$/,
  /^plugins\/(?:installed_plugins|known_marketplaces)\.json$/,
  /^plugins\/(?:cache|marketplaces)\/(?:[^/]+\/)*(?:SKILL\.md|\.orphaned_at|\.claude-plugin\/plugin\.json)$/,
  /^projects\/[^/]+\/(?:[^/]+\/subagents\/)?[^/]+\.jsonl$/,
  /^settings\.json$/,
  /^\.claude\.json$/,
];
const LINK_MARKER = /^skills\/([^/.][^/]*)$/;
const CLAUDE_MARKS = /^(?:skills\/|plugins\/|projects\/|settings\.json$)/;

const virtual = (path: string, file: File): VirtualFile => ({ path, file, mtimeMs: file.lastModified });
/** The path below the chosen folder. */
const inside = (path: string): string => path.slice(path.indexOf('/') + 1);

export function planUpload(picks: Picks): PlanResult {
  if (picks.claude.length === 0) return { ok: false, problem: 'empty' };
  const entries = picks.claude.map(({ relativePath, file }) => ({ path: inside(relativePath), file }));
  if (!entries.some(({ path }) => CLAUDE_MARKS.test(path))) {
    const parent = entries.some(({ path }) => path.startsWith('.claude/'));
    return { ok: false, problem: parent ? 'parent-folder' : 'not-claude' };
  }

  const files: VirtualFile[] = [];
  const linkMarkers: string[] = [];
  for (const { path, file } of entries) {
    const marker = LINK_MARKER.exec(path);
    if (marker && file.size === 0) linkMarkers.push(marker[1] as string);
    else if (!path.includes('/node_modules/') && WANTED.some((pattern) => pattern.test(path))) {
      files.push(virtual(`${CONFIG_DIR}/${path}`, file));
    }
  }
  // Added first wins in the file system, so an explicitly chosen file goes before one found in a folder.
  if (picks.claudeJson) files.unshift(virtual(`${HOME}/.claude.json`, picks.claudeJson));
  const lockPath = `${AGENTS_DIR}/.skill-lock.json`;
  if (picks.lock && picks.lock.size <= MAX_LOCK_BYTES) files.unshift(virtual(lockPath, picks.lock));

  const agentSkills: [string, VirtualFile][] = [];
  const agents = picks.agents ?? [];
  // Either ~/.agents (with a skills/ folder) or ~/.agents/skills itself may be chosen.
  const rooted = agents.map(({ relativePath, file }) => ({ path: inside(relativePath), file }));
  const hasSkillsFolder = rooted.some(({ path }) => path.startsWith('skills/'));
  for (const { path, file } of rooted) {
    if (path === '.skill-lock.json' && !picks.lock && file.size <= MAX_LOCK_BYTES) {
      files.push(virtual(lockPath, file));
    }
    const found = (hasSkillsFolder ? /^skills\/([^/]+)\/SKILL\.md$/ : /^([^/]+)\/SKILL\.md$/).exec(path);
    const name = found?.[1];
    // A "\" is legal in a folder name outside Windows, and would read as a path further on.
    if (name !== undefined && !name.includes('\\') && name !== '.' && name !== '..') {
      agentSkills.push([name, virtual(`${AGENTS_DIR}/skills/${name}/SKILL.md`, file)]);
    }
  }
  return { ok: true, plan: { files, linkMarkers, agentSkills } };
}

/** The skill names in a skills.sh lock file, or null when it cannot be read as one. */
export function lockSkillNames(text: string): string[] | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
  const skills = (doc as { skills?: unknown } | null)?.skills;
  if (typeof skills !== 'object' || skills === null) return null;
  const names = Array.isArray(skills)
    ? skills.flatMap((item: unknown) => {
        const name = (item as { name?: unknown } | null)?.name;
        return typeof name === 'string' ? [name] : [];
      })
    : Object.keys(skills);
  return names.filter((name) => name.length <= MAX_NAME_CHARS).slice(0, MAX_LOCK_NAMES);
}

export interface Linked {
  files: VirtualFile[];
  /** Folders of the skills taken from ~/.agents because the .claude folder lacked them. */
  added: string[];
  /** Nothing showed which skills are linked into Claude Code, so those in `added` are taken to be. */
  assumed: boolean;
  /** Skills that look installed (link or lock entry) but were not found in either folder. */
  missing: number;
}

/**
 * Browsers do not follow links (Chrome skips them), and skills.sh installs skills as links into
 * ~/.claude/skills. A skill from the ~/.agents folder stands in for a missing one: the ones Safari marks as
 * links, else the ones in the lock file, else (no lock file) every one. Except for Safari's marks, a skill
 * that skills.sh linked only for another tool is counted too; the page marks them so that this can be seen.
 * Linear in the number of names: a lock file is chosen by the user, but written by anyone.
 */
export function linkSkills(plan: UploadPlan, lockNames: readonly string[] | null): Linked {
  const prefix = `${CONFIG_DIR}/skills/`;
  const present = new Set<string>();
  for (const { path } of plan.files) {
    if (path.startsWith(prefix)) present.add(path.slice(prefix.length).split('/')[0] as string);
  }
  const agents = new Map(plan.agentSkills);
  const locked = new Set(lockNames);
  // An empty file that nothing else knows of is more likely a stray file than a link.
  const marked = plan.linkMarkers.filter((name) => agents.has(name) || locked.has(name));
  const assumed = marked.length === 0;
  const expected = new Set(assumed ? (lockNames ?? agents.keys()) : marked);

  const files = [...plan.files];
  const added: string[] = [];
  let missing = 0;
  for (const name of new Set([...expected, ...plan.linkMarkers])) {
    if (present.has(name)) continue;
    const skill = expected.has(name) ? agents.get(name) : undefined;
    if (skill) {
      files.push({ ...skill, path: `${prefix}${name}/SKILL.md`, unconfirmed: assumed });
      added.push(name);
    } else {
      missing++;
    }
  }
  return { files, added, assumed, missing };
}
