# @keeprate/protocol

The shared data contracts of KeepRate (spec section 4). Pure TypeScript with no Node or DOM APIs and no
runtime dependencies; consumed as source (`exports` -> `./src/index.ts`). Everything is exported from the root.

Conventions: parsers and verifiers of untrusted input never throw (they return `undefined` or `{ ok: false }`);
builders throw `TypeError` / `RangeError` only on programming errors. `...Sync` variants take an optional
`HashFn` (`(bytes) => bytes`, default pure-JS SHA-256).

## API

### constants
- `PROTOCOL_VERSION`, `WINDOW_DAYS`, ... `DESCRIPTION_CAP`: exactly spec 4.1.
- `SCHEMA_VERSION`, `PAYLOAD_VERSION`, `RECEIPT_VERSION`: format versions (all 1).
- `SKILL_ID_REGEX`, `FRONTMATTER_MAX_CHARS`, `NAME_MAX_CHARS`, `MESSAGE_MAX_CHARS`, `MANIFEST_MAX_AGE_DAYS`, `MANIFEST_MAX_FUTURE_DAYS`.

### bytes and hashing
- `utf8Encode`, `utf8Decode` (strict, or undefined), `toHex`.
- `base64Encode`, `base64Decode`, `base64UrlEncode`, `base64UrlDecode` (decoders return undefined on bad input).
- `sha256Sync(bytes)` pure JS; `sha256(bytes)` WebCrypto; `sha256WithPrefix(prefix)` fast hasher for messages sharing a prefix.
- `deflateRaw(bytes)`; `inflateRaw(bytes, maxOutput)` -> `{ ok, bytes } | { ok: false, reason: 'invalid' | 'too_large' }`.

### catalog IDs, fingerprints, skill files
- `isValidSkillId(id)`, `parseSkillId(id)` -> `{ owner, repo, path }`.
- `slugForId(id)`, `slugForIdSync(id, hash?)`, `slugSegment(s)`: `<owner>/<repo>/<last>-<6 hex>`; throw on invalid IDs.
- `norm(s)`, `fingerprint(name, description)`, `fingerprintSync`, `fp8(fp)`.
- `capCombiningMarks(s)` (at most 30 marks in a row; `norm` applies it): call it before any other
  `normalize('NFC')` of untrusted text, which is quadratic on long runs (ADR-023).
- `parseSkillFile(markdown, folderName)` -> `{ name, description, whenToUse, disableModelInvocation, hasFrontmatter, warnings }`.
  **Crawler and CLI must both use this**, then `fingerprint(name, description)`.
- `parseFrontmatter(markdown)` -> `{ ok, fields, warnings: {code, line}[], body }`; `skillDescriptionFallback(body)`.

### Claude Code JSON files
- `extractTopLevelKey(text, key)`: raw JSON text of one top-level key, or undefined.
- `parseSkillUsage(raw)` -> `Map<name, { usageCount, lastUsedAt }> | undefined`.
- `parseSkillOverrides(raw)` -> `Map<name, SkillOverride> | undefined`; `SKILL_OVERRIDES`.

### display, analysis
- `sanitizeName(s)` (64 code points; combining marks kept, at most 2 in a row, none leading),
  `sanitizeMessage(s)` (ASCII, 200).
- `archetypeFor({ installed, eligible, used })` -> `{ key, label, band }`; `reachablePairs()` (24 pairs);
  `ARCHETYPES`, `ARCHETYPE_KEYS`, `BANDS`, `isArchetypeKey`, `isBand`, `bandRangeLabel(band)`.
- `tokensEstimate({ name, description, whenToUse?, disableModelInvocation?, override? })`.
- `wilson(k, n, z = 1.96)` -> `{ lower, upper, p }`.

