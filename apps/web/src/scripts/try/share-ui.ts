// The "Share" and "Your shared data" parts of /try/. Everything from the server or the data files is put in the
// page as text.
import {
  FOUNDING_MAX,
  type KeyEnv,
  parseSecret,
  type Receipt,
  receiptUrl,
  sanitizeMessage,
  selectKeyRing,
} from '@keeprate/protocol';
import publicKeys from '../../../../../jobs/keys/public-keys.json';
import { CONSENT_PROMPT, SUCCESS, WONT_COUNT_YET } from '../../copy';
import { copyText } from '../../lib/clipboard';
import { byId, el } from '../../lib/dom';
import type { ScanSummary } from './analysis';
import { callApi, rejection } from './api';
import * as copy from './copy';
import {
  browserStore,
  countDeletion,
  DELETIONS_KEY,
  deletionCount,
  forgetIdentity,
  IDENTITY_KEY,
  type Identity,
  isContributor,
  NEWEST_KEY,
  newIdentity,
  readIdentity,
  type Store,
  saveIdentity,
  withIdentityLock,
} from './identity';
import { DataError, type Newest } from './signed-data';
import { formatPayload, type Prepared, prepare, proofHeaders, type Snapshot } from './submit';
import type { ScanWorker } from './worker-client';

export interface ShareUi {
  /** A new report: anything reviewed before it is out of date. */
  show(summary: ScanSummary): void;
  clear(): void;
}

const memoryStore = (): Store => {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
};

