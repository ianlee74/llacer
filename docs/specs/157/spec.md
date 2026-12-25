---
issue: 157
type: Feature
risk: high
files_touched:
  - src/core/credentials.ts
  - src/core/git-hosts.ts
  - src/core/git-remotes.ts
  - src/core/research.ts
  - src/server/git-accounts.ts
  - src/server/research.ts
  - src/server/research-mcp.ts
  - src/server/server.ts
  - src/server/updates.ts
  - src/shared/api.ts
  - src/agent/research-prompt.ts
  - web/src/api.ts
  - web/src/GitAccounts.tsx
  - web/src/SettingsPages.tsx
  - web/src/Research.tsx
  - web/src/research.css
  - test/fixtures/fake-github.ts
  - test/credentials.test.ts
  - test/git-hosts.test.ts
  - test/git-accounts.test.ts
  - test/research.test.ts
  - test/research-run.test.ts
  - web/test/research.test.tsx
  - skills/research/SKILL.md
  - SECURITY.md
  - README.md
  - docs/configuration.md
  - docs/setup.md
  - docs/decisions/design-d4-research.md
---

# Research Git activity through the Git account

## Goal

In Settings → Research, the user connects GitHub. From then on, research inside llacer goes through
their own commits in the account's repositories, including new ones and ones that were never cloned
here, beside the folders they added. A day's work in one repository is offered once, wherever it was
seen, and history that was already reviewed isn't offered again.

## Decided: how the user signs in

The owner chose **A, a pasted fine-grained token**, on the issue (2026-12-25).

**Why.** It's the only choice that GitHub itself keeps read-only without the owner having to register anything.

**What it costs.** It only partly meets "connecting one account covers its accessible repositories": someone with
organization repositories pastes one token for each organization, and repositories where they're an outside
collaborator can't be reached at all. A local folder still covers those. Settings and the docs say so.

**Turned down:**
- **B, the GitHub CLI's login.** It can usually write too, so only llacer's own code would hold back.
- **C, a GitHub App.** The owner would have to register and maintain it. It can be added later behind the same interface.

| | A. Fine-grained token (chosen) | B. The GitHub CLI's login | C. Browser sign-in (a GitHub App) |
|---|---|---|---|
| The user | Makes a token on GitHub and pastes it | Nothing, if `gh` is signed in | Enters a code on GitHub, and installs the app on each account |
| Read-only | Enforced by GitHub, if the user picks read-only permissions | **Not enforced**: the login can usually write. Only llacer's code holds back | Enforced by GitHub |
| One connection covers all | **No**: one token per owner (you, or one organization) | Yes, whatever the login can see | Every account the app is installed on |
| Not reachable | Repositories where the user is an outside collaborator, or a collaborator on another person's; organizations that block or haven't approved the token | Organizations that need single sign-on, until `gh` is authorized | Organizations whose owner hasn't approved the app |
| Upkeep | The user renews the token when it expires | None | The owner registers and maintains the app; tokens are renewed in code |
| llacer stores | The token | Nothing | An access and a refresh token |

## Defaults

These were shown to the owner with the question above. The reply didn't mention them, so they stand as recommended,
without explicit approval. The same goes for the screens in [design.md](design.md).

- GitHub.com only. Not Azure DevOps, GitLab, Bitbucket or GitHub Enterprise Server.
- Beside local folders. Folders still catch unpushed work, other branches and local-only repositories.
- Repositories the user owns are included. Those of organizations and other people are **left out until the user picks**,
  because their commit messages go to Anthropic to be summarized.
- Commits only.

## Scope

- Connect, replace the token of, and disconnect one or more GitHub accounts, per vault, on this PC only.
- For each owner, and for single repositories: *Include*, *High-level only* or *Leave out*.
- A fetch by llacer's server, with a cache, that feeds research inside llacer.
- One candidate per repository and day, across checkouts and accounts.
- The security and user docs.

### Non-goals

- Pull requests, reviews and issues.
- Branches other than the default one, through the account. **Pushed work that isn't merged is seen only
  through a local folder.**
- Account reading in the `research` skill. The connection belongs to this PC's app folder, and the skill
  reads the vault's `sources.yaml`. The two still share the ledger, so neither offers what the other reviewed.
- Reading code, diffs or file names, and writing anything to GitHub.
- Fixing `isUnder()`, whose prefix check also matches `C:\workshop` for `C:\work`. It errs on the strict side.

## Behaviour

### Connecting

1. The user pastes a token. llacer accepts only `github_pat_…`. Anything else is refused with a reason (see design.md),
   without being sent anywhere.
