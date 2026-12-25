---
issue: 156
type: Feature
risk: high
files_touched:
  - src/core/accounts.ts
  - src/core/secret-box.ts
  - src/core/ps/protect.ps1
  - src/core/contacts-import.ts
  - src/core/contacts.ts
  - src/core/research.ts
  - src/server/account-signin.ts
  - src/server/account-api.ts
  - src/server/google.ts
  - src/server/microsoft.ts
  - src/server/server.ts
  - src/server/run.ts
  - src/server/research.ts
  - src/server/research-mcp.ts
  - src/agent/connectors.ts
  - src/agent/claude-code.ts
  - src/agent/engine.ts
  - src/agent/api.ts
  - src/agent/research-prompt.ts
  - src/shared/api.ts
  - web/src/api.ts
  - web/src/Accounts.tsx
  - web/src/SettingsPages.tsx
  - web/src/Research.tsx
  - web/src/settings.css
  - web/test/accounts.test.tsx
  - web/test/research.test.tsx
  - test/accounts.test.ts
  - test/account-signin.test.ts
  - test/account-api.test.ts
  - test/google.test.ts
  - test/microsoft.test.ts
  - test/research-accounts.test.ts
  - test/research-run.test.ts
  - test/connectors.test.ts
  - test/contacts-import.test.ts
  - skills/research/SKILL.md
  - README.md
  - SECURITY.md
  - docs/setup.md
  - docs/configuration.md
  - docs/container.md
  - docs/decisions/0156-connected-accounts.md
  - docs/decisions/design-d4-research.md
---

# Connect Google and Microsoft accounts in llacer

## Goal
The user signs in to Google or Microsoft once, in Settings → Research. llacer keeps the sign-in and
reads mail, calendar and contacts itself, so research works the same with Claude Code, an API key,
or any engine added later that uses llacer's `/mcp`.

**This overrides a recorded decision.** `docs/decisions/design-d4-research.md` turned down "Google's own
API (a Google project and sign-in to maintain)". The issue asks for exactly that. A new record,
`0156-connected-accounts.md`, says so, and the old one links to it.

## Decided: who provides the app registrations
Google and Microsoft only let a registered app ask for access. The owner chose **A, mixed**, on the issue (2026-12-25):

- **Google:** each user makes their own free registration in Google Cloud, about 10 minutes, with steps in Settings.
- **Microsoft:** the owner registers llacer once in Microsoft Entra. Its client id ships in the code (it isn't a
  secret), and users just sign in.

**Why.** Reading Gmail is a restricted scope at Google. A shared app needs Google's verification, and possibly a
yearly paid security assessment. Microsoft has no such step for reading mail, though a work or school may require
its admin to approve the app.

**Turned down:**
- Each user registering both. Microsoft's needs an Entra directory, which many Outlook.com users don't have.
- llacer's own registration for both, because of Google's verification. It can follow later without rework: a shipped
  Google client id takes the place of the user's own, and the setup step disappears. People who are connected keep
  their own registration until they reconnect.

The owner was shown this spec's other main assumptions too and changed none, so they're settled (see [intent.md](intent.md)).

## Scope
- One account layer for both providers: sign-in, stored credentials, refresh, check, reconnect, disconnect.
- Six sources: Gmail, Google Calendar, Google Contacts, Outlook email, Outlook calendar, Outlook contacts.
- **First pull request:** the account layer and Google. **Second:** Microsoft. Each is complete by itself.

### Two pull requests, one issue
#156 stays open until Microsoft is merged.
- **The first** is #159, on `sdlc/issue-156`: plan steps 1 to 10, and nothing of Microsoft's. Its description says
  "Closes #156" today. That must become "Part of #156" before it's merged, and no commit message in it may say it closes
  the issue. If the issue closes anyway, reopen it.
- **The second** has a new branch, from `main` once the first is merged: plan steps 11 to 13. It says "Closes #156".
- The second can't work without the client id from the owner's Entra registration. The first doesn't need it.

## Non-goals
- On-premises Exchange (a different protocol), IMAP, CalDAV and iCloud.
- The chat using these accounts. It has web and vault tools, so that's a separate security decision.
- Sending, labelling, answering or changing anything. Reading attachments.
- More than one account per provider in the UI.
- The `calendar_ics` reminders, and Claude's own connectors in sessions outside llacer.

## Behaviour

### Where data comes from
**The server fetches; the model judges.** For each stretch of dates the server lists the items, drops those
already in the ledger, and passes the rest in the message, as it does for folders. The model gets no
search or listing tool.

