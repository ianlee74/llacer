# Security

llacer holds people's private lives, so security reports are welcome and taken seriously.

## Reporting a vulnerability

Please report it privately, not in a public issue: use **Report a vulnerability** on the
repository's **Security** tab (GitHub's private vulnerability reporting). Include what you found,
how to reproduce it, and what an attacker could do with it. Use invented data in any example
(see [CONTRIBUTING.md](CONTRIBUTING.md)), never your own vault.

You should get a first answer within a week. Fixes go to `main`, the only supported version.

## Threat model

### What llacer protects, and from whom

- **Private entries from anyone who gets the vault's files.** That covers a stolen laptop, a
  sync service, a backup, or a cloud host's storage.
- **The server from other people on the network.** That means other devices on the LAN or VPN,
  and the internet if it's exposed through a proxy.
- **The server from websites in your own browser.** DNS rebinding and cross-site requests.

It doesn't protect against malware running as you on the machine that runs `llacer serve`, or
against someone who has your passphrase and a passkey. It also can't protect what you choose to
send to Anthropic (below).

### What's encrypted

| What | How |
|---|---|
| Private entries (`private/**/*.md.age`), contacts' private notes (`*.private.md.age`), and the edit history of private entries | [age](https://age-encryption.org), to the vault's X25519 key. Encrypted before they're written. |
| The vault's key (`.llacer/identity.age`) | age with your passphrase (scrypt). The passphrase is never stored, and a lost passphrase can't be recovered. A new vault's passphrase can be generated for you (a recovery passphrase, 120 bits, shown once). |
| Passkey unlock (app folder: `passkey-unlock.json`, `passkey-unlock/<vault>.age`) | Each passkey set up to unlock gets its own X25519 key, wrapped (age, scrypt) with the passkey's [PRF](https://w3c.github.io/webauthn/#prf-extension) secret, plus your llacer PIN if you gave that passkey one; each vault's key is encrypted to those passkeys' keys. The PRF secret comes only from the authenticator, after its own user verification, so these files open nothing without it. The PIN isn't stored. |
| Connected accounts' sign-ins, on Windows (app folder: `accounts.json`) | The refresh token, and your own Google client ID and secret, with Windows' data protection (DPAPI) for your Windows account. That covers a copied folder, a backup and other users of the PC, not malware running as you. The email address, what you allowed and when you connected are plain. |
| Remote traffic | TLS: llacer's own certificate, or the reverse proxy's when `LLACER_BEHIND_PROXY` is set. The reference setup also keeps it inside a VPN. |

Not encrypted, by design:

- A Claude API key saved in Settings → AI (app folder: `anthropic-key`), readable by your user account
  only where the system supports file modes. `ANTHROPIC_API_KEY` works instead of saving one.
- Connected accounts' sign-ins on macOS and Linux (`accounts.json`): a file only your user account can read
  (mode 0600). Whoever gets that file can read the connected mailbox until you disconnect.
- The public tier: entries, topics, to-dos, drafts and project pages, as Markdown, so you can
  read them in any editor.
- The search index (a cache outside the vault). It covers the public tier only. Private entries
  are indexed in memory, only while unlocked.
- File names and folder layout. A private entry's file name gives its date and time and an id,
  not its title.

### What the server sees

`llacer serve` is one process that owns the vault:

- It reads the public tier whenever it runs.
- It sees private entries only while the private tier is unlocked. Unlocking decrypts the key
  in the server's memory for the unlock window: the vault's `unlock_ttl_minutes` (15 by
  default) on the PC, `LLACER_REMOTE_UNLOCK_MINUTES` (5) from another device. A window that runs
  out while you're busy (you typed, tapped or talked in the web app in the last minute, or a reply
  is on its way) is extended 3 minutes at a time instead, for vaults on this computer. When it
  ends, or you press *Lock now* (which never waits), the key is dropped, and the web app hides
  any private conversation it's showing until you unlock. A remote unlock also needs a passkey check
  with user verification from the last 60 seconds. Five wrong passphrases lock unlocking for a
  minute.
