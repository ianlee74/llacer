# 0156: Connected accounts (Google read by llacer itself, for any AI model)

Issue #156. **Built:** the user signs in to Google once, in Settings → Research, and llacer reads Gmail, Google Calendar and Google Contacts itself. Research then works the same with Claude Code, with an API key, or with an engine added later. Server: `src/core/accounts.ts` and `secret-box.ts` (what's stored), `src/server/account-signin.ts` (signing in), `account-api.ts` (the only way out), `google.ts` (what's read), `research.ts`. Page: `web/src/Accounts.tsx`. Microsoft follows in a second pull request.

**Overrides [phase 6](design-d4-research.md)**, which turned down "Google's own API (a Google project and sign-in to maintain)". The issue asks for exactly that, since Claude's connectors work only with Claude Code.

**Who registers the app** (the owner's choice, on the issue): each user makes their own free registration in Google Cloud, with the steps in Settings. Reading Gmail is a restricted scope, so an app shared by everyone would need Google's verification, and maybe a yearly paid assessment. A registration of llacer's own could take its place later; only the setup step would go.

**The server fetches, the model judges**
- The server lists a week's items, drops what the ledger has, and gives the rest to a job, 40 at most. The model gets no search or listing tool, so a crafted email can't steer what's read, and the cursor doesn't rest on the model's word. An empty week costs no job.
- Email goes in as sender, recipients, subject, date and Google's preview. **One more tool, `research_open`,** gives the text of one email of that batch, 20 at most. It exists only in those jobs.
- Web addresses are taken out before the model sees the text, so a sign-in or reset link never leaves the PC in it. Subjects aren't copied into an entry's sources: a public entry isn't encrypted.
- Contacts go to no model. Each person is written as the vCard Google would export and goes through the same importer, so records made from an export are matched, not repeated.

**Two routes, never both.** A connected account is always read by llacer, even once its sign-in has expired: it's skipped then, with Reconnect, and never read through Claude's connectors instead. Without an account, Gmail and Google Calendar can still go through the Claude account, with the same guards as before.

**Security**
- **Read-only twice:** by the scopes asked for, and by `account-api.ts`, which has one GET with fixed hosts and paths and refuses redirects. The only POSTs go to Google's token and revoke addresses. `test/account-api.test.ts` pins all of it: a change there is a security decision.
- **`/oauth/callback` changes something with a GET and no cookie**, because the system browser isn't signed in to llacer when the desktop app is used. Its guards: this PC's listener only, a `state` of 256 random bits that works once and for 10 minutes, PKCE, and a fixed page that repeats nothing from the address.
- **Stored in the app folder's `accounts.json`**, never the vault. On Windows the refresh token and the registration are encrypted with DPAPI, for the signed-in Windows user. If that fails, connecting fails. On macOS and Linux the file is only mode 0600, and Settings says so. Access tokens stay in memory.

**Keeping the progress research already made.** The ledger `gmail` belongs to whichever mailbox was read first. llacer looks up its 20 newest refs in the connected account. If it's the same mailbox (one email found, or more than half of the events, since an invitation has the same id for every guest), it goes on there and notes the account in the cursor. If not, that account gets a ledger of its own, `gmail-<key>`.

**Turned down:** search tools for the model; Electron's `safeStorage` (only in the desktop app); the vault's key for the tokens (scheduled runs would stop while it's locked); an unencrypted fallback on Windows; more than one account per provider; the chat reading these accounts (a separate security decision).

**Not verified**
- **Google's rules.** Its documentation couldn't be reached while this was planned or built, so there are no links here. From general knowledge: a desktop client may use a `127.0.0.1` address with any port and a path, and must send its secret; `gmail.readonly` is a restricted scope that an unverified app may still ask for after a warning; sign-ins of an app in "Testing" end after 7 days; `openid email` gives the address and a stable id. The addresses of the Google Cloud pages in Settings are from general knowledge too.
- **Whether the connectors' ids are the API's.** If they aren't, the account counts as another one and old email is reviewed again.
- **A real account.** Before a release, the owner should:
  1. Connect Google with the steps as written, on a PC where research has read Gmail before.
  2. See that `cursors.json` has `account` under `gmail`, with no `gmail-<key>`.
  3. Run research with Claude Code, then with only an API key: no reconnecting, no repeated entries.
  4. Export one contact as a vCard and compare it with what the People API gave.
