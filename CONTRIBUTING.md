# Contributing

Thanks for helping. Please read the [code of conduct](CODE_OF_CONDUCT.md). Security problems go to
[private reporting](SECURITY.md), not to issues.

## Propose a catalog source

The catalog decides which skills can be matched and ranked. To add a public skill repository or plugin
marketplace, either:

- open a **Catalog source proposal** issue, or
- send a pull request editing [`catalog/sources.yaml`](catalog/sources.yaml):

  ```yaml
  repos:
    - { repo: owner/name, role: author }      # the skills are maintained there
    - { repo: owner/name, role: aggregator }  # collections and mirrors: aliases only, never canonical
  marketplaces:
    - owner/name                              # has .claude-plugin/marketplace.json
  ```

Check that the repository exists and is public (`git ls-remote https://github.com/owner/name HEAD`). After the
pull request is merged, the next daily crawl picks it up. The crawler only reads files; it never clones or runs
repository code.

**Opting out:** skill authors can ask to be removed. Open an issue and we add the repository to
`catalog/blocklist.yaml` within 72 hours.

## Develop

You need Node.js 26 (the published CLI must still run on 20.11) and pnpm, in the version named by
`packageManager` in `package.json`.

```sh
pnpm install --frozen-lockfile
git config core.hooksPath .githooks    # secret scan before each commit (install gitleaks)
pnpm lint
pnpm typecheck
pnpm test
pnpm check:sr                          # repository security requirements
```

## Rules

- **No real user data.** No transcript lines, prompts, paths, `.claude.json` values or private skill names, in
  code, fixtures, issues or commit messages. Fixtures are synthetic, from `packages/testkit`.
- **No secrets** anywhere in the repository.
- The CLI has **zero runtime dependencies** and its default command makes **no network requests**.
- Skill names and descriptions are untrusted input: sanitise for terminals, never use `innerHTML` or `set:html`.
- Pin exact dependency versions, and GitHub Actions by full commit SHA with a `# vX.Y.Z` comment. Workflows need
  explicit minimal `permissions:`.
- Never weaken a check or budget to make CI pass. A real change needs an ADR in
  [docs/DECISIONS.md](docs/DECISIONS.md).
- If behaviour touches the [privacy promise](docs/PRIVACY.md), update the promise in the same pull request.

## Pull requests

- Small and focused, with tests.
- [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `test:`, `docs:`, `chore:`,
  `sec:`.
- CI (`ci-ok`) and CodeQL must pass.

By contributing you agree that your work is released under the [MIT licence](LICENSE).
