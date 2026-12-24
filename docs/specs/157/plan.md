# Plan: research Git activity through the Git account

Written for sign-in choice A in [spec.md](spec.md#decisions-for-the-owner). **Don't start before the owner has
decided on the sign-in and approved [design.md](design.md).** If #158 has landed, start from it.

Run `npm test` and `npm run typecheck` after each step, and `npm run check` at the end. Steps 2 to 5 change
nothing the user sees, and step 3 is useful by itself.

1. **Check GitHub's behaviour.** No files, unless the spec is wrong: then correct `docs/specs/157/spec.md` first.
   - Read GitHub's current REST docs for `GET /user`, `GET /user/repos`, `GET /repos/{owner}/{repo}/commits`, rate limits and
     fine-grained tokens. Settle the unverified points under *Risks*, and the least permissions needed.
   - Check: each point has an answer and a link in the pull request. What only a real token can show goes on the owner's list in step 9.

2. **Credentials.** `src/core/credentials.ts`, `test/credentials.test.ts`.
   - Save, read and delete by name in the app folder's `credentials/`, mode 0600, with names checked.
   - Check: round trip, delete, a missing one, bad names (`../x`), and file mode where supported.

3. **One candidate per repository and day, with folders only.** `src/core/git-remotes.ts`, `src/core/research.ts`,
   `src/server/research-mcp.ts`, `src/server/research.ts` (pass `also` to the ledger), `src/agent/research-prompt.ts` (leave `also` out of the message),
   `test/research.test.ts`.
   - Parse remotes; group checkouts; add `also`; read and write it in the ledger; append `same_as`; count items rather than references.
   - Check: the remote and local deduplication tests. A ledger from before the change offers nothing again.

4. **The GitHub provider.** `src/core/git-hosts.ts`, `test/fixtures/fake-github.ts`, `test/git-hosts.test.ts`.
   - An interface with three calls: who am I, list repositories, list my commits in one. GitHub's version of it, with typed errors
     (refused, limited until, not reachable, empty). The base address can be changed in tests only.
   - Check: the provider tests, including redirects and the list of requests.

5. **Connections, cache and sync.** `src/server/git-accounts.ts`, `test/git-accounts.test.ts`.
   - Connect, replace, disconnect; choices; the chunked sync; reading the cache as input for a scan.
   - Check: the sync, choice and secrecy tests at this level.

6. **Into the scan and the runner.** `src/core/research.ts`, `src/server/research.ts`, `test/research.test.ts`, `test/research-run.test.ts`.
   - `scan()` takes the account's repositories and the left-out names. The runner syncs before the first git scan, and handles on/off, missing folders, *Partly read* and the vault's own repository.
   - Check: the deduplication and runner tests, with the fake GitHub and the fake Claude.

7. **API.** `src/shared/api.ts`, `src/server/server.ts`, `src/server/research.ts`, `test/research-run.test.ts`.
   - The five routes, and the additions to the view.
   - Check: bad input changes nothing; 404 from another device; the marker token is nowhere (the whole secrecy test).

8. **Settings and the Research tab.** `web/src/api.ts`, `web/src/GitAccounts.tsx`, `web/src/SettingsPages.tsx`, `web/src/Research.tsx`,
   `web/src/research.css`, `web/test/research.test.tsx`.
   - As in design.md. The account part is its own file, to keep the conflict with #158 small.
   - Check: `npm run web:typecheck`, `npm run web:test`, `npm run web:build`; look at each state in light, dark and a narrow window, and with the keyboard only.

9. **Docs.** `SECURITY.md`, `README.md`, `docs/configuration.md`, `docs/setup.md`, `docs/decisions/design-d4-research.md`, `skills/research/SKILL.md`.
   - The changes listed in design.md.
   - Check: `npm run check` and `npm run check:private`. The pull request asks the owner to try, with a real token: a first sync, a private repository, an
     organization's repository, a day that's also in a local folder, and a revoked token.
