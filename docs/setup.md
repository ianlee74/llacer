# Setting up llacer

This guide covers running llacer from source, what lives where, and the optional extras. With the
[Windows app](https://github.com/ianlee74/llacer/releases/latest) you don't need the first two sections: its first
run makes the vault. The short version is in the README: `npm install`, then `node src/cli/llacer.ts setup`.

## Requirements
- **Node.js 24 or later.** llacer runs its TypeScript directly, so there's no build step.
- **Claude Code** (CLI) and/or **Claude Desktop**, signed in to your Claude account.
- **Windows** for some features: device location (`current_location`), local file and photo
  scanning during research, voice typing, and starting `llacer serve` at sign-in with `llacer service`.
  Everything else works on macOS and Linux.

## First run: `llacer setup`
```bash
npm install
node src/cli/llacer.ts setup        # or `npm link` once, then: llacer setup
```
1. **Vault folder.** This is where your markdown files go. Choose a folder you back up. A synced
   folder (OneDrive, Dropbox, iCloud Drive) works well, because llacer keeps its database outside
   the vault and writes files atomically. The default suggestion is `~/llacer`.
2. **Private tier passphrase.** It protects the key that encrypts private entries and contacts'
   ID numbers and private notes. It's never stored and can't be recovered, so keep it in a
   password manager. Setup offers to generate a strong one for you (a recovery passphrase, shown
   once); or choose your own, 12 or more characters (a few random words works well). Day to day
   you don't have to type it: in the web app's Unlock dialog, choose *Unlock with a passkey
   instead* to set up Windows Hello (or a security key, or your phone's passkey), optionally with a
   short llacer PIN on top (you can add or remove it later, under *Manage passkeys*).
   The passphrase is then for recovery, and for setting up another passkey.
3. **Default vault.** The folder is registered as a vault and made this computer's default (see
   *What lives where*), so the `llacer` commands and the MCP server find it without extra flags.
4. **Claude Code.** If the `claude` command is available, setup offers to register the MCP server
   at user scope. This runs `claude mcp add -s user llacer -- node <repo>/src/mcp/server.ts`, which
   serves every registered vault. A registration from an older setup that ends in `--vault <vault>`
   sees only that vault: setup offers to replace it.
5. **Skills.** In a Claude Code session, run `/plugin marketplace add ianlee74/llacer`, then
   `/plugin install llacer@llacer-local`.
6. **Claude Desktop** (optional). Setup prints a snippet for `claude_desktop_config.json`
   (Settings → Developer → Edit Config).

Run `llacer setup` again at any time. It keeps an existing vault and private key, and asks
before replacing an existing Claude registration. Pass `--vault <path>` to skip the first question.

## What lives where
| What | Where |
|---|---|
| Your data | The vault folder: `journal/`, `private/`, `topics/`, `todos/`, `templates/`, `.llacer/` |
| Private key | `<vault>/.llacer/identity.age`, encrypted with your passphrase |
| Research settings | `<vault>/.llacer/research/sources.yaml` and `rules.md` |
| This computer's settings | `config.json` in `%USERPROFILE%\.llacer` (Windows), `~/.config/llacer` (Linux) or `~/Library/Application Support/llacer` (macOS). Override the folder with `LLACER_DATA`. On Windows it isn't in AppData because programs started by the Claude desktop app (a packaged app) have their AppData writes redirected to a private copy that other programs can't see. Older versions used `%LOCALAPPDATA%\llacer`, and the first run copies its files across. |
| Search index (a cache) | The same app folder on Windows (`index-<hash>.sqlite`), `~/.cache/llacer` elsewhere. Override with `LLACER_INDEX`. Safe to delete; it's rebuilt. |

llacer uses `--vault <path>` (one folder), else `$LLACER_VAULT` (one folder), else the registered
vaults, else `~/llacer`.

## More vaults: personal, work, demo

Keep separate vaults and read them together:

```bash
llacer init "D:\Work\llacer" --name Work
```

That creates the vault (with its own private-tier passphrase; using the same one as another vault
lets one unlock open both) and registers it. A generated passphrase is remembered under the default
vault's key, and the passkeys you unlock with open the new vault too. *Settings → Vaults → A folder on
this one → Create a new, empty vault there* in the web app does the same, and shows the generated
recovery passphrase once. `llacer vaults add <folder>` registers an existing
vault; `llacer vaults default work` sends new entries there; `llacer vaults disable demo` leaves a
vault out of reads unless a tab picks it. In the web app, the masthead's vault picker chooses what
each tab reads, and **Settings → Vaults** does the rest. See *Vaults* in
[configuration.md](configuration.md).

A vault on another computer (a work laptop running its own `llacer serve`): set
`LLACER_LINK_LISTEN=4824` there, make a connection code with `llacer link add --name "Home PC"`
(or **Settings → Vaults → Let another computer connect**), then on this computer:

```bash
llacer vaults connect "http://192.168.1.30:4824#llk1.…"
```

It reads like a local vault: its index (titles, dates, tags, links) is kept here and current while
the laptop is on; texts, searches and changes go to the laptop. Give its passphrase when asked
and unlocking your own vault unlocks it too. See *Vaults on other computers* in
[configuration.md](configuration.md).
Every setting and environment variable is listed in [configuration.md](configuration.md).

## Optional: remote access
To use llacer from your phone or a laptop away from the PC, see
[remote-access.md](remote-access.md): a VPN into your home network, an HTTPS name on your own
domain with a Let's Encrypt certificate, passkeys (`llacer passkey add`), and `llacer service
install` to start `llacer serve` at Windows sign-in.

## Optional: research sources
The `research` skill mines your own sources for things worth remembering and writes linked
journal entries. Edit `<vault>/.llacer/research/sources.yaml` to choose what it looks at:
- **Gmail and Google Calendar.** Connect the Gmail and Google Calendar connectors in Claude
  (claude.ai → Settings → Connectors); Claude reads these through your connectors. Research inside llacer
  can read them without Claude's connectors: see [Connect Google](#optional-connect-google).
- **Git repositories** (`git.roots`). Folders that contain your checkouts. Only commits by your
  `git config` identity count. List employer repositories under `work_paths` to keep their
  summaries high-level.
- **Photos** (`photos.roots`, `photos.takeout_roots`). Your Pictures folder and any Google Photos
  Takeout exports. Run `llacer index-photos` once to build the metadata index.
- **Files** (`files.roots`). Documents to scan for dated events (Windows).
- **Contacts** (`contacts.paths`). vCard (`.vcf`) exports, for example from contacts.google.com.

Nothing in `sources.yaml` is uploaded. Claude reads what it needs through llacer's tools. The skill reads
repositories from folders only; what research inside llacer reviewed through GitHub isn't offered to it again.

## Optional: GitHub for research
Research inside llacer (Settings → Research) can read your commits from GitHub.com, so repositories
that aren't on this PC count too, and new ones by themselves.

1. In **Settings → Research → Git repositories**, choose **Connect GitHub…**, then **Open GitHub's token page**. Make a
   [fine-grained personal access token](https://github.com/settings/personal-access-tokens):
   - **Resource owner:** you, or an organization.
   - **Repository access:** *All repositories*, so new ones are included.
   - **Permissions:** *Contents: Read-only*, and nothing else (GitHub adds *Metadata* itself).
2. Paste it and choose **Connect**.
3. **Choose repositories…** says what's read. Yours are included. Those of organizations and other people are left out until you
   choose, because commit messages go to Anthropic to be summarized. For an employer's, pick *High-level only* or leave them out.

Good to know:
- **One token covers one owner.** For an organization, connect again with a token made for it. The organization may have to
  approve the token first, or may not allow them at all.
- **Not reachable with a token:** repositories where you're an outside collaborator, or a collaborator on someone else's. Add a
  folder for those.
- **Only the default branch, without merges.** Add a folder for work that isn't pushed or merged yet. A day that's in both is one item.
- **Old email addresses.** GitHub knows your commits by email. If some are missing, add the address you used then under GitHub's
  Settings → Emails.
- **When the token expires,** Settings warns 14 days ahead. Make a new one, or renew it at GitHub, and paste it under **Reconnect…**.
  Choices and history stay.
- The first run asks GitHub about every repository, and may have to go on in the next runs if there are very many.
- The token is kept in a file in llacer's app folder. It isn't encrypted ([SECURITY.md](../SECURITY.md#research)).

## Optional: connect Google
Research inside llacer (Settings → Research) can read Gmail, Google Calendar and Google Contacts itself, with
Claude Code or with only an API key. llacer can only read, and the sign-in stays on this PC
([SECURITY.md](../SECURITY.md#research)).

Google asks each app to be registered. You make a registration of your own: it's free, and takes about 10
minutes, once. In Settings → Research → Accounts, press **Connect…** and follow the steps, which have links to
each page:
1. Tick what research may read.
2. In [Google Cloud](https://console.cloud.google.com), create a project.
3. Turn on the APIs for what you ticked: Gmail API, Google Calendar API, People API (for contacts).
4. Set up the consent screen. Choose **External**, or **Internal** for a Google Workspace account.
5. **Publish the app.** Left in "Testing", Google signs you out every 7 days.
6. Create a client of the type **Desktop app**, and paste its client ID and secret into llacer.
7. Press **Sign in with Google**. Google says it hasn't verified the app. It's the one you just made: choose
   **Advanced**, then go on.

What you ticked is then on under Sources. **Check** says whether each one works. Once a sign-in expires,
research skips it until you press **Reconnect**. **Disconnect** forgets the sign-in; what research already
added stays. If research read the same Gmail through Claude's connectors before, it goes on where it was.

Without a connected account, Gmail and Google Calendar can still be read through your Claude account's
connectors, only with Claude Code.

## Optional: scheduled tasks
llacer ships no schedules, but the skills are designed for them. Common ones, created as
scheduled tasks in Claude:
- **Journal nudges**, for example early evening and the next morning: "journal nudge".
- **Research** (`llacer: research`): "run llacer research unattended". It polls every 10 minutes and runs only when the 5-hour limit resets within 30 minutes, at least 20% of the limit is free, and no other session is active. The prompt is in [research-task.md](research-task.md).
- **A daily brief** that includes llacer's to-dos (see the README).

## Updating
```bash
git pull
npm install
```
Then restart Claude so it reloads the MCP server.

## Removing llacer
```bash
claude mcp remove -s user llacer
```
Remove the skills plugin from Claude Code's `/plugin` menu, and delete the app folder
listed above. Your vault is just a folder of markdown files, so keep it or delete it as you like.