- **Mail** goes in as sender, recipients (names, or the address when there's no name), subject, date and
  the provider's short preview.
- **One extra tool, `research_open({ref})`**, only in mail jobs, returns the text of one item *of that batch*.
  Any other ref is refused. At most 20 opens a job. So the full text goes to the model only for
  mail that looks worth it, as today.
- **Calendar** events go in whole: title, times, place, names of those invited, the user's answer, and up to
  1,000 characters of the description. No extra tool.
- **Contacts** never go to a model.

Turned down: search and get tools for the model. The model would then decide what "all of it" means, and
a crafted email could steer the queries. It would also leave the cursor resting on the model's word.

### The window loop
Windows stay 7 days, forward first, then backfill, newest first. For a connected account:

1. The server pages through every id in the window and drops what the ledger has.
2. It takes the newest 40 as a batch. `ResearchBatch.items` holds them, so a ref can be no other.
3. What the model leaves out is offered once more, then recorded as `deferred`, as for folders.
4. While the window still has unseen items, the cursor stays and the next job takes the next 40.
   With none left, the cursor moves. An empty window costs no model job.
5. Backfill ends (`backfill_done`) when the server finds nothing at all before the window.

A run's limits (24 jobs, usage gate, pause, stop) don't change.

### What each source reads

| Source | Reads | Leaves out |
|---|---|---|
| `gmail` | Threads with a message in the window. Up to 10 newest messages when opened | Promotions, social, spam, trash |
| `calendar` | Events that have started, in calendars the user owns, repeats as single events | Cancelled, declined, birthdays, working location |
| `google_contacts` | My contacts and their labels | "Other contacts" |
| `outlook` | Conversations with a message in the window. Up to 10 newest messages when opened | Drafts, junk, deleted |
| `outlook_calendar` | As `calendar` | Cancelled, declined |
| `outlook_contacts` | The contacts folders | |

Mail text is the plain part, or HTML turned to text. Web addresses are removed **before** the model sees it
(`noLinks`), so sign-in and reset links never leave the PC in it. A message is cut at 6,000 characters and an
opened item at 12,000. Email subjects aren't copied into an entry's `sources` titles, since a public entry isn't
encrypted. `ResearchBatch.add` copies each item's title there today, so mail needs an exception.

### Which route a source uses
- A provider is connected and allows that service → llacer's own route, always, even while the
  sign-in has expired. It never falls back to the Claude connector by itself.
- Not connected → Gmail and Google Calendar can still be read through the Claude account, as now, with the same
  guards. This stays because it needs no Google Cloud setup. The other sources need a connected account.
- Never both for one source.

Jobs on llacer's route set no `connector`. So they keep `--strict-mcp-config` with Claude Code, and the
API engine's refusal doesn't apply to them. `research_open` joins the exact list of tools such a job must start with.

### Sign-in
Authorization code with PKCE (S256), in the system browser, back to llacer on this PC.

1. `POST /api/accounts/connect` makes a random 256-bit `state` and a PKCE verifier, keeps them in
   memory for 10 minutes, and returns the provider's address. A new one for the same provider replaces it.
2. The page shows it as a link. The desktop app already opens outside links in the system browser.
3. The provider returns to `GET /oauth/callback`. The server checks `state`, uses it up, swaps the code for
   tokens, and shows a fixed page: "Connected. Go back to llacer."

**The callback is a deliberate exception.** It changes something with a GET, no cookie and no `x-llacer`
header, because the system browser isn't signed in to llacer when the desktop app is used. Its guards:
- the 127.0.0.1 listener only (404 elsewhere), with the usual host check;
- a `state` that's unknown, used or over 10 minutes old changes nothing;
- the page never repeats anything from the address, runs no script (`default-src 'none'`) and isn't cached.

Redirect addresses use the port in use: `http://127.0.0.1:<port>/oauth/callback` for Google and
`http://localhost:<port>/oauth/callback` for Microsoft.

**Scopes.** Only for the services ticked, plus who the account is:
- Google: `openid email`, `gmail.readonly`, `calendar.readonly`, `contacts.readonly`.
- Microsoft: `openid profile offline_access`, `Mail.Read`, `Calendars.Read`, `Contacts.Read`.

What was really granted is kept, since a user can untick one at Google. A missing one reads "Not allowed".

### Read-only, enforced in code
All account traffic goes through `account-api.ts`. It has one `GET` function with a fixed list of hosts and
paths, and refuses anything else, redirects included. The only `POST`s are to the providers' token and revoke
addresses. A test pins the scopes, hosts and paths, and says that changing them is a security decision
(as `connectors.test.ts` does). No attachment path is on the list.

### Stored credentials
A new file, `accounts.json`, in the app folder. Never the vault, `config.json` or `research.json`.
- Plain: provider, email address, a short account key, services allowed, state, when it was connected.
- Sealed: the refresh token, and the user's own client id and secret. Access tokens stay in memory only.

| Where llacer runs | How they're sealed |
|---|---|
| Windows (desktop app, `llacer serve`, background task) | DPAPI for the signed-in Windows user, through a small PowerShell script. The secret goes over stdin, never as an argument |
| macOS, Linux | Not encrypted. The file is mode 0600, and Settings and SECURITY.md say so plainly |

- On Windows there's no fallback: if DPAPI fails, connecting fails and says why.
- DPAPI protects a copied folder, a backup, and other users of the PC. It doesn't stop malware running as the user,
  which SECURITY.md already rules out.
- Turned down: Electron's `safeStorage` (only in the desktop app) and the vault's key (scheduled runs would stop
  while it's locked).

Tokens and codes never appear in a log, an error, a prompt, a tool result or an API response. The email address is
returned only to this PC's Settings, and isn't logged.

### Checking, expiry and disconnecting
- **Check** makes one small read per service and says what's wrong with each, for example "Turn on the Gmail API
  in your Google Cloud project."
- **Expired or revoked** (`invalid_grant`): the account is marked `expired`, its sources are skipped with a
  `problem`, and Settings shows **Reconnect**. Other sources go on. A network failure isn't an expiry.
- **Reconnect** must return the same account. A different one is refused: "That's a different account. Disconnect
  this one first."
- **Disconnect** turns off the provider's sources in every vault, then deletes the stored credentials. Entries, ledger
  and cursors stay. At Google it also revokes the access. If that fails, it still deletes them and says where to
  remove llacer at Google. Microsoft has no such call, so it always says where.
- Microsoft replaces the refresh token on each use. The new one is saved before the access token is used,
  and one account never refreshes twice at once.

### Keeping existing progress
The ledger and cursor called `gmail` belong to whichever mailbox the Claude connector read. llacer
finds out whether the connected account is the same one, and doesn't assume it.

- **An account key** (8 hex characters, from the provider and its stable user id) identifies an account.
  `Cursor` gains `account`: whose plain-named ledger this is.
- **First read in a vault**, when `account` isn't set and the ledger isn't empty: look up the 20 newest refs in the
  connected account. Gmail: any one found means the same mailbox. Calendar: more than half, because an invitation has the
  same id in every guest's calendar. If the lookup itself fails, the source is skipped until it works.
- **Same account, or an empty ledger:** it takes over the plain name, with refs as they are today.
- **Another account:** ledger and cursor `gmail-<key>`, and refs `gmail:<key>.<threadId>`. Nothing collides.
- **Repeating events:** a connector may have recorded the series id or the single event's id, and the date in either time zone. An
  event counts as seen when any of those forms is in the ledger.

So this works even if the connectors' ids turn out to differ from the API's: the account is then treated as
another one. The cost is that old mail is reviewed again, and `research_lookup` and the prompt still keep out
what's in the journal. The owner should check this on a real account before release (see the plan).

The `research` skill in sessions outside llacer keeps working on the plain-named ledger, with the same lock.

### Contacts from an account
Contacts go through the existing importer, so hand edits still win and disagreements still become to-dos.

- **Google:** each person is written as the vCard Google would export, then parsed by `parseVcards`. Keys and
  labels come out the same as an export's, and no UID is set. Records made from an export are matched, not repeated.
- **Outlook:** a contact's key is `uid-outlook-<hash of its id>`, and records match by name.
- **Main and second address books.** If the vault already has contacts from Google or an export, Outlook is imported with
  `append_only`, and only contacts that changed. Otherwise Outlook is the main one.
- A main address book is imported whole whenever anything in it changed. Part of it would look like deleted cards.
- Each has a ledger of its own (`google_contacts`, `outlook_contacts`) that only says what changed since last time.
- `ImportOptions` gains `book` ("Google Contacts" by default), used in summaries, source titles, private notes and
  to-dos, which all say "Google Contacts" today.

### API (this PC only; 404 elsewhere)
| Route | Does |
|---|---|
| `GET /api/accounts` | Accounts, whether each provider has a registration, how credentials are stored |
| `PUT` / `DELETE /api/accounts/client/google` | Saves or removes the user's own client id and secret. They're never returned |
| `POST /api/accounts/connect` | `{provider, services, reconnect?}` → the sign-in address |
| `POST /api/accounts/<id>/check` | Checks each service now |
| `DELETE /api/accounts/<id>` | Disconnects |
| `GET /oauth/callback` | The browser's return (above) |

`ResearchSource` gains `account` (`{id, email, state}`). `connector` stays, and means "through the Claude account".

## Edge cases
- **Signing in fails, is refused or is closed:** nothing is stored. The setup panel says so and offers to try again.
- **llacer restarts during sign-in:** the `state` is gone. The page says to start again.
- **Google app left in "Testing":** Google ends the sign-in after 7 days. The setup steps say to publish the app,
  and an expiry within 8 days of connecting repeats that advice.
- **A work or school blocks the app:** "Your organization's admin has to approve llacer."
- **App folder copied to another PC, or DPAPI can't open it:** the account shows as expired, with Reconnect.
- **Rate limits (429, 5xx):** the wait the provider asks for, up to three tries, then the source is skipped with a reason.
- **Mail that arrives in a reviewed thread:** passed over, as today, since the ref is the thread.
- **An event across two windows:** the same ref, so it's reviewed once.
- **Changing the default vault:** accounts belong to the PC, and switches to the vault. A new default vault starts with all of them off.
- **Disconnecting during a run:** that source ends with a reason and the run goes on.
- **A vCard folder and Google Contacts both on:** both run. An export that was already imported isn't imported again.
- **A container, or Settings from another device:** Research settings aren't served there, so accounts can't
  be connected. `docs/container.md` says so.

## Tests that prove it
None touches the network: a fake `fetch` stands in, and the data is invented.

| Test | Proves |
|---|---|
| `test/accounts.test.ts` | No token or secret in plain text in `accounts.json` on Windows; 0600 elsewhere; a DPAPI failure stores nothing; one refresh at a time; a rotated token is saved |
| `test/account-signin.test.ts` | PKCE and `state`; used, unknown and old states change nothing; 404 on the HTTPS, proxy and link listeners; the page repeats nothing; reconnecting as another account is refused |
| `test/account-api.test.ts` | Pinned scopes, hosts and paths; only GET; redirects refused; no token in an error or log |
| `test/google.test.ts`, `test/microsoft.test.ts` | Paging, what's left out, text and link cleaning, limits, retries, "nothing older" |
| `test/research-accounts.test.ts` | The same connected account runs with the fake Claude Code and the fake API client, with nothing changed between; more than 40 items; empty windows make no job; cursor only moves when done; same and different account; repeating events; expiry skips only its source; never both routes |
| `test/research-run.test.ts`, `test/connectors.test.ts` | The Claude route is unchanged; `research_open` exists only in account mail jobs and opens only the batch's refs, 20 at most; no email subject in an entry's sources |
| `test/contacts-import.test.ts` | The same invented person as an export and from the People API gives one record; Outlook as a second book replaces nothing; texts name the right address book |
| `web/test/accounts.test.tsx`, `web/test/research.test.tsx` | Setup steps, states, Reconnect, Disconnect, and what each source row says |

`npm run check`, `npm run web:build` and `npm run check:private` pass.

## Risks
- **Long-lived credentials (high).** llacer now holds tokens that can read a whole mailbox. Guards: read-only scopes, one
  GET-only client, sealed storage on Windows, no token leaving the server. macOS and Linux rely on file modes.
- **Setup is long (high).** A Google Cloud project is a lot to ask, even with steps. The Claude route stays for those who prefer it.
- **Prompt injection (medium).** Mail is written by others. The job gains only `research_open`, limited to its batch,
  with no way out. The worst case is still a wrong entry, which the user can take out.
- **A new route without a cookie (medium).** `/oauth/callback`, guarded as above.
- **Repeated entries (medium)** if ids differ from the connectors'. See "Keeping existing progress".
- **Provider rules, not verified.** Google's and Microsoft's documentation couldn't be reached while writing this. What's said
  here about verification, the 7-day limit, redirect paths, scopes and consent is from general knowledge.
  Step 1 of the plan checks it.
- **One Microsoft registration for everyone (medium).** If it's deleted or blocked, every Microsoft account stops until a
  release has a new client id. Work and school accounts may need an admin's approval, more so while the publisher isn't
  verified. The registration gives the owner no access to anyone's mail: tokens go only to the user's own PC.
- **The issue closing early (low).** See "Two pull requests, one issue".
- **Merge with #154 (low)**, which moves research's AI choices to the AI page and opens the desktop app's Settings in its
  main window. Both change `web/src/SettingsPages.tsx`, and the note "Gmail and Calendar still need Claude Code" sits on a
  control #154 moves. Whichever lands second adapts.
