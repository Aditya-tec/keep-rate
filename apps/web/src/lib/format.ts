// Pure formatting and validation helpers shared by build-time pages and browser scripts.

export const formatInt = (value: number): string => Math.round(value).toLocaleString('en-US');

/** Ratio 0..1 to "62%". */
export const formatPercent = (ratio: number): string => `${Math.round(ratio * 100)}%`;

/** "14:05 UTC", or "unknown time" for an unparseable date. */
export function formatUtcTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'unknown time' : `${date.toISOString().slice(11, 16)} UTC`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'unknown date' : date.toISOString().slice(0, 10);
}

const SEGMENT = /^[a-z0-9._-]+$/;

/** `<owner>/<repo>/<name>-<hex>`: safe to use in a same-origin path. */
export function isSafeSlug(slug: unknown): slug is string {
  if (typeof slug !== 'string') return false;
  const parts = slug.split('/');
  return parts.length === 3 && parts.every((part) => SEGMENT.test(part) && part !== '.' && part !== '..');
}

const OWNER_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** GitHub link for a catalog skill, or undefined when repo/path look wrong. */
export function repoUrl(repo: string, path = ''): string | undefined {
  if (!OWNER_REPO.test(repo) || /\/\.\.?$/.test(repo)) return undefined;
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.includes('..')) return undefined;
  const tail = parts.length > 0 ? `/tree/HEAD/${parts.map(encodeURIComponent).join('/')}` : '';
  return `https://github.com/${repo}${tail}`;
}

/**
 * `npx skills add` snippet. The values come from third-party repositories and end up in a terminal, so it is
 * only offered when both contain no shell metacharacters.
 */
export function installSnippet(repo: string, path: string): string | undefined {
  if (!repoUrl(repo)) return undefined;
  const folder = path
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .pop();
  if (folder === undefined) return `npx skills add ${repo}`;
  return /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(folder)
    ? `npx skills add ${repo} --skill ${folder}`
    : undefined;
}

export const badgeMarkdown = (site: string, slug: string): string =>
  `![keep rate](${site.replace(/\/+$/, '')}/badge/${slug}.svg)`;
