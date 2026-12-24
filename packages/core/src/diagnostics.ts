// Spec 5.6: every failure becomes a diagnostic. Codes match the testkit doctor codes plus our own.
import { errorCode } from './fs';
import { type Diagnostic, hide } from './types';

export type DiagnosticCode =
  | 'broken-symlink'
  | 'claude-json-too-large'
  | 'claude-json-unreadable'
  | 'duplicate-invoke-name'
  | 'file-busy'
  | 'line-too-long'
  | 'lock-unreadable'
  | 'malformed-line'
  | 'permission-denied'
  | 'plugin-metadata-unreadable'
  | 'read-error'
  | 'settings-unreadable'
  | 'skill-cap-reached'
  | 'skill-link-outside'
  | 'symlink-loop'
  | 'truncated-line';

const MAX_PATHS = 20;

export class Diagnostics {
  private readonly byCode = new Map<DiagnosticCode, { count: number; paths: Set<string> }>();

  add(code: DiagnosticCode, path?: string, count = 1): void {
    let entry = this.byCode.get(code);
    if (!entry) {
      entry = { count: 0, paths: new Set() };
      this.byCode.set(code, entry);
    }
    entry.count += count;
    if (path !== undefined) entry.paths.add(path);
  }

  /** Records a file-system failure. A missing file is normal and records nothing. */
  fromError(error: unknown, path: string): void {
    switch (errorCode(error)) {
      case 'ENOENT':
      case 'ENOTDIR':
        return;
      case 'ELOOP':
        this.add('symlink-loop', path);
        return;
      case 'EACCES':
      case 'EPERM':
        this.add('permission-denied', path);
        return;
      case 'EBUSY':
        this.add('file-busy', path);
        return;
      default:
        this.add('read-error', path);
    }
  }

  list(): Diagnostic[] {
    return [...this.byCode]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([code, { count, paths }]) =>
        hide({ code, count }, 'paths', [...paths].sort().slice(0, MAX_PATHS)),
      );
  }
}
