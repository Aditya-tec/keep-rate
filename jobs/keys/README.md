# Signing keys (public part only)

`public-keys.json` is committed and holds **public** Ed25519 keys only. The CLI build embeds them, and every job
that verifies signed data reads them (format fixed in `docs/CONTRACTS.md`):

```json
{
  "production": {
    "current": { "keyId": "kr-prod-2026a", "publicKey": "<base64 of the raw 32-byte Ed25519 public key>" },
    "next": { "keyId": "kr-prod-2027a", "publicKey": "<base64>" },
    "revoked": []
  },
  "staging": {
    "current": { "keyId": "kr-stg-2026a", "publicKey": "<base64>" }
  }
}
```

| Field | Meaning |
|---|---|
| `production.current` | Signs the live `data/v1/manifest.json`. |
| `production.next` | Pre-provisioned successor, already trusted by released CLIs, so rotation needs no upgrade first. |
| `production.revoked` | List of `keyId` strings the CLI must reject, even if it knows the key. |
| `staging.current` | Trusted by the CLI only when `KEEPRATE_SITE` equals the staging origin. |

## Private keys

- Generate with `pnpm keys:generate`. It writes to `~/keeprate-secrets/` (outside the repository) and prints the
  public JSON to paste into `public-keys.json`.
- Private keys are PKCS#8 PEM. They live only in GitHub Environment secrets and in the owner's password manager.
- Workflows map `KR_SIGNING_KEY_CURRENT` (environments `data-publish`, `production`) or `KR_SIGNING_KEY_STAGING`
  (environment `staging`) into the `KR_SIGNING_KEY` variable read by the `sign` job.
- **Never** put a private key, or anything derived from one other than the public key, in this directory.

Rotation and compromise: `docs/RUNBOOK.md`, IR-2.
