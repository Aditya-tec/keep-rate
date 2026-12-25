// pnpm verify-live (spec 8.2 step 11): the deployed manifest verifies and is the one from this run.
import { loadPublicKeys } from '../keys/public';
import { type LiveOptions, openLiveData } from '../lib/live';
import { isMain, runMain } from '../lib/main';
import { krEnv, loadOrigins } from '../lib/origins';

/** Files whose hashes are checked too, when the manifest lists them (catalog.json must be listed). */
const SPOT_CHECK = ['catalog.json', 'catalog-ids.bloom', 'config.json'];

export interface VerifyLiveOptions extends LiveOptions {
  expectGeneratedAt?: string | undefined;
}

export async function verifyLive(
  options: VerifyLiveOptions,
): Promise<{ generatedAt: string; keyId: string }> {
  const live = await openLiveData(options);
  const { generatedAt, keyId, files } = live.manifest;
  if (options.expectGeneratedAt && generatedAt !== options.expectGeneratedAt) {
    throw new Error(`live data is from ${generatedAt}, expected ${options.expectGeneratedAt}`);
  }
  for (const name of SPOT_CHECK) {
    if (name === 'catalog.json' || Object.hasOwn(files, name)) await live.file(name);
  }
  return { generatedAt, keyId };
}

export interface VerifyLiveDeps {
  publicKeysFile?: string;
  originsFile?: string;
  fetchImpl?: typeof fetch;
  sleep?: LiveOptions['sleep'];
  now?: Date;
}

export async function main(
  env: Record<string, string | undefined> = process.env,
  deps: VerifyLiveDeps = {},
): Promise<number> {
  const target = krEnv(env.KR_ENV);
  const { site } = loadOrigins(target, deps.originsFile);
  const result = await verifyLive({
    site,
    env: target,
    publicKeys: loadPublicKeys(deps.publicKeysFile),
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
    now: deps.now,
    expectGeneratedAt: env.EXPECT_GENERATED_AT,
  });
  console.log(`live data verified: ${result.generatedAt} signed by ${result.keyId}`);
  return 0;
}

if (isMain(import.meta.url)) runMain(() => main());