export function startShareUi(options: { worker: ScanWorker; api: string; env: KeyEnv }): ShareUi {
  const { worker, api, env } = options;
  // While config/origins.json holds the placeholder subdomain there is no API.
  const configured = !/cf_subdomain/i.test(api);
  const keys = selectKeyRing(publicKeys, { env });
  const stored = browserStore();
  // Without storage a saved key can still be used until the page closes; sharing is refused.
  const store = stored ?? memoryStore();
  const newest: Newest = {
    read: () => store.getItem(NEWEST_KEY),
    write: (value) => store.setItem(NEWEST_KEY, value),
  };
  const fetcher = (url: string, init: RequestInit) => fetch(url, init);

  const review = byId<HTMLButtonElement>('review');
  const consent = byId('consent');
  const send = byId<HTMLButtonElement>('send');
  const cancel = byId<HTMLButtonElement>('cancel');
  const include = byId<HTMLInputElement>('include-agents');
  const status = byId('share-status');
  const sent = byId('sent');
  const keyPanel = byId('key-panel');
  const keyField = byId<HTMLInputElement>('delete-key');
  const keyStatus = byId('key-status');
  const mineState = byId('mine-state');
  const mineActions = byId('mine-actions');
  const confirmDelete = byId('confirm-delete');
  const keyEntry = byId('key-entry');
  const savedKey = byId<HTMLInputElement>('saved-key');
  const mineStatus = byId('mine-status');
  const storedData = byId('stored');

  let summary: ScanSummary | undefined;
  let prepared: Prepared | undefined;
  let run = 0;
  let busy = false;
  /** The send that has not gone out yet, and so can still be dropped. */
  let sending: AbortController | undefined;

  const say = (text: string) => {
    status.textContent = text;
  };

  function showKey(identity: Identity): void {
    if (identity.keySaved) return;
    keyField.value = identity.secret;
    keyStatus.textContent = '';
    keyPanel.hidden = false;
  }

  function hideKey(): void {
    keyPanel.hidden = true;
    keyField.value = '';
  }

  function refreshMine(): void {
    const identity = readIdentity(store);
    confirmDelete.hidden = true;
    storedData.hidden = true;
    storedData.textContent = '';
    mineActions.hidden = !identity || !configured;
    keyEntry.hidden = !!identity || !configured;
    if (!identity) {
      hideKey();
      mineState.textContent = configured ? 'This browser holds no delete key.' : copy.NOT_CONFIGURED;
      return;
    }
    const number = identity.contributor === undefined ? '' : ` Contributor #${identity.contributor}.`;
    const since = identity.createdAt ? ` created ${identity.createdAt.slice(0, 10)}` : '';
    mineState.textContent = `This browser holds a delete key${since}.${number}`;
    // A key whose snapshot was stored is offered until it has been saved, here or in another tab.
    if (identity.keySaved) hideKey();
    else if (identity.contributor !== undefined) showKey(identity);
  }

  function reset(): void {
    sending?.abort();
    run++;
    prepared = undefined;
    consent.hidden = true;
    sent.replaceChildren();
    say('');
    review.disabled = false;
  }

  /** The snapshot on the screen, which is the one a click on Send sends. */
  const chosen = (ready: Prepared): Snapshot => (include.checked && ready.all) || ready.confirmed;

  /** The parts of the consent screen that depend on whether the ~/.agents skills are included. */
  function renderSnapshot(ready: Prepared): void {
    const next = chosen(ready);
    byId('payload').textContent = formatPayload(next.json);
    byId('payload-hash').textContent = next.sha256;

    const notes: string[] = [];
    if (ready.config.message !== null) notes.push(`Notice: ${sanitizeMessage(ready.config.message)}`);
    if (next.wontCount) notes.push(WONT_COUNT_YET);
    if (readIdentity(store)) notes.push(copy.UPDATE_NOTE);
    notes.push(summary?.keeprateInstalled ? copy.DUPLICATE_LIKELY : copy.DUPLICATE_NOTE);
    if (!stored) notes.push(copy.NO_STORAGE);
    if (!configured) notes.push(copy.NOT_CONFIGURED);
    byId('share-notes').replaceChildren(...notes.map((note) => el('p', {}, note)));
  }

  function renderConsent(ready: Prepared): void {
    byId('target').textContent = configured
      ? `This is the exact anonymous snapshot that would be sent to ${api}/v1/snapshot:`
      : 'This is the exact anonymous snapshot that would be sent:';
    byId('not-sent').textContent = copy.NOT_SENT;
    byId('server-note').textContent = copy.SERVER_NOTE;

    // Left out until the user says so, every time the snapshot is reviewed.
    include.checked = false;
    include.disabled = false;
    byId('agents-choice').hidden = !ready.all;
    byId('agents-names').textContent = (summary?.report.skills ?? [])
      .filter((_, i) => summary?.unconfirmed[i])
      .map((skill) => skill.invokeName)
      .join(', ');
    renderSnapshot(ready);

    byId('question').textContent = CONSENT_PROMPT.replace(' [y/N]', '');
    send.disabled = !configured || !stored;
    cancel.disabled = false;
    consent.hidden = false;
  }

  review.addEventListener('click', async () => {
    reset();
    const current = run;
    review.disabled = true;
    say('Checking the public catalog and preparing the snapshot…');
    try {
      const result = await prepare(worker, { keys, newest, fetch: fetcher, now: Date.now() });
      if (current !== run) return;
      if (result.kind === 'paused') {
        const { message } = result.config;
        say(message === null ? copy.PAUSED : `${copy.PAUSED} ${sanitizeMessage(message)}`);
      } else if (result.kind === 'outdated') {
        say(copy.OUTDATED);
      } else {
        prepared = result.prepared;
        renderConsent(prepared);
        say('Nothing has been sent. Read the snapshot below, then decide.');
        byId('consent-title').focus();
      }
    } catch (error) {
      if (current !== run) return;
      // Every failure of the download or the check is a DataError; anything else is the worker's.
      say(error instanceof DataError ? copy.DATA_PROBLEMS[error.problem] : copy.PREPARE_FAILED);
    } finally {
      if (current === run) review.disabled = false;
    }
  });

  include.addEventListener('change', () => {
    if (!prepared) return;
    renderSnapshot(prepared);
    say('The snapshot below was updated. Nothing has been sent.');
  });

  cancel.addEventListener('click', () => {
    reset();
    say('Nothing was sent.');
    review.focus();
  });

  function succeeded(identity: Identity, contributor: number, receipt: Receipt): void {
    const label = contributor <= FOUNDING_MAX ? 'founding contributor' : 'contributor';
    const message = SUCCESS.replace('{label}', label)
      .replace('{n}', String(contributor))
      .replace(' → {site}/leaderboard/', '.');
    sent.replaceChildren(
      el('p', {}, message),
      el(
        'p',
        { class: 'actions' },
        el('a', { class: 'button', href: '/leaderboard/' }, 'Leaderboard'),
        el(
          'a',
          {
            class: 'button',
            href: receiptUrl(location.origin, { ...receipt, f: contributor }),
            target: '_blank',
            rel: 'noopener',
          },
          'Receipt with your number',
        ),
      ),
    );
    say('');
    refreshMine();
    showKey(identity);
    byId('mine-title').focus();
  }

  async function submit(
    next: Snapshot,
    powBits: number,
    receipt: Receipt,
    signal: AbortSignal,
  ): Promise<void> {
    if (!stored) return say(copy.NO_STORAGE);
    // Counted before waiting for another tab, so that a delete asked for meanwhile also drops this send.
    const deletions = deletionCount(stored);
    say('Waiting to send…');
    // The lock is held until the answer is in: another tab then finds this identity and does not make one.
    await withIdentityLock(() => sendLocked(stored, deletions, next, powBits, receipt, signal), signal);
  }

  async function sendLocked(
    stored: Store,
    deletions: number,
    next: Snapshot,
    powBits: number,
    receipt: Receipt,
    signal: AbortSignal,
  ): Promise<void> {
    const dropped = () => signal.aborted || deletionCount(stored) !== deletions;
    if (dropped()) return;
    const existing = readIdentity(stored);
    const identity = existing ?? newIdentity(new Date());
    say('Solving the proof of work (a small anti-spam puzzle)…');
    const proof = await proofHeaders(worker, identity.secret, next.sha256, powBits, Date.now(), signal);
    if (dropped()) return;
    try {
      // Kept before anything is sent, so that a stored snapshot can always be deleted.
      saveIdentity(stored, identity);
    } catch {
      return say(copy.NO_STORAGE);
    }
    // From here on the request is out and can no longer be called back.
    sending = undefined;
    cancel.disabled = true;
    say('Sending…');
    const reply = await callApi(fetcher, api, 'POST', identity.secret, {
      body: next.body,
      headers: {
        'Content-Type': 'application/json',
        'X-KeepRate-Client': copy.WEB_CLIENT,
        ...proof,
      },
    });
    const contributor = reply.kind === 'ok' ? reply.body?.contributor : undefined;
    if (isContributor(contributor)) {
      // A key that is no longer stored was deleted, and is never put back.
      if (readIdentity(stored)?.secret !== identity.secret) return;
      const updated = { ...identity, contributor };
      try {
        saveIdentity(stored, updated);
      } catch {
        // The key itself is already stored; only the contributor number is not.
      }
      consent.hidden = true;
      prepared = undefined;
      return succeeded(updated, contributor, receipt);
    }
    if (reply.kind === 'rejected' || reply.kind === 'not_found') {
      // Certainly nothing was stored, so a key made for this attempt is not kept.
      if (!existing) forgetIdentity(stored);
      if (reply.kind === 'not_found') say('The server does not accept submissions at this address.');
      else say(reply.status === 426 ? copy.OUTDATED : `${rejection(reply)} Nothing was stored.`);
      return refreshMine();
    }
    refreshMine();
    if (reply.kind === 'no_answer') {
      say(copy.UNKNOWN_OUTCOME);
      showKey(identity);
    } else {
      say(copy.BUSY);
    }
  }

  send.addEventListener('click', async () => {
    if (busy || !prepared || !summary || !configured) return;
    busy = true;
    send.disabled = true;
    include.disabled = true;
    review.disabled = true;
    const current = run;
    const attempt = new AbortController();
    sending = attempt;
    try {
      await submit(chosen(prepared), prepared.config.powBits, summary.receipt, attempt.signal);
    } catch {
      // Whoever dropped the send has said so.
      if (!attempt.signal.aborted) say('Something went wrong. Nothing was sent.');
    } finally {
      busy = false;
      if (sending === attempt) sending = undefined;
      if (current === run) {
        send.disabled = false;
        cancel.disabled = false;
        include.disabled = false;
        review.disabled = false;
      }
    }
  });

  byId('copy-key').addEventListener('click', async () => {
    if (await copyText(keyField.value)) keyStatus.textContent = 'Key copied.';
    else {
      keyField.select();
      keyStatus.textContent = 'Copying is not allowed here: select the key and copy it.';
    }
  });

  byId('key-saved').addEventListener('click', () => {
    const identity = readIdentity(store);
    // Only the key that is on the screen is marked as saved: another tab may have stored a different one.
    const same = identity !== undefined && identity.secret === keyField.value;
    if (same) saveIdentity(store, { ...identity, keySaved: true });
    hideKey();
    if (!same) refreshMine();
    mineStatus.textContent = same
      ? 'The key will not be shown again.'
      : 'The key kept in this browser is no longer the one that was shown.';
    byId('mine-title').focus();
  });

  byId('use-key').addEventListener('click', () => {
    const secret = savedKey.value.trim();
    if (!parseSecret(secret)) {
      mineStatus.textContent = 'That is not a KeepRate delete key (it starts with kr1_).';
      return;
    }
    // A key stored meanwhile (by another tab) is not overwritten.
    const taken = readIdentity(store) !== undefined;
    if (!taken) saveIdentity(store, { v: 1, secret, createdAt: '', keySaved: true });
    savedKey.value = '';
    mineStatus.textContent = taken ? 'This browser already holds a delete key.' : '';
    refreshMine();
  });

  byId('see').addEventListener('click', async () => {
    const identity = readIdentity(store);
    if (!identity) return refreshMine();
    mineStatus.textContent = 'Asking the server…';
    storedData.hidden = true;
    const reply = await callApi(fetcher, api, 'GET', identity.secret);
    const snapshot = reply.kind === 'ok' ? reply.body?.snapshot : undefined;
    if (snapshot !== undefined) {
      mineStatus.textContent = 'This is exactly what the server stores for you:';
      storedData.textContent = JSON.stringify(snapshot, null, 2);
      storedData.hidden = false;
      showKey(identity);
    } else if (reply.kind === 'not_found') {
      mineStatus.textContent = 'The server has nothing stored for this key.';
    } else if (reply.kind === 'rejected') {
      mineStatus.textContent = rejection(reply);
    } else {
      mineStatus.textContent = 'Could not reach the server. Try again later.';
    }
  });

  byId('delete').addEventListener('click', () => {
    confirmDelete.hidden = false;
    mineStatus.textContent = '';
    // Not on "Yes": a held Enter key must not confirm.
    byId('delete-no').focus();
  });
  byId('delete-no').addEventListener('click', () => {
    confirmDelete.hidden = true;
    byId('delete').focus();
  });
  async function deleteLocked(): Promise<void> {
    const identity = readIdentity(store);
    if (!identity) return refreshMine();
    const reply = await callApi(fetcher, api, 'DELETE', identity.secret);
    // SR-35: the key goes only after the server has confirmed.
    if (reply.kind === 'ok' || reply.kind === 'not_found') {
      forgetIdentity(store);
      sent.replaceChildren();
      refreshMine();
      mineStatus.textContent =
        reply.kind === 'ok'
          ? 'Deleted: your snapshot on the server and the key in this browser.'
          : 'The server had nothing stored for you. The key was removed from this browser.';
    } else {
      const why = reply.kind === 'rejected' ? `${rejection(reply)} ` : '';
      mineStatus.textContent = `${why}Could not confirm that the server deleted your data. The key was kept, so you can try again.`;
    }
  }

  byId('delete-yes').addEventListener('click', async () => {
    confirmDelete.hidden = true;
    // A delete wins over a send: one that has not gone out is dropped, here and in other tabs; one that has is
    // waited for (the lock), and what it stored is then deleted.
    countDeletion(store);
    reset();
    mineStatus.textContent = 'Deleting…';
    await withIdentityLock(deleteLocked);
    byId('mine-title').focus();
  });

  window.addEventListener('storage', (event) => {
    if (event.key === DELETIONS_KEY && sending) {
      sending.abort();
      say('Nothing was sent: your data is being deleted in another tab.');
    }
    if (event.key === IDENTITY_KEY) refreshMine();
  });

  refreshMine();

  return {
    show(next) {
      reset();
      summary = next;
    },
    clear() {
      reset();
      summary = undefined;
    },
  };
}
