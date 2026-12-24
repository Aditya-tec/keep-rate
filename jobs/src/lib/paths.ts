import { fileURLToPath } from 'node:url';

/** Absolute directory of the jobs package (`<repo>/jobs/`, with a trailing separator). */
export const JOBS_DIR = fileURLToPath(new URL('../../', import.meta.url));
/** Absolute directory of the repository root, with a trailing separator. */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
