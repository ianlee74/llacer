# Plan: research Git activity through the Git account

For the sign-in the owner chose, a pasted token ([spec.md](spec.md#decided-how-the-user-signs-in)). Start from an up-to-date
`origin/main`, and look first at whether #156 (PR #159) and #154 (PR #158) have landed. Neither has to, but step 2 and the wording in step 8 depend on it.

Run `npm test` and `npm run typecheck` after each step, and `npm run check` at the end. Steps 2 to 5 change
nothing the user sees, and step 3 is useful by itself.

1. **Check GitHub's behaviour.** No files, unless the spec is wrong: then correct `docs/specs/157/spec.md` first.
   - Read GitHub's current REST docs for `GET /user`, `GET /user/repos`, `GET /repos/{owner}/{repo}/commits`, rate limits and
     fine-grained tokens. Settle the unverified points under *Risks*, and the least permissions needed.
   - Check: each point has an answer and a link in the pull request. What only a real token can show goes on the owner's list in step 9.

2. **Credentials.** `src/core/credentials.ts`, `test/credentials.test.ts`.
   - Save, read and delete by name in the app folder's `credentials/`, mode 0600, with names checked. Each file says whether it's plain or sealed.
   - If `src/core/secret-box.ts` (#156) is on `main`: seal with it, and seal plain files when they're read. If it isn't: plain, and don't write another
     DPAPI script. The pull request then says so, and asks for a follow-up issue to seal these files once #156 lands.
   - If #156 lands while this is being built, merge `main` and switch to sealing before the pull request is ready.
   - Check: round trip, delete, a missing one, bad names (`../x`), and file mode where supported. With sealing, the sealing tests in the spec, on Windows.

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
   - As in design.md. The account part is its own file, to keep the conflicts with #158 and #159 small. If #156 has landed, compare
     the two side by side: the same words, button order and amber text for connecting, reconnecting and disconnecting.
   - Check: `npm run web:typecheck`, `npm run web:test`, `npm run web:build`; look at each state in light, dark and a narrow window, and with the keyboard only.

9. **Docs.** `SECURITY.md`, `README.md`, `docs/configuration.md`, `docs/setup.md`, `docs/decisions/design-d4-research.md`, `skills/research/SKILL.md`,
   `src/server/updates.ts` (a comment only).
   - The changes listed in design.md. The comment at the top of `updates.ts` says "llacer never sees or keeps a GitHub token"; make it say that of the update check only.
   - SECURITY.md says how tokens are stored as it was really built in step 2.
   - Check: `npm run check` and `npm run check:private`. The pull request asks the owner to try, with a real token: a first sync, a private repository, an
     organization's repository, a day that's also in a local folder, and a revoked token.