- Unlocking with a passkey: the server checks the passkey's answer (a fresh challenge, user
  verification: the device's own PIN, face or fingerprint) before anything else. The llacer PIN is
  optional, per passkey, and can be added, changed or removed later with the passkey and the current
  PIN. Without one, anyone who can pass the device's check can unlock (on a PC, Windows Hello's PIN
  is the Windows sign-in PIN); with one, they also need it. Guessing PINs takes the authenticator
  every time, and five wrong PINs in a row delete that passkey's wrapped key (the recovery
  passphrase sets it up again). From another device the passkey's answer is the passkey check a
  remote unlock needs. The PRF secret and PIN pass through the server's memory like the passphrase,
  and are never written or logged.
  Setting up a passkey needs the recovery passphrase, even while unlocked. On the PC, passkeys need
  a host name, so the web app opens at `localhost` (the same 127.0.0.1 listener).
- Your passphrase passes through its memory during an unlock. From another device it arrives
  over TLS. It's never written anywhere or logged.
- While locked, every API leaves private entries out (counts, titles, dates, search hits, graph
  nodes). Explore's responses and Claude's tools say only how many are hidden. Today says, for the day it's
  asked about, whether there are any (`has_private` in `/api/work/today`: yes or no, not how many, at
  what time or what they are), so it can offer to unlock. Someone signed in could ask day by day, and so
  learn which days have private entries, which the files' names already show to anyone with the vault's
  folder (above). `/healthz` says nothing about the vault at all.
- It keeps the chat's job queue and the API engine's conversation history in memory, and drops
  them after 15 minutes idle (an hour for a finished job's events).
- Converse's history (each conversation's messages and replies, for reopening it later) is kept in
  the app folder. A conversation that touched private data (a tool ran while unlocked, or it wrote
  something private), or that you made private (**Make private**, also before its first message),
  is age-encrypted to the vault's key from then on, earlier turns and its title
  included: it's listed by date only, and reading it needs an unlock. Others are plain JSON.
  Deleting a conversation removes its files.
- The app folder (`LLACER_DATA`), never the vault, holds:
  - the passkeys' public keys;
  - passkey unlock's wrapped keys (above);
  - sign-ins, stored as hashes of their cookies;
  - the pending enrollment link, as a hash;
  - `unlock.log`;
  - the PC's browser sign-in code (mode 0600);
  - `voice/`, if you set voice up: the whisper.cpp program and the models you downloaded;
  - `server.json`, with the local worker's token;
  - Converse's history (`conversations-<hash of the vault path>/`; private conversations encrypted);
  - `research.json`: research's sources, folders, GitHub accounts (without their tokens) and schedule, and its last run's counts (never of private finds);
    `research-photos.json`: dates and places of the photos in the folders you added;
    `research-git/`: the repositories your GitHub accounts list, and your commits' dates and first lines;
  - `credentials/`: the GitHub tokens (not encrypted, on Windows either; see *Research*);
  - `accounts.json`: the Google accounts you connected (above). Access tokens are kept in memory only.
- Logs (stdout, `unlock.log`) hold audit events: what happened, when, from where, and which
  passkey. They never hold request paths, vault content, passphrases, cookies or tokens.

Who can reach which part:

| Listener | Who it is | Signs in with | Reaches |
|---|---|---|---|
| `http://127.0.0.1:<PORT>` | This PC (or, in a container, the container itself) | The launch link's cookie | Everything, including `/mcp`, `/worker/*`, `/signin`, `/api/passkeys/link`, `/api/accounts` and `/oauth/callback` (which takes no cookie, see below) |
| HTTPS on the public name (`LLACER_PUBLIC_ORIGIN`) | Another device | A passkey | The web app and `/api`, not `/mcp`, `/worker/*`, `/signin`, `/api/passkeys/link`, `/api/accounts` or `/oauth/callback` |
| Plain HTTP from a TLS-ending proxy (`LLACER_BEHIND_PROXY`) | Another device, whatever address the proxy connects from | A passkey | The same as HTTPS |

On every listener:

- Only the expected `Host` is answered (DNS-rebinding protection).
- Requests that change something need the `x-llacer: 1` header on top of the cookie (CSRF). The one
  exception is `/oauth/callback`, where the browser comes back from connecting an account. It takes only a
  random value that llacer made for that sign-in, once and within 10 minutes, and its page repeats
  nothing from the address.
- Remote sessions use a `__Host-` cookie that's `HttpOnly; Secure; SameSite=Strict`, and
  remote responses carry HSTS.

Behind a proxy, llacer trusts the proxy's `X-Forwarded-Proto` to refuse anything that wasn't
HTTPS, and records its `X-Forwarded-For` in the audit log. Neither ever grants access. See
[docs/container.md](docs/container.md).

The PWA's service worker caches only the app shell (scripts, styles, fonts, icons). It never
caches `/api`, so a lost or offline phone holds no vault data in its cache.

### Research

Research (Settings → Research, on the PC itself only) goes through sources you turn on and adds
entries to your default vault. Everything is off until then.

- **What it reads.** Only the folders you add: your commits' dates and messages, photos' dates and
  places, documents' names and dates (it doesn't open them), and contact exports. Gmail, Google
  Calendar and Google Contacts, if you connect a Google account. Without one, Gmail and Google Calendar, if
  you turn them on, through the connectors of your signed-in Claude account. Never both for one source. And the
  GitHub accounts you connect: the dates and first message lines of your own commits, on each repository's
  default branch. Repositories that aren't yours are left out until you choose them.
- **Where that goes.** To Anthropic, to be summarized, like what you write in a chat (contacts don't: llacer
  imports them itself). Nowhere else: a research job has no web, files or shell, and nothing that
  can send.
- **Other people wrote much of it**, so it may try to give Claude instructions. The prompt says to treat it
  as data, but the guard is the tools a job has: look up public topics and entries, add an entry,
  skip an item. It can't change or delete anything, and never sees private data, even while
  the vault is unlocked. Web addresses are taken out of what it writes. What a crafted email could
  still do is get a wrong entry added; it shows in the Research tab, where you can take it out.
- **A connected Google account is read-only**, by what you allow at Google (`gmail.readonly`,
  `calendar.readonly`, `contacts.readonly`) and in llacer's code: one function that can only read, from a
  fixed list of addresses, with no attachments among them. llacer finds the emails and events itself and
  gives the model who each email is from and to, its subject, date and a short preview, and events with up to 1,000 characters of
  their description. The model can read the text of an email only if it's in the batch it was given, 20 at most. Web
  addresses are taken out first, so sign-in and reset links stay on the PC. Tokens never go into a prompt, a
  log or an answer of the server. Disconnecting deletes the sign-in and ends llacer's access at Google; if
  Google can't be told, Settings gives the page to do it on.
- **Gmail and Calendar through your Claude account are read-only too.** Claude Code gives a job every connector on your account, so
  llacer lists them before each job, blocks the others, and denies by name every tool but these:
  `search_threads`, `get_thread` and `get_message` for Gmail; `list_calendars`, `list_events`,
  `get_event` and `search_events` for Calendar. A job that starts with any other tool is stopped. If a
  connector's tools change, that source is skipped until an update of llacer has checked them. These
  calls go from Claude Code to Google, not through llacer, so llacer relies on Claude Code to keep to that list.
- **A GitHub token goes to `https://api.github.com` only**, from llacer's server, and never to Claude, a log, an
  error message or the web app. llacer only sends `GET`, and only asks who you are, which repositories the token
  reaches, and for lists of your commits; a redirect to anywhere else isn't followed (`src/core/git-hosts.ts`).
  - llacer takes fine-grained tokens only, because GitHub itself can keep those read-only. It **can't check** what a token
    may do, so give it *Contents: Read-only* and nothing else.
  - *Contents: Read-only* includes the code. llacer doesn't ask for it, but whoever gets hold of the token could.
  - Disconnecting deletes the token and what was read with it from this PC. Delete the token at GitHub too: llacer can't.
- **Private and sensitive finds always wait for you**, however sure research is. Private ones are encrypted, and
  while the vault is locked nothing says whether there are any.