2. The server reads `GET /user` (the login) and the repository list. Only if both work is the token saved
   and the account added to research.json. The connection gets a random id.
3. Connecting turns the Git source on. `sourcesOn()` counts git as on with a folder **or** an account;
   other sources still need a folder.
4. Removing the last folder turns git off only if no account is left, and the reverse.
5. Replacing a token must give the same login, and at least one repository the connection had before (if it had any); otherwise it's
   refused and nothing changes. The login alone isn't enough: a user's tokens for themselves and for an organization give the
   same one, and the wrong token would make every cached repository look gone. Choices and cache stay.
6. Disconnecting deletes the token, the cache and the choices. The ledger and the journal stay. The UI reminds the
   user to delete the token on GitHub too, which llacer can't do.

llacer can't see a fine-grained token's permissions, so it can't tell that one can also write. The form links to GitHub's
page and says what to pick, and the docs say so honestly.

### Where things are kept

| What | Where |
|---|---|
| Token | App folder, `credentials/github-<connection id>`, mode 0600 where supported. Sealed on Windows once #156's `secret-box.ts` is there (below) |
| Connections: id, host, login, added, expiry date, choices | `research.json`, under the vault's `sources.git.accounts` |
| Cache: repository id and names, last fetch, and for each of the user's commits its SHA, date and first message line | App folder, `research-git/<connection id>/<repository id>.json`, same file mode |

`credentials.ts` is the only code that knows how a token is stored. It saves, reads and deletes by name, and says whether
what it saves is sealed. Names are checked (`[a-z0-9-]`) so none can leave the folder.

**Sealing, with #156.** #156 plans `src/core/secret-box.ts`: DPAPI for the signed-in Windows user, and plain text in a 0600 file on
macOS and Linux. A GitHub token shouldn't sit in plain text beside sealed Google sign-ins, so:

| When this is built | What `credentials.ts` does |
|---|---|
| `secret-box.ts` is on `main` | Seals with it. On Windows there's no fallback: if sealing fails, connecting fails and says why |
| It isn't yet | Saves plain text, as `anthropic-key` is. llacer gets no second DPAPI script of its own. Settings and SECURITY.md say it isn't encrypted |

- Each file says how its value is stored (`plain` or `sealed`). Once `secret-box.ts` is there, a plain file on Windows is sealed and
  replaced the first time it's read. Whichever of the two issues lands second makes that change; if it's #156, the
  pull request for this issue asks for it in a follow-up issue.
- A sealed token that can't be opened (the app folder was copied to another PC) counts as expired. Its file isn't deleted.
- `accounts.json` and `accounts.ts` from #156 aren't used. They hold one account per provider for the whole PC, with refresh
  tokens; these are several connections per vault, with choices, and nothing to refresh.

### The credential

- Only `git-hosts.ts` gets the token. It sends it only to `https://api.github.com`, only with `GET`, and only to the paths this
  spec lists. Redirects are followed only on that same origin.
- It never appears in an API response, a log line, an error message, `research.json`, the vault, a prompt, or the environment of a
  child process. Errors from `fetch` are replaced with llacer's own words before they're shown.

### Reading from GitHub

A sync runs once per run, before the first git scan, some repositories at a time. Between chunks the run checks for
Pause and Stop and keeps its lock, as the photo index does. Progress shows as "repositories checked".

1. `GET /user/repos`, all pages, gives the repositories. New ones appear here, and take their owner's choice.
2. Left-out repositories aren't fetched, and their cache is deleted.
3. A repository is fetched when it has no cache, its `pushed_at` or default branch changed, or its last full read is
   over 30 days old.
4. `GET /repos/{owner}/{repo}/commits?author={login}`, all pages. The first read, and one every 30 days, is of everything. Others
   ask from 90 days before the last fetch *started*, because a merge can bring in older commits.
5. Kept: commits with one parent or none. The date is the commit's author date (`commit.author.date`), and only the first line of
   the message is kept. The rest of the response is dropped.
6. A repository's cache is written only once all its pages are read. A partial read replaces a wider cache only by merging into it.
7. When a repository is no longer listed after a complete list, its cache is deleted.

The scan reads the cache, so backfill (which rereads everything older than the cursor for every batch of 12) makes no requests.
Backfill offers whatever the ledger doesn't have, so repositories added later, late pushes and an interrupted sync are all caught up
with, however far the cursor has moved.

### One entry for each repository and day

`scanGit` collects commits from checkouts and the cache, then groups them.

