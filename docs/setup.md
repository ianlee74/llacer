# Setting up llacer

This guide covers a fresh install, what lives where, and the optional extras. The short
version is in the README: `npm install`, then `node src/cli/brain.ts setup`.

## Requirements
- **Node.js 24 or later.** llacer runs its TypeScript directly, so there's no build step.
- **Claude Code** (CLI) and/or **Claude Desktop**, signed in to your Claude account.
- **Windows** for two features: device location (`current_location`) and local file and photo
  scanning during research. Everything else works on macOS and Linux.

## First run: `brain setup`
```bash
npm install
node src/cli/brain.ts setup        # or `npm link` once, then: brain setup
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
3. **Default brain.** The folder is registered as a brain and made this computer's default (see
   *What lives where*), so the `brain` commands and the MCP server find it without extra flags.
4. **Claude Code.** If the `claude` command is available, setup offers to register the MCP server
   at user scope. This runs `claude mcp add -s user llacer -- node <repo>/src/mcp/server.ts`, which
   serves every registered brain. A registration from an older setup that ends in `--vault <vault>`
   sees only that vault: setup offers to replace it.
5. **Skills.** In a Claude Code session, run `/plugin marketplace add <repo>`, then
   `/plugin install llacer@llacer-local`.
6. **Claude Desktop** (optional). Setup prints a snippet for `claude_desktop_config.json`
   (Settings → Developer → Edit Config).

Run `brain setup` again at any time. It keeps an existing vault and private key, and asks
before replacing an existing Claude registration. Pass `--vault <path>` to skip the first question.

## What lives where
| What | Where |
|---|---|
| Your data | The vault folder: `journal/`, `private/`, `topics/`, `todos/`, `templates/`, `.brain/` |
| Private key | `<vault>/.brain/identity.age`, encrypted with your passphrase |
| Research settings | `<vault>/.brain/research/sources.yaml` and `rules.md` |
| This computer's settings | `config.json` in `%USERPROFILE%\.llacer` (Windows), `~/.config/llacer` (Linux) or `~/Library/Application Support/llacer` (macOS). Override the folder with `LLACER_DATA`. On Windows it isn't in AppData because programs started by the Claude desktop app (a packaged app) have their AppData writes redirected to a private copy that other programs can't see. Older versions used `%LOCALAPPDATA%\llacer`, and the first run copies its files across. |
| Search index (a cache) | The same app folder on Windows (`index-<hash>.sqlite`), `~/.cache/llacer` elsewhere. Override with `LLACER_INDEX`. Safe to delete; it's rebuilt. |

llacer uses `--vault <path>` (one folder), else `$LLACER_VAULT` (one folder), else the registered
brains, else `~/llacer`.

## More brains: personal, work, demo

Keep separate vaults and read them together:

```bash
brain init "D:\Work\llacer" --name Work
```

That creates the vault (with its own private-tier passphrase; using the same one as another brain
lets one unlock open both) and registers it. A generated passphrase is remembered under the default
brain's key, and the passkeys you unlock with open the new brain too. *Manage brains → A folder on
this one → Create a new, empty vault there* in the web app does the same, and shows the generated
recovery passphrase once. `brain brains add <folder>` registers an existing
vault; `brain brains default work` sends new entries there; `brain brains disable demo` leaves a
brain out of reads unless a tab picks it. In the web app, the masthead's brain picker chooses what
each tab reads, and **Manage brains** does the rest. See *Brains* in
[configuration.md](configuration.md).

A brain on another computer (a work laptop running its own `brain serve`): set
`LLACER_LINK_LISTEN=4824` there, make a connection code with `brain link add --name "Home PC"`
(or **Manage brains → Let another computer connect**), then on this computer:

```bash
brain brains connect "http://192.168.1.30:4824#llk1.…"
```

It reads like a local brain: its index (titles, dates, tags, links) is kept here and current while
the laptop is on; texts, searches and changes go to the laptop. Give its passphrase when asked
and unlocking your own brain unlocks it too. See *Brains on other computers* in
[configuration.md](configuration.md).
Every setting and environment variable is listed in [configuration.md](configuration.md).

## Optional: remote access
To use llacer from your phone or a laptop away from the PC, see
[remote-access.md](remote-access.md): a VPN into your home network, an HTTPS name on your own
domain with a Let's Encrypt certificate, passkeys (`brain passkey add`), and `brain service
install` to start `brain serve` at Windows sign-in.

## Optional: research sources
The `research` skill mines your own sources for things worth remembering and writes linked
journal entries. Edit `<vault>/.brain/research/sources.yaml` to choose what it looks at:
- **Gmail and Google Calendar.** Connect the Gmail and Google Calendar connectors in Claude
  (claude.ai → Settings → Connectors). llacer has no Google credentials of its own; Claude reads
  these through your connectors.
- **Git repositories** (`git.roots`). Folders that contain your checkouts. Only commits by your
  `git config` identity count. List employer repositories under `work_paths` to keep their
  summaries high-level.
- **Photos** (`photos.roots`, `photos.takeout_roots`). Your Pictures folder and any Google Photos
  Takeout exports. Run `brain index-photos` once to build the metadata index.
- **Files** (`files.roots`). Documents to scan for dated events (Windows).
- **Contacts** (`contacts.paths`). vCard (`.vcf`) exports, for example from contacts.google.com.

Nothing in `sources.yaml` is uploaded. Claude reads what it needs through llacer's tools.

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
