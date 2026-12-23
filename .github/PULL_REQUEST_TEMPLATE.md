## What and why

<!-- One or two sentences. Link the issue if there is one. -->

## Checklist

- [ ] The privacy promise (`docs/PRIVACY.md`) is still true, clause by clause. If behaviour changed, the promise,
      README and site copy are updated in this PR.
- [ ] No real user data: no transcript lines, prompts, paths, `.claude.json` values or private skill names.
      Fixtures are synthetic.
- [ ] No secrets or private keys, in code, tests, logs or `wrangler.toml`.
- [ ] Tests are added or updated, and no check, threshold or budget was weakened. A real change to one has an ADR.
- [ ] The CLI still has zero runtime dependencies, and the default command still makes no network request.
- [ ] Untrusted strings (skill names, descriptions, catalog data) are sanitised or escaped.
- [ ] New or changed actions are pinned by commit SHA, with minimal `permissions:`.
- [ ] Commit messages follow Conventional Commits.
