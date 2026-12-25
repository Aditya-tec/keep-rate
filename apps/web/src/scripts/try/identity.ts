// The browser's install secret (spec 4.6, 9.6), kept in localStorage. Only sharing creates it, only a
// confirmed delete removes it, and it is shown once, to be saved as the delete key.
import { generateSecret, parseSecret } from '@keeprate/protocol';

export const IDENTITY_KEY = 'keeprate.try.identity';
/** generatedAt of the newest signed data this browser accepted (ADR-023 rollback protection). */
export const NEWEST_KEY = 'keeprate.try.newest-data';
/** Counts the deletes asked for, so that a send in any tab that has not gone out yet is dropped. */
export const DELETIONS_KEY = 'keeprate.try.deletions';

export interface Identity {
  v: 1;
  secret: string;
  createdAt: string;
  contributor?: number;
  /** The user confirmed the delete key is saved, so it is never shown again. */
  keySaved?: boolean;
}

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** localStorage, or undefined where the browser refuses to keep anything. */
export function browserStore(): Store | undefined {
  try {
    const store = window.localStorage;
    store.setItem('keeprate.try.probe', '1');
    store.removeItem('keeprate.try.probe');
    return store;
  } catch {
    return undefined;
  }
}

export function isContributor(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 1_000_000_000;
}

export function readIdentity(store: Store): Identity | undefined {
  let value: Partial<Record<string, unknown>> | null;
  try {
    value = JSON.parse(store.getItem(IDENTITY_KEY) ?? 'null') as typeof value;
  } catch {
    return undefined;
  }
  if (value?.v !== 1 || !parseSecret(value.secret)) return undefined;
  const { secret, createdAt, contributor, keySaved } = value;
  return {
    v: 1,
    secret: secret as string,
    createdAt: typeof createdAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(createdAt) ? createdAt : '',
    ...(isContributor(contributor) ? { contributor } : {}),
    ...(keySaved === true ? { keySaved: true } : {}),
  };
}

export function newIdentity(now: Date, random = crypto.getRandomValues(new Uint8Array(32))): Identity {
  return { v: 1, secret: generateSecret(random), createdAt: now.toISOString() };
}

export const saveIdentity = (store: Store, identity: Identity): void =>
  store.setItem(IDENTITY_KEY, JSON.stringify(identity));

export const forgetIdentity = (store: Store): void => store.removeItem(IDENTITY_KEY);

export const deletionCount = (store: Store): number => Number(store.getItem(DELETIONS_KEY)) || 0;

export const countDeletion = (store: Store): void =>
  store.setItem(DELETIONS_KEY, String(deletionCount(store) + 1));

/**
 * One tab at a time may make, send or delete the identity (the Web Locks API, per origin). `signal` gives up
 * the wait for a turn, not a turn that has begun.
 */
export function withIdentityLock(task: () => Promise<void>, signal?: AbortSignal): Promise<void> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return task();
  return signal ? locks.request(IDENTITY_KEY, { signal }, task) : locks.request(IDENTITY_KEY, task);
}
