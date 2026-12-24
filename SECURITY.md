# Security

## Reporting a vulnerability

Report privately through
[GitHub private vulnerability reporting](https://github.com/Aditya-tec/keep-rate/security/advisories/new).
Do not open a public issue for a security problem.

Please include what is affected, the steps to reproduce, and the impact. Use synthetic data only: never send
real transcripts, `.claude.json` contents, tokens or identity files.

You can expect an acknowledgement within 72 hours, then a fix, a published advisory and credit if you want it.
This is a free, non-commercial project: **there is no bug bounty.**

## Scope

In scope:

- the `keeprate-cli` npm package;
- the API Worker;
- the website, badges and signed data files;
- the Claude Code plugin and skills;
- the build, publish and release workflows in this repository.

Especially interesting: anything that makes data leave a machine without consent, reveals private skill names,
forges signed data, stores or logs IP addresses or secrets, or manipulates rankings cheaply.

Out of scope: volumetric denial of service, social engineering, problems in GitHub, npm or Cloudflare
themselves, attacks that already require control of the victim's machine, and the unrelated npm package
`keeprate`, which is not ours.

## Testing rules

- Do not load-test or flood the production site or API. Free quotas are shared by all users.
- Do not submit fabricated data to production. Test locally (`wrangler dev`) or ask about staging.
- Only access snapshots you created.

## Known residual risk: denial of service on submissions

The API is a Cloudflare Worker on the free plan. **Every request counts toward the account's 100,000 a day,
including requests that are rejected**, and a `workers.dev` route has no free firewall in front of the Worker.
A determined flood can therefore stop new submissions until the quota resets at 00:00 UTC. The website, badges
and the local CLI keep working. Proof of work, early rejection, rate limits and a pause switch reduce the cost of
such a flood but cannot remove this limit.

Rankings are resistant to casual manipulation, not to a determined, well-funded attacker. See
[docs/METHODOLOGY.md](docs/METHODOLOGY.md) and [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Supported versions

Only the latest released version of `keeprate-cli` receives fixes.

## Verifying a release

```sh
npm audit signatures                                   # registry signatures and provenance
gh attestation verify keeprate-cli-X.Y.Z.tgz --repo Aditya-tec/keep-rate
```

Each GitHub Release carries the tarball, a CycloneDX SBOM and the build attestation.

## Hall of fame

Thank you to people who reported problems responsibly. No entries yet.