**Which repository a checkout is.** Its remote URL, with `insteadOf` applied and any `user:token@` removed: `origin`, else `upstream`, else the
only one. HTTPS, `git@github.com:`, `ssh://` and `ssh.github.com:443` forms count, ignoring case and `.git`. If that gives nothing
(an SSH alias), a commit SHA shared with exactly one account repository decides. Otherwise it's a repository of its own.

**The day** is the author date's day in this PC's time zone, for both ways of reading. Commits are united by SHA.

**A candidate's references:**

- `ref`: `git:<local path>:<day>`, as today, when there's a checkout; else `git:github.com/<owner>/<repo>:<day>`, in lower case.
- `also`: every other name for the same day: other checkouts' paths, the name form, former names in the cache, and
  `git:github.com#<repository id>:<day>`, which survives a rename.

**Seen** means that `ref` or any of `also` is in the ledger. When an item is dealt with, its ledger line gets `ref` and `also`,
and reading the ledger adds both. The ledger stays append-only, and older versions of llacer ignore `also`.

**History reviewed before this feature** has only path references:

- With the checkout still there, any match counts as seen. `scan` then appends a line `{ref, same_as}` for the missing references, so it stays so if
  the folder is later removed or the account disconnected.
- With the folder gone (moved, unplugged), a path reference counts for an account repository when the path's last part is that
  repository's name, and no other known repository has that name. With two of that name nothing matches, and the days are offered again.

`status().reviewed_items` counts items, not references, and leaves out `same_as` lines.

`ResearchBatch.add()` also looks for `also` in entries' sources, for the crash between saving an entry and noting it.
An entry's `sources` gets `ref` only. `also` isn't sent to Claude.

**Forks.** After grouping, a commit that is in several repositories stays only in the one that isn't a fork.

**llacer's own data.** Repositories whose remote is the vault's or app folder's are recorded as llacer's own files, as those paths are today.

### High-level only, and left out

- The choice for a repository is its own, else its owner's, else the default: included for the user's, left out for others.
- *High-level only* sets `work: true` and today's note. As with `work_paths`, Claude still gets the messages and is told to stay general.
- With a checkout and an account, the stricter one wins: `work_paths` or *High-level only* makes the candidate `work`.
- *Leave out*, once the **user** picked it, also covers checkouts of that repository in added folders. The default doesn't, so nothing
  that's read today stops when an account is connected.

### When something is wrong

Git goes on with what can be read, says what couldn't, and shows *Partly read* rather than *Skipped*.

| What | What happens |
|---|---|
| Token expired or revoked (401), or can't be opened | The connection is marked `expired`: no more requests with it until **Reconnect**. What's cached is still used |
| Rate limit (403 or 429, with `x-ratelimit-remaining: 0` or `retry-after`) | The sync stops until the next run. What's cached is used. The message gives the time |
| One repository refused (403, 404, 451) | It's passed over and counted. Its cache stays |
| Empty repository (409) | No commits |
| Offline, 5xx, or no answer in 30 s | One retry, then as for the rate limit |
| An added folder is missing | That folder is reported; the other folders and accounts are read. With nothing else to read, it's an error, as today |

A token that expires within 14 days shows a warning. The date comes from GitHub's response header, when it sends one.

### API, on this PC only

Behind the existing sign-in, `x-llacer` header and "local only" check of `/api/research`:

| Request | Does |
|---|---|
| `POST /api/research/git/accounts` `{token}` | Connects; returns the view |
| `PUT /api/research/git/accounts/<id>/token` `{token}` | Replaces the token |
| `GET /api/research/git/accounts/<id>/repos` | Owners and repositories, each with its choice and whether the user picked it |
| `PATCH /api/research/git/accounts/<id>` `{owners?, repos?}` | Sets choices (`include`, `high`, `off`, or null for the default); all or none |
| `DELETE /api/research/git/accounts/<id>` | Disconnects |

In the view, the git source gains `accounts` (id, login, state `ok` or `expired`, expiry date, how many
repositories are read and left out), `partly`, and `sealed`: whether tokens are encrypted on this PC, for the connect form's text.

## Edge cases

- **Two connections with the same login** (one token for the user, one for an organization): normal with this sign-in. Each has its own id, token and
  choices. The page tells them apart by the owners of the repositories they list, so the view's `accounts` gains `owners`.
