# Plan

Start from an up-to-date `origin/main`. No new dependency: plain `fetch` and Node's `crypto`.

- **Steps 1 to 10** are the first pull request (Google), #159. Nothing holds it up. **Its build stops after step 10.**
- **Steps 11 to 13** are the second (Microsoft), on a new branch from `main` once the first is merged. It needs the
  owner's registration (step 11).
- #159 must say "Part of #156", not "Closes": only the second closes the issue. See
  [the spec](spec.md#two-pull-requests-one-issue).

## First pull request: the account layer and Google

### 1. Check the providers' rules
Read Google's and Microsoft's current documentation and correct the spec where it's wrong:
- Google desktop client: loopback redirect with a path; whether the token request needs the client secret.
- Google: `gmail.readonly` as a restricted scope, limits of an unverified app, the 7-day limit in "Testing".
- Whether `openid email` returns the address and a stable id in the ID token.
- Microsoft: `http://localhost` with any port and a path; refresh token lifetime; consent for unverified publishers.

**Files:** `docs/specs/156/spec.md`, only if something differs.
**Check:** each point has a link in the new decision record (step 10).

### 2. Sealed storage and the account store
**Files:** `src/core/secret-box.ts`, `src/core/ps/protect.ps1`, `src/core/accounts.ts`, `test/accounts.test.ts`
- `secret-box.ts`: seal and open. DPAPI over stdin on Windows; plain elsewhere, and it says which.
- `accounts.ts`: `accounts.json` as a list, written atomically with mode 0600; one refresh at a time per account;
  the state `ok` or `expired`. Nothing specific to mail, so #157 can use it for Git hosting.

**Check:** `node --test test/accounts.test.ts`, on Windows too.

### 3. The read-only client
**Files:** `src/server/account-api.ts`, `test/account-api.test.ts`
- One GET with the pinned hosts and paths, retries, a time limit and a size limit. Token and revoke calls apart from it.

**Check:** the pinning test fails when a scope or path is added.

### 4. Sign-in and the API
**Files:** `src/server/account-signin.ts`, `src/server/server.ts`, `src/server/run.ts`, `src/shared/api.ts`, `test/account-signin.test.ts`
- The `/api/accounts` routes and `/oauth/callback`. Add the callback to `localOnly` in `handle()`, before the static files.
- The fetch function and clock can be replaced in `LlacerServer`'s options, for tests.

**Check:** `node --test test/account-signin.test.ts test/server.test.ts`.

### 5. Reading Gmail and Google Calendar
**Files:** `src/server/google.ts`, `test/google.test.ts`
- List a window, preview, open one thread, "anything older?", check a service, find refs in the account.
- Clean the text with the `noLinks` that `research-mcp.ts` already exports.

**Check:** `node --test test/google.test.ts`.

### 6. Research through a connected account
**Files:** `src/server/research.ts`, `src/server/research-mcp.ts`, `src/core/research.ts`, `src/shared/api.ts`, `src/agent/research-prompt.ts`, `src/agent/connectors.ts`, `src/agent/claude-code.ts`, `src/agent/engine.ts`, `src/agent/api.ts`, `test/research-accounts.test.ts`, `test/research-run.test.ts`, `test/connectors.test.ts`
- `Cursor.account`, ledger names by account, and the same-account test.
- The route for each source, the window loop, and `research_open`. It joins the expected tools only for account mail
  jobs, since `wrongTools()` wants an exact match.
- Account jobs give `ResearchBatch` its `items` and no `window`. A window would add `research_seen` and `research_done`,
  which are for connectors.
- `ResearchBatch.add` copies the items' titles into an entry's sources. Leave them out for mail.
- Prompts by route. The connector's prompt text doesn't change.
- `ApiEngine.run()` still refuses `connector` jobs, with a message that suggests connecting the account.

**Check:** the three test files. The existing connector tests pass unchanged.

### 7. Google Contacts
**Files:** `src/core/contacts.ts`, `src/core/contacts-import.ts`, `src/server/google.ts`, `src/server/research.ts`, `test/contacts-import.test.ts`, `test/google.test.ts`
- Person to vCard text, the `book` option, the source `google_contacts` and its ledger.

**Check:** the same invented person by both routes gives one record, and a second import changes nothing.

### 8. The settings page
**Files:** `web/src/Accounts.tsx`, `web/src/SettingsPages.tsx`, `web/src/Research.tsx`, `web/src/api.ts`, `web/src/settings.css`, `web/test/accounts.test.tsx`, `web/test/research.test.tsx`
- As in [design.md](design.md). If #154 has landed, fit its layout and correct the "Gmail and Calendar
  still need Claude Code" note where it now is.

**Check:** `npm run web:test`, `npm run web:build`, then look at each state in the browser and the desktop app.

### 9. The skill
**Files:** `skills/research/SKILL.md`
- Sessions outside llacer go on using Claude's connectors, only for Gmail and Google Calendar. Say that accounts connected in
  llacer are read by llacer itself, and not to change a cursor's `account`.
- `research-prompt.ts` takes its "Quality bar" from this file, so leave that section as it is.

**Check:** `node --test test/connectors.test.ts`.

### 10. Documentation, then the whole check
**Files:** `docs/decisions/0156-connected-accounts.md`, `docs/decisions/design-d4-research.md`, `SECURITY.md`, `docs/setup.md`, `docs/configuration.md`, `docs/container.md`, `README.md`
- The changes are listed in [design.md](design.md#user-documentation). Microsoft's part waits for step 13.

**Check:** `npm run check`, `npm run web:build`, `npm run check:private`.

**The owner checks, before release** (needs a real account, so no test can):
1. Connect Google with the steps as written, on a PC where research has read Gmail before.
2. See that `cursors.json` has `account` under `gmail`, with no `gmail-<key>`. That shows the ids match.
3. Run research with Claude Code, then with only an API key. No reconnecting, and no repeated entries.
4. Export one contact as a vCard and compare it with what the People API gives.

**Before merging:** #159's description says "Part of #156".

## Second pull request: Microsoft

### 11. The registration (done by the owner)
The owner registers llacer in Microsoft Entra: any organization and personal accounts, "Mobile and desktop
applications", redirect `http://localhost/oauth/callback`, the scopes in the spec, no secret. This needs an Entra
directory, and can be done any time after step 1 has checked the rules. The owner then gives the client id in a comment
on #156. Without it, don't start step 12, and never merge a placeholder id.

**Files:** `src/server/microsoft.ts` (the client id).
**Check:** the sign-in page opens with llacer's name on it.

### 12. Outlook email, calendar and contacts
**Files:** `src/server/microsoft.ts`, `src/server/account-api.ts`, `src/server/account-signin.ts`, `src/server/research.ts`, `src/shared/api.ts`, `src/agent/research-prompt.ts`, `src/core/contacts-import.ts`, `test/microsoft.test.ts`, `test/account-api.test.ts`, `test/research-accounts.test.ts`, `test/contacts-import.test.ts`
- Ask Graph for immutable ids, so moving a message doesn't change its id.
- Repeats: `calendarView` for a window, and the event list for "anything older?", as the view limits its range.
- Main or second address book, as in the spec.

**Check:** the tests named, then `npm test`.

### 13. Microsoft in the settings page and the documentation
**Files:** `web/src/Accounts.tsx`, `web/src/SettingsPages.tsx`, `web/src/Research.tsx`, `web/test/accounts.test.tsx`, `README.md`, `SECURITY.md`, `docs/setup.md`, `docs/configuration.md`, `docs/decisions/0156-connected-accounts.md`

**Check:** as step 10. The owner connects one Outlook.com account and, if there is one, a Microsoft 365 account.
