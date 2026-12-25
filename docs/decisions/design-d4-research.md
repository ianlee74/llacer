# Design D4, phase 6: research inside the app

Follows [phase 5, the Settings window](design-d4-settings.md). **Built:** research runs inside llacer on this PC, with no Claude session or scheduled task open. Server: `src/server/research.ts` (the run), `research-mcp.ts` (a job's tools), `src/agent/connectors.ts` (Gmail and Calendar), `research-prompt.ts`, `src/core/review-line.ts` (the 80% rule), `claude-usage.ts`. Page: `web/src/Research.tsx`, and Settings → Research.

**Overrides [0145](0145-web-search-tools.md)**, which turned down "research runs in the chat". It still doesn't run in the chat: that keeps its own tools, without research's. It runs beside it, on a lane of its own, with its own prompt and tools. What changed is that the owner wants it to run by itself, and it only did while a Claude Code task was open.

**How a run goes**
- The server scans, and keeps the lock, ledger and cursors. Claude only judges: 12 items a job, in a fresh process that keeps nothing. Each item goes in the ledger as it's dealt with, so a crash loses at most the item in hand. A run is at most 24 jobs, and the next one goes on from there.
- What Claude leaves out is given to it once more, then set aside as `deferred`.
- Contacts take no Claude: the importer merges them, and asks where two records disagree.
- **One lock with sessions outside llacer** (`lock.json`). Each waits for the other. After a restart llacer takes back only a lock from its own run.
- Pausing lets go of the lock and keeps the run. A scheduled run waits while someone uses Claude or llacer, and stops at 80% of the Claude limits; one the user starts, at 90%. If the usage can't be read, scheduled runs wait.

**What it reads: only what was added in Settings.** The vault's `sources.yaml` lists a whole home folder by default, which nobody agreed to here, so llacer takes only its reading rules (whose commits, what to skip). Git can also be read through a GitHub account (below). Sources, folders and the schedule are this PC's, in the app folder's `research.json`. Sessions outside llacer still use `sources.yaml`.

**The 80% rule**
- Research gives each find 0 to 100. At the line or above it's added; below, it waits with one question. Older entries count as 90 (high), 65 (medium) or 35 (low).
- **Private and sensitive finds always wait**, however sure it is, and the card says so: "private or sensitive, so it waits for you".
- **The line tunes itself.** After every 5 answers it looks at the last 10: 80% or more kept, 2 points down; under half, 2 up. Each added item that's taken out: 4 up. It stays between 65 and 95. Setting it by hand turns tuning off and starts the count over.
- Answers are in the vault's `.llacer/research/decisions.jsonl`, which isn't encrypted, so a private find leaves only its id there, and no reason in `rules.md`.

**Security: the tools are the guard, not the prompt.** Emails, invitations, commit messages and file names are written by other people. The prompt says to treat them as data, but nothing relies on it.
- **A job's token opens five tools of its own at most:** look up public topics and entries, add an entry, skip items, and for Gmail and Calendar say what was seen and done. None of llacer's other tools exist there, and once the job is over the token opens nothing.
- **It never sees private data**, even while the vault is unlocked, or that any exists.
- **It has no way out:** no web, files or shell. Web addresses are taken out of what it writes, and pictures in entries aren't loaded.
- What's left: a crafted email could get a wrong entry added. It shows in the Research tab, and one click takes it out.

**Gmail and Google Calendar: the signed-in Claude Code's connectors**
- Tried first, by listing tool names only. Claude Code loads connectors only without `--strict-mcp-config`, and then all of the account's, with every tool, sending included. Those calls don't pass through llacer. So:
  1. Before each job llacer asks Claude Code what the account has (no model runs).
  2. Other connectors are blocked, and every tool that isn't on the list is denied by name, which hides it from Claude. `dontAsk` refuses the rest.
  3. The job is stopped unless it starts with exactly the expected tools.
- **Allowed.** Gmail: `search_threads`, `get_thread`, `get_message`. Calendar: `list_calendars`, `list_events`, `get_event`, `search_events`.
- **It fails closed.** A missing tool, a new one or no answer: that source is skipped, and Sources says why. A new tool stays blocked until someone has looked at it and added it to a list in `connectors.ts`. `test/connectors.test.ts` pins this.
- Both are off until they're turned on. With only an API key they can't be read this way, and Settings says so. An account connected in llacer is read by llacer instead, with any model ([0156](0156-connected-accounts.md)).
- It goes through a week at a time, newest first. The cursor moves only over what the job says it finished.

**Git through a GitHub account** ([#157](../specs/157/spec.md)). `src/core/git-hosts.ts` (GitHub), `src/server/git-accounts.ts` (connections and cache), `web/src/GitAccounts.tsx`.
- **llacer's server fetches, not Claude.** A connector would hand Claude the sign-in and more than commits. The server asks for the user's own commits only, keeps dates and first lines, and gives Claude the same small batches as from a folder.
- **Sign-in: a pasted fine-grained token** (the owner's choice, 2026-12-25). GitHub itself keeps it read-only, and there's nothing to register. The price: one token for each owner, it expires, and it can't reach repositories where the user is an outside collaborator. Turned down: the GitHub CLI's sign-in, which can usually write; and a GitHub App, which someone has to maintain (it can still come, behind the same interface).
- **Beside folders, not instead of them.** Unpushed work, other branches and local-only repositories are only in a folder.
- **Others' repositories are left out until chosen**, because commit messages go to Anthropic.
- **One item for a repository and day, however it's seen.** A checkout is matched to a repository by its remote, else by a commit both have. An item has every reference it goes by: each checkout's path, the name on GitHub, and GitHub's id, which survives a rename. The ledger line gets `ref` and the others in `also`; any of them counts as seen. Lines from before have a path only: the first scan that recognizes one adds the other references, as `{ref, same_as}`. When that folder is gone, its name decides, if only one repository has it. The ledger is still only added to, and older versions still read it.
- **A cache, read by the scans.** It's brought up to date once a run, some repositories at a time; one where nothing was pushed takes no request. Looking back in small batches would otherwise ask GitHub for everything each time.
- **The token isn't encrypted yet**, like the saved API key. `src/core/credentials.ts` is the one place to change that.
- **Not verified:** a real token. GitHub's docs couldn't be opened from where this was built, so the expiry header, the prefilled token page and whether `since` goes by commit date are from memory; llacer works without the first two, and looks 90 days further back because of the third.

**Found on the way:** `exifr` leaves photo files open, and Node 26 ends the process when it finds one. llacer now reads the bytes itself. This hit research outside the app too.

**Turned down:** research in the user's chat; the chat's tools with a longer deny list (a tool added later would be open by default); Google's own API (a Google project and sign-in to maintain; since built, see [0156](0156-connected-accounts.md)); reading documents' contents.

**Not verified:** a run on a real mailbox or calendar. That's left to the owner. Only the tool names were read.