- **Two connections reach one repository:** it's fetched once, by repository id. The stricter choice wins.
- **Several checkouts of one repository, or worktrees:** one candidate. Today they give one each.
- **Renamed or transferred repository:** same id, so same history. A transfer to another owner takes that owner's choice, unless the repository has its own.
- **A checkout with no remote, or on another host:** as today.
- **A day that was reviewed, then gets more commits** (a late push): it stays reviewed, as today. A known limit: offering it again would ask about the same day twice.
- **Squash merge:** a new commit with its own date, so that day may be offered although the branch's days were.
- **Commits under an email that isn't linked to the GitHub account:** GitHub doesn't attribute them, so they're missed. Settings and docs say to add
  the email on GitHub. A local folder still finds them.
- **An entry for a fork's commits, and later its parent is included:** those days can come up once more. Claude checks the journal first, and the user can reject it.
- **Disconnected during a sync:** nothing is written for that connection afterwards.
- **The default vault changes:** each vault has its own connections.
- **An account with many repositories:** the first sync takes at least one request for each. A rate limit spreads it over several runs.

## Tests that prove it

A fake GitHub server on 127.0.0.1 stands in; no test uses the network or a real token.

- **Credentials:** round trip, delete, bad names, file mode. With `secret-box.ts`: no plain token in the file on Windows, a plain file is sealed when read,
  a failure to seal saves nothing, and one that can't be opened shows as expired.
- **Provider:** paging; the request list is `GET` on allowed paths only; a redirect to another origin is refused and never sees the token;
  each error in the table; `null` author; merge commits dropped; nothing but SHA, date and first line kept.
- **Sync:** unchanged repositories make no request; the 90-day overlap finds an old commit merged late; the 30-day full read; a sync cut off
  halfway keeps finished repositories and carries on; a new repository appears; left-out ones are never requested; a backfill of several batches makes no request.
- **Remotes:** every URL form, credentials removed, `insteadOf`, SSH alias matched by SHA, no remote.
- **Deduplication:** a day in a checkout and the account is one candidate with united commits; path-only ledgers from before; folder removed;
  folder gone before the first scan, with a unique and an ambiguous name; two clones; fork; rename; disconnect then local scan; reviewed through the account, then cloned;
  a commit near midnight UTC; a crash between entry and ledger; the skill's scan after a run in the app.
- **Connections:** two with one login stay apart; replacing a token with one for another login, or for another owner, is refused and keeps token, choices and cache.
- **Choices:** own and other owners' defaults; repository over owner; the stricter of two; picked *Leave out* covers a checkout and the default doesn't.
- **Runner:** an account with no folder runs; the last folder or account turns git off; a missing folder doesn't stop the account; pause and stop during a sync; the vault's own repository isn't offered.
- **Secrecy:** a marker token, after connecting, a run, and a failure of each kind, is in no API response, log line, prompt, worker job, `research.json`, cache or vault file. All routes answer 404 from another device.
- **Web:** see design.md.
- The existing research tests pass unchanged, except where two clones now give one candidate.

## Risks

- **Employer messages reaching Anthropic.** Other owners' repositories are left out until picked, and the page says where messages go.
- **A stored credential.** Its *Contents: read* permission would let whoever has it read code; as far as we know, GitHub has nothing
  narrower that gives commits (plan step 1 checks). llacer's own requests are limited to commit lists. On macOS and Linux it isn't encrypted, nor on Windows
  until #156's sealing is there. Sealing doesn't stop malware running as the user, which SECURITY.md already rules out.
- **Less coverage than the issue hoped for.** One token per owner, and no outside-collaborator repositories. The form and the docs say so, and folders fill the gap.
- **Reviewed history offered again,** hundreds of days at once, if references don't match. This is what most of the tests are for.
- **GitHub's behaviour, not verified for this spec** (its docs couldn't be opened, at the revision either): what `/user/repos` returns for a fine-grained token, whether `since` goes
  by committer date, the expiry header, and whether the token page can be prefilled by link. Step 1 of the plan checks them. The 90-day overlap works either way.
- **Merge conflicts.** Neither issue has to come first; whichever lands second adapts.
  - #156 (draft PR #159): `src/core/research.ts`, `src/server/research.ts`, `research-mcp.ts`, `server.ts`, `research-prompt.ts`, `src/shared/api.ts`,
    `web/src/api.ts`, `SettingsPages.tsx`, `Research.tsx`, their tests and the docs. Both change `ResearchBatch.add()`: #156 leaves mail titles out of
    `sources`, this looks for `also`. Both must survive the merge.
  - #154 (draft PR #158) moves research's AI choices to the AI page and opens the desktop app's Settings in its main window: `SettingsPages.tsx`,
    `src/server/research.ts`, `src/server/server.ts`, `src/shared/api.ts`, `docs/configuration.md` and `SECURITY.md`.