### payload v1
- Types `PayloadV1`, `PayloadSkill`, `PayloadTotals`, `PayloadInput`, `PayloadSkillInput`, `MatchMethod`, `PayloadError`.
- `buildPayload(input)`: buckets, sorts, merges duplicates, clamps totals, caps at 400 skills / 32 KiB.
- `validatePayload(unknown, { clientHeader? })` -> `{ ok, value } | { ok: false, path, code }` (no input values).
  Pass `headers.get(...)` directly: `null` fails, `undefined` skips the check.
- `canonicalPayloadJson(p)`: **send exactly these bytes**; `payloadHash(p)`, `payloadHashSync(p)`.
- `bucketObserved`, `bucketActive`, `bucketUnmatched`, `bucketUseCount`, the `*_BUCKETS` lists, `MATCH_METHODS`, `SOURCE_FLAGS`.
- `skillsSignature(ids)`: 16 hex over the sorted IDs (API step 10).
- `payloadJsonSchema()`: golden copy in `test/golden/`.
- `isClientId`, `parseClientId`, `compareVersions(a, b)` (`x.y.z`, -1/0/1 or undefined).

### receipt and share URLs
- `Receipt` = spec 4.9 JSON; `ReceiptItem` = `[fp8, uses, flags]`; `RECEIPT_FLAGS` `{ used: 1, eligible: 2 }`.
- `encodeReceipt(r)` -> `1.<base64url>` (keeps the first 60 items, clamps counts); `decodeReceipt(s)` (accepts `location.hash`).
- `receiptUrl(origin, r)`, `isReceiptUrl(url, origin)` (check before `--open`).
- `shareUrl(origin, archetype, band, { i, e, u, t, f? })`, `parseShareQuery(searchParamsOrString)`.

### submission
- `generateSecret(random32)`, `parseSecret(s)`, `publicInstallId(bytes)`, `publicInstallIdSync`,
  `formatAuthorizationHeader(secret)`, `parseAuthorizationHeader(header)` -> secret bytes.
  Public id = `base64url(SHA-256(ASCII "kr-id-v1:" || 32 raw secret bytes))`.
- `bodyHash(body)`, `powHour(unixSeconds)`, `powChallenge`, `leadingZeroBits`, `formatPowHeader`, `parsePowHeader`.
- `solvePow({ hour, publicInstallId, bodyHashHex, bits, hashSync? })`; `solvePowChunk({ ..., start, count })` for spinners.
  The built-in hash reuses the prefix state, so injecting `createHash` is optional (and was slower on Node 22).
- `verifyPow({ header, nowSeconds, publicInstallId, bodyHashHex, minBits, hash? })` -> `{ ok, hour } | { ok: false, reason }`.

### signed data
- `verifyManifest({ manifestBytes, sigBase64, keys, now, verify? })` -> `{ ok, manifest } | { ok: false, reason }`.
  `Manifest.generatedAt` is an ISO 8601 UTC string (`new Date().toISOString()`).
- `verifyFileEntry(manifest, name, bytes)`, `parseManifest(bytes)` (shape only), `webCryptoEd25519Verify`.
- `selectKeyRing(publicKeysJson, { env })` -> `KeyRing { byKeyId, revoked }`.
- WebCrypto Ed25519 is tested on Node 22. Node 20 ships it as experimental (it may print a warning):
  inject `verify` with `node:crypto` there.
- `parseBloom(bytes)`, `buildBloom(ids, { fpRate?, k?, hash? })`, `bloomHas(bloom, id)`, `bloomHasSync`.
  Layout (big-endian): `"KRBF"`, u8 version, u32 m, u8 k, u32 n, then bits, least significant bit first.
- Types `Catalog`, `CatalogEntry`, `RemoteConfig`, `NamesShard`; `pluginKey`, `lockKey` (repo lowercased),
  `namesShardPath(fp8)`, `skillsShardPath(id)`, `skillsShardPathSync`.

## Development

`pnpm --filter @keeprate/protocol test:coverage` and `typecheck` (`src` is checked with no ambient types).
fast-check 5: `fc.assert` returns a promise and must be awaited. `KR_FUZZ_RUNS` raises the frontmatter fuzz count.
