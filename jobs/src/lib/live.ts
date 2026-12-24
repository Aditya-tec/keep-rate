// Downloads and verifies the signed data that is live on a site (spec 4.5, 8.1 step 9, 8.2 step 11).
import { type Manifest, parseManifest, verifyFileEntry, verifyManifest } from '@keeprate/protocol';
import { keyRingFor, type PublicKeys } from '../keys/public';
import { fetchWithRetry, type RetryOptions } from './fetch';
import type { KrEnv } from './origins';

/**
 * `absent`: nothing is deployed there yet (404 or unknown host). `unavailable`: no usable answer.
 * `invalid`: an answer that fails verification.
 */
export type LiveFailure = 'absent' | 'unavailable' | 'invalid';

export class LiveError extends Error {
  readonly kind: LiveFailure;
  constructor(kind: LiveFailure, message: string) {
    super(message);
    this.name = 'LiveError';
    this.kind = kind;
  }
}

export interface LiveOptions {
  site: string;
  env: KrEnv;
  publicKeys: PublicKeys;
  fetchImpl?: typeof fetch | undefined;
  sleep?: RetryOptions['sleep'];
  retries?: number | undefined;
  now?: Date | undefined;
  /** Accept a validly signed manifest older than the client limit (only to compare entry counts). */
  allowStale?: boolean | undefined;
}

export interface LiveData {
  manifest: Manifest;
  /** Downloads `data/v1/<name>` and checks its size and SHA-256 against the manifest. */
  file(name: string): Promise<Uint8Array>;
}

export async function openLiveData(options: LiveOptions): Promise<LiveData> {
  const { site, env, publicKeys } = options;
  const now = options.now ?? new Date();
  // A unique query keeps an edge cache from answering with the previous deployment.
  const bust = `?t=${now.getTime()}`;

  const download = async (name: string): Promise<Uint8Array> => {
    const url = `${site}/data/v1/${name}${bust}`;
    let response: Response;
    try {
      response = await fetchWithRetry(
        url,
        { headers: { 'cache-control': 'no-cache', 'user-agent': 'keeprate-jobs' } },
        { fetchImpl: options.fetchImpl, sleep: options.sleep, retries: options.retries ?? 3 },
      );
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      throw new LiveError(code === 'ENOTFOUND' ? 'absent' : 'unavailable', `cannot reach ${site} (${name})`);
    }
    if (!response.ok) {
      await response.body?.cancel();
      const kind = response.status === 404 ? 'absent' : 'unavailable';
      throw new LiveError(kind, `${name}: HTTP ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  };

  const manifestBytes = await download('manifest.json');
  // A missing signature next to a manifest is a broken site, not an absent one.
  const signature = await download('manifest.json.sig').catch((error: unknown) => {
    throw new LiveError('invalid', `manifest signature: ${(error as Error).message}`);
  });
  const sigBase64 = Buffer.from(signature).toString('utf8');
  const keys = keyRingFor(env, publicKeys);
  let verification = await verifyManifest({ manifestBytes, sigBase64, keys, now });
  if (!verification.ok && verification.reason === 'stale' && options.allowStale) {
    const signedAt = Date.parse(parseManifest(manifestBytes)?.generatedAt ?? '');
    verification = await verifyManifest({ manifestBytes, sigBase64, keys, now: signedAt });
  }
  if (!verification.ok)
    throw new LiveError('invalid', `manifest verification failed: ${verification.reason}`);
  const { manifest } = verification;

  return {
    manifest,
    async file(name: string) {
      if (!Object.hasOwn(manifest.files, name))
        throw new LiveError('invalid', `${name} is not in the manifest`);
      // A file the manifest lists but the site lacks means a broken deployment, not an empty site.
      const bytes = await download(name).catch((error: unknown) => {
        throw new LiveError('unavailable', (error as Error).message);
      });
      if (!(await verifyFileEntry(manifest, name, bytes))) {
        throw new LiveError('invalid', `${name} does not match the manifest`);
      }
      return bytes;
    },
  };
}