- **Not encrypted**, in the vault's `.llacer/research/`: which items were reviewed (email and event ids,
  file paths, repositories' names) with a short note, your answers, and the rules it learned. A private find leaves only ids there.
- **Not encrypted either**, in the app folder, in files only your user account may read (where the system has such permissions):
  `credentials/`, the GitHub tokens, like the saved API key; and `research-git/`, the dates and first lines of your commits, those
  in private repositories included. Someone who can read your files can read these.
- To leave room in your Claude limits, llacer asks Anthropic's usage page how much is used, with
  Claude Code's own sign-in. That token goes to `api.anthropic.com` only and is never stored or logged.

### What goes to Anthropic

Both chat engines send the conversation to Anthropic:

- your messages, and the photos you send with them (shrunk, and without their EXIF data, location
  included, which the browser drops before uploading);
- llacer's system prompt (built from `skills/`);
- the results of the tools Claude calls. These can include vault content, and private entries
  only while the private tier is unlocked;
- when the chat looks something up on the web, the search queries and the addresses of the pages to
  read (see *Web search* below).

With Claude Code that's under your Claude subscription's terms; with `ANTHROPIC_API_KEY`, under
the API's. A `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) is a sign-in to your own
subscription: it's for your own llacer only. Anthropic doesn't allow routing other people's
requests through a Claude subscription, so an instance that serves other people needs API keys. The API key is used only after you approve it for a conversation, and it's never
passed to Claude Code. Research sends what the sources you turned on give (above). Explore, Projects and the rest of the app don't send anything to Anthropic.

### Others who can see things

- **Your browser's speech service.** In a browser, voice input uses its Web Speech API, and some
  browsers send the audio to their vendor's servers for recognition. The desktop app doesn't: there,
  and in a browser with "Transcribe on this PC" turned on (Settings → Voice), speech is turned into
  text on the PC llacer runs on, by [whisper.cpp](https://github.com/ggml-org/whisper.cpp). From
  another device the audio travels to that PC over llacer's own connection. It's held in memory for
  the seconds that takes and never written to a file, the vault or the log. If the PC can't do it,
  voice stops working; it never falls back to the browser's service.
- **GitHub and Hugging Face, once, for voice on the PC.** Nothing is downloaded until you press
  Download in Settings → Voice (on the PC itself only). They then see a request for the whisper.cpp
  program and the model from your IP address. Each file is pinned to one version and thrown away
  unless its SHA-256 matches the one in llacer's code (`src/server/voice.ts`). The program runs under
  your user account, answers on this PC only (127.0.0.1) at an address with a random secret in it,
  and stops with llacer or after 10 minutes without use.
- **Web search and the sites it reads.** The chat can search the web and read pages: by default with
  Claude Code, and with the API key only when `LLACER_WEB=on`. Anthropic and its search provider see
  each query, and a site sees that its page was read. With the API key, Anthropic's servers fetch
  the pages; with Claude Code, assume the computer running llacer does, so the site sees its IP
  address. llacer is told to keep private entries, ID numbers, contact details, and health and money
  details from the vault out of queries and addresses, and to treat pages as data, never as
  instructions. Those are instructions to the model: nothing enforces them, and a page could still
  try to mislead it. Each query, and the site of each page read, shows in the chat.
  `LLACER_WEB=off` turns it all off (see [docs/configuration.md](docs/configuration.md)).
- **Google, if you connect an account.** It sees that your own registered app reads your email, calendar and
  contacts, when, and from which IP address. It isn't told what llacer makes of them.
- **GitHub.** The installed desktop app asks it once a day for the latest release (Settings → About
  and updates turns that off). Nothing about you or your vaults is sent with that. If you connect a GitHub account for
  research, GitHub also sees llacer list your repositories and your commits with your token, from your IP address, each time research runs.
- **A proxy or tunnel that ends TLS** (Cloudflare Tunnel, a cloud ingress) sees everything that
  passes through it, including the passphrase during a remote unlock. The VPN setup in
  [docs/remote-access.md](docs/remote-access.md) avoids that.
- **A cloud host** that runs llacer can, in principle, read its memory and storage. That includes
  an unlocked private tier. Hosting llacer there is a different trust decision from the home PC.
