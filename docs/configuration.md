# Configuration reference

llacer reads its settings from command-line flags, environment variables and one small file
in the app folder. Nothing here lives in the vault.

## Environment variables

| Variable | Used by | Default | What it does |
|---|---|---|---|
| `LLACER_VAULT` | everything | not set: the registered vaults (below) | One vault folder to use instead of the registered vaults (a single vault, nothing saved). `--vault <path>` wins over it. `Start llacer.cmd` (`npm start`) and the desktop app ignore it when it names a registered vault, so vault management stays on. |
| `LLACER_DATA` | everything | `%USERPROFILE%\.llacer` (Windows), `~/.config/llacer` (Linux), `~/Library/Application Support/llacer` (macOS) | The app folder: `config.json`, the browser sign-in code, `server.json`, the worker's empty folder, photos sent from the web app (`uploads/`, kept 7 days), speech-to-text (`voice/`, if set up in Settings → Voice), and remote access's files (below). |
| `LLACER_INDEX` | everything | the app folder (Windows), `~/.cache/llacer` elsewhere | The search index file (a cache; safe to delete). With several vaults open, each gets its own file next to it (`<name>-<hash>.sqlite`). |
| `PORT` | `llacer serve` | `4823` (`8080` in the container image) | The plain-HTTP port on 127.0.0.1 (this PC only), when `--port` isn't given. With `LLACER_BEHIND_PROXY`, the port the proxy forwards to instead (127.0.0.1 then gets a free port for the worker). |
| `LLACER_PUBLIC_ORIGIN` | `llacer serve`, `llacer passkey add` | not set | Turns on remote access: the HTTPS address other devices use, like `https://llacer.example.com` (a port is optional; 443 by default). The server then also listens over HTTPS on that port on every interface, for that host name only. Its host name is the passkeys' relying-party ID. Needs the next two. See [remote-access.md](remote-access.md). |
| `LLACER_TLS_CERT` | `llacer serve` | not set | The certificate for that name, with its chain (PEM). Reloaded within a few seconds when it changes. |
| `LLACER_TLS_KEY` | `llacer serve` | not set | Its private key (PEM). |
| `LLACER_REMOTE_UNLOCK_MINUTES` | `llacer serve` | `5` | How long a remote unlock of the private tier lasts (never longer than the vault's own `unlock_ttl_minutes`, 15 by default). |
| `LLACER_SESSION_IDLE_HOURS` | `llacer serve` | `168` (7 days) | A remote sign-in ends after this long unused. |
| `LLACER_SESSION_MAX_DAYS` | `llacer serve` | `30` | A remote sign-in ends after this long, used or not. |
| `LLACER_BEHIND_PROXY` | `llacer serve`, `llacer passkey add` | `false` | `true` when a reverse proxy in front of llacer ends TLS for `LLACER_PUBLIC_ORIGIN` (a container behind Azure Container Apps' ingress, Caddy, nginx…). llacer then listens over plain HTTP at `PORT` for the proxy, with the same passkey, CSRF and host rules as HTTPS, and needs no `LLACER_TLS_CERT`/`LLACER_TLS_KEY` (it refuses them). Requests must carry `X-Forwarded-Proto: https`; nothing on that port is ever treated as this PC, and `/mcp`, `/worker/*`, `/signin` and `/api/passkeys/link` aren't served there. Only expose that port to the proxy. See [container.md](container.md). |
| `LLACER_LINK_LISTEN` | `llacer serve`, `llacer link add` | not set (off) | Lets other computers' llacer reach this one's vaults over the local network (see *Vaults on other computers*): a port (`4824`, every interface) or `host:port` (`192.168.1.20:4824`). Plain HTTP that serves only `/link` and `/healthz`; every link request is encrypted and authenticated with its own key. Allow the port through the firewall for your home network only. Not needed between two llacers on one computer, or over `LLACER_PUBLIC_ORIGIN`. |
| `LLACER_LISTEN_HOST` | `llacer serve` | `0.0.0.0` | With `LLACER_BEHIND_PROXY`: the address the proxy's listener binds to (`127.0.0.1` when the proxy runs beside llacer, for example). Not allowed without it. |
| `LLACER_LOG_FORMAT` | `llacer serve`, `llacer worker` | `text` (`json` in the container image) | `json` prints one JSON object per line on stdout (`time`, `level`, `source`, `msg`, and an audit event's fields) for a log collector. Neither format ever includes request paths, vault content, passphrases, cookies or tokens. |
| `CLAUDE_CODE_OAUTH_TOKEN` | `llacer serve`, `llacer worker` | not set | Signs Claude Code in with your own Claude subscription where no one can run /login (a container or server): a one-year token from `claude setup-token`. Passed to Claude Code only, and not when llacer is started from inside a Claude Code session. Never share it or bake it into an image; see [container.md](container.md#chat-engines-in-a-container). |
| `LLACER_CLAUDE_MODEL` | `llacer serve`, `llacer worker` | `claude-sonnet-5-5` | The model for Claude Code turns (`--model` overrides it). `default`: Claude Code's own default model. Your Claude Code settings (model, effort, plugins, output style) don't apply to the chat. |
| `LLACER_CLAUDE_EFFORT` | `llacer serve`, `llacer worker` | `medium` | `low`, `medium`, `high`, `xhigh`, `max`, or `default` (Claude Code's own). Lower answers sooner; higher thinks harder. |
| `ANTHROPIC_API_KEY` | `llacer serve`, `llacer worker` | not set | Turns on the API-key fallback (below). Never passed to Claude Code. |
| `LLACER_API_MODEL` | the API fallback | `claude-sonnet-5-5` | The model the fallback uses. |
| `LLACER_API_EFFORT` | the API fallback | `medium` | `low`, `medium`, `high`, `xhigh` or `max`. Lower is cheaper and faster; higher thinks harder. |
| `ANTHROPIC_BASE_URL` | the API fallback | the Claude API | Read by the Anthropic SDK, for a proxy or gateway. |
| `LLACER_MAP_TILES` | `llacer serve` | not set (off) | A map tile server for Explore's Places lens, like `https://tile.openstreetmap.org/{z}/{x}/{y}.png` (`https://` with `{z}`, `{x}` and `{y}`). **A privacy choice:** each browser that shows the map then fetches images from that server, which sees the device's address and which area it's looking at. Unset, the lens draws the places' coordinates on a plain latitude/longitude grid and fetches nothing from elsewhere. Each device can still turn tiles off (the map's **Map tiles** button). Follow the tile server's usage policy. `off` turns it off when `config.json` sets it. |
| `LLACER_MAP_TILES_ATTRIBUTION` | `llacer serve` | `Map tiles: <host>` | The credit shown on the map, like `© OpenStreetMap contributors`. |
| `LLACER_JOURNAL_NUDGE_HOURS` | `llacer serve` | `4` | The journal nudge: after this many hours without a journal entry you wrote (research's don't count), the web app shows a ✎ indicator and Windows shows a toast. Only the latest is kept: a new one replaces the last, and writing an entry, or adding to one (the daily check-in appends to one entry all day), clears both and restarts the clock. Still nothing hours later, it's raised again. The toast comes at most once every this many hours, however often the server restarts and however many servers run (they share the app folder's `nudges.json`), so its **Later** holds it off for that long. Its **Journal now** opens the app and starts the daily check-in (the `journal-today` skill). `off` (or `0`) turns it off. No toasts in a container or off Windows; the indicator still shows. |
| `LLACER_CALENDAR_ICS` | `llacer serve` | not set (off) | Calendar events among the reminders: one or more `https://` or `webcal://` calendar links, or absolute paths to local `.ics` files, separated by spaces. Plain `http://` is refused. See [Calendar](#calendar). |
| `LLACER_CALENDAR_REFRESH_MINUTES` | `llacer serve` | `15` | How often the calendar is read again, at most (minutes; at least 5). |
| `LLACER_USDA_API_KEY` | the `food_lookup` tool | `DEMO_KEY` | Your free [api.data.gov](https://api.data.gov/signup/) key for USDA FoodData Central, where food lookups find nutrition. `DEMO_KEY` works, but only for a few lookups an hour per IP address. |
| `LLACER_WEB` | `llacer serve`, `llacer worker` | `auto` | Whether the web app's chat may search the web and read pages, for anything you discuss and for foods' nutrition facts. `auto`: in Claude Code mode (your subscription), not with the API key, where each search is billed. `on`: with the API key too (Anthropic's server-side web search and fetch: up to 5 searches and 5 page reads per model request, and a reply can take several requests; the estimated cost under the reply includes the search fees). `off`: never. Without the web, llacer says it can't look things up, and a food that needs it is saved as an estimate for the research routine to look up later (see [research-task.md](research-task.md)). Restart llacer to apply a change. What a search gives away: [SECURITY.md](../SECURITY.md#others-who-can-see-things). |
| `LLACER_FOOD_WEB` | `llacer serve`, `llacer worker` | not set | The older name, used only when `LLACER_WEB` isn't set. `off` turns all web use off. `on` allows only food look-ups with the API key (Claude Code may look up anything). `auto` is the same as not set. |
| `LLACER_HEALTH_UNITS` | the food and health tools, the Health view | `us` | `us` shows weights in lb and amounts in US units; `metric` shows kg. Stored values are metric either way. Also the unit of a bare number given as a weight ("182.4" means lb with `us`). |
| `LLACER_DENYLIST` | `npm run check:private`, the pre-commit hook | `<app folder>/denylist.txt` | Personal terms that must not be committed (contributors only). |

## Command-line flags

`llacer serve [--port N] [--no-worker] [--no-open] [--new-token] [--claude <path>] [--model M]`

- Reads every enabled vault (see *Vaults* below); each browser tab can pick others.

- `--claude <path>`: the Claude Code command, if it isn't on `PATH` as `claude`.
- `--model M`: the model for Claude Code turns (passed to `claude --model`). The API fallback
  uses `LLACER_API_MODEL` instead.
- `--no-worker`: serve without running chat turns; start `llacer worker` separately (same flags).
- `--new-token`: a new browser sign-in code, which signs every browser on this PC out.

`llacer passkey add [--name N] [--no-qr] | list | remove <name or id>`

- `add` prints a one-time link (`<public origin>/enroll#…`, 10 minutes) that adds a passkey on
  the device that opens it. `--name` pre-fills its label on that device's page. A new link
  replaces an unused one.
- `add` also shows the link as a QR code on a terminal; `--no-qr` leaves it out (piped output
  never has it). The PC's web app makes the same link and code: Settings → Devices → *Add a device*.
- `remove` signs out the browsers that signed in with that passkey.

`llacer service install | remove | status` (Windows)

- `install` creates the `llacer` scheduled task: `llacer serve --no-open` at your sign-in, as you,
  for every registered vault (only the `--vault` folder if given; and `--claude`, `--model`,
  `--port` if given). It starts it right away too.

`llacer vaults list | add <path> [--name N] [--color C] | connect <code> [--name N] [--color C] | remove <id> | enable <id> | disable <id> | default <id> | rename <id> --name N`

- Manages the registered vaults (below). `remove` only unregisters a vault; its files stay.
  `llacer init <path> --name N` creates a vault and registers it. `connect` adds a vault that
  another computer's llacer serves, from a connection code made there.

`llacer link add [--vault ID] [--name N] | list | remove <id|name>`

- Connection codes for other computers' llacer to use one of this computer's vaults (default: the
  default vault). `add` prints a code for each address this server can be reached at (the public
  origin, the `LLACER_LINK_LISTEN` port on each network address, 127.0.0.1); it's shown once.
  `remove` cuts that computer off.

`--vault <id>` picks the vault `doctor`, `tag`, `index-photos` and `passphrase` work on (default:
the default vault). `doctor` without it checks every vault.

## Vaults

Keep personal, work and demo data in separate vaults, and read any of them together.
Each vault is an ordinary vault folder with its own private key and passphrase, research sources,
tags and index.

- **Registered** in the app folder's `config.json` (`vaults`, `default_vault`): with
  `llacer vaults …`, `llacer init`, or the web app's **Settings → Vaults** (on the PC).
- **Enabled** vaults are read together by default: `llacer serve`, the web app and the MCP server
  (Claude Code, Claude Desktop). A web app tab can pick other vaults with the masthead's vault
  picker (for that tab only); MCP tools take `vaults`.
- **Writes** go to the **default vault**, unless they name another (`vault` on MCP tools). Changes
  to an existing entry, to-do or topic stay in its own vault, and a research run's entries go to
  the vault it started in.
- **The same topic in two vaults** (the same slug, say a coworker who's also a friend) reads as one
  topic, its fields merged and each vault's own text kept; that's how vaults link up. Changing it
  needs `vault`. Entries keep their ids, which are unique across vaults.
- **Unlocking:** a passphrase is tried on every locked vault, so vaults that share one unlock
  together; the others are asked for by name.
- **The Today and Projects views** show the day's journal, projects, drafts and to-dos from every vault read, each with
  its vault's dot. Something new goes to its project's vault (a new project to the vault picked
  beside its name); a draft given a project in another vault moves there. **The Assistant's
  suggestions** come from the default vault's agenda plus the other vaults' to-dos, and **the
  journal nudge** watches the default vault.
- **On another computer:** a vault can be one that another computer's llacer serves (below).
- **One folder only:** `--vault <path>` (or `LLACER_VAULT`) uses that folder as the only vault and
  never changes the registry. `llacer setup` no longer writes `--vault` into Claude's config; a
  registration from before multiple vaults that has it sees one vault (`llacer doctor` says so, and
  `llacer setup` offers to replace it).

### Vaults on other computers

Each computer runs its own `llacer serve` for the vaults it keeps, say your personal vault at home
and your work vault on the work laptop. Either can use the other's vaults alongside its own:

1. On the computer with the vault (the work laptop), make a connection code: **Settings → Vaults →
   Let another computer connect**, or `llacer link add --name "Home PC"`. For another computer to
   reach it, set `LLACER_LINK_LISTEN` there first (say `4824`), or use its remote access name
   (`LLACER_PUBLIC_ORIGIN`). A code looks like `http://192.168.1.30:4824#llk1.3f9a1c20.…`.
2. On the computer that will use it (home), paste it into **Settings → Vaults → Add a vault → On
   another computer**, or run `llacer vaults connect <code>`.

How it works:

- **Nothing of its documents is copied here.** This computer keeps the vault's *catalogue*: the
  index material the combined views need (each entry's and topic's frontmatter without its text,
  encrypted parts or contact details; the to-dos' frontmatter; the tag definitions; whether its
  private tier is unlocked), in memory and in `remote-<id>.sqlite` next to the folder vaults'
  indexes. It is fetched when llacer starts and kept current within seconds while the other
  computer is on, so lists, merged topics, connections and the timeline work across both computers
  as with folders. Private entries are listed only while that computer is unlocked, as there: their
  titles, dates and tags are then held in memory only, never in `remote-<id>.sqlite`, and are dropped
  when it locks, or when the unlock would have run out if it can't be reached.
  Tag definitions and to-dos are plain text in the vault itself, so they are always in the catalogue,
  including a tag that only a private entry uses and the to-do "Follow up on private entry from
  <date>".
- **Texts, searches and records** come from the other computer each time: an entry's text (and
  history), a topic's notes and contact details, a search (which runs on that computer's own
  index; the hits are interleaved with this computer's). Nothing of them is stored here.
- **While the other computer is off**, lists still work from the catalogue (Settings → Vaults and the
  picker say "offline" and how old it is); texts, searches of it and changes say it can't be reached.
  After a restart of llacer here, its private entries aren't listed until it can be reached and is unlocked.
- **Changes** to that vault (from the web app or Claude's tools) go to its own server, which makes
  them in its vault; its catalogue here is brought up to date before the answer comes back, so a
  change reads back at once.
- **Unlocking** sends the passphrase to the vault's own server over the encrypted link, which
  unlocks there (the private data stays there; its private entries then list here and read from
  there). Locking here locks it there. Give the passphrase once, when connecting or in the unlock
  dialog with **Remember** ticked, and from then on unlocking the default vault unlocks it too
  (below, *Remembered passphrases*).
- **The link** is encrypted and authenticated end to end with a key derived from the code's secret
  (AES-256-GCM), with protection against replayed requests, so it's safe over plain HTTP on your
  home network; over the internet, prefer the HTTPS remote-access name. The secret is kept in this
  computer's `config.json` and never shown to browsers; the other computer keeps only the key, in
  its `links.json`. Anyone with the code can read and change that vault, so treat it like a
  password; `llacer link remove` (or **Remove** in Settings → Vaults) cuts it off.
- **The two computers' clocks** must be within 5 minutes of each other.
- **What it doesn't do:** a link reaches one vault (make one code per vault), research runs on the
  vault's own computer (its sources are there), a vault on another computer can't be the default
  vault, and one can't be passed on: connect to the computer that has it.
- **A demo vault on the same computer** can simply be a folder (`llacer vaults add`); a second
  `llacer serve` on this computer works too, with the code's `http://127.0.0.1:…` address.

### Remembered passphrases

Each vault has its own passphrase. Rather than typing every one, give the other vaults'
passphrases once and llacer remembers them, each encrypted to the default vault's own key
(`keyring\<id>.age` in the app folder): writing one needs only that public key, reading them
needs the default vault's identity, which is in memory only while it is unlocked. So unlocking the
default vault with its passphrase unlocks the other vaults too: a folder vault with its identity
file, a vault on another computer by sending its passphrase over the encrypted link. A remembered
passphrase that stops working (changed on its computer) is reported and asked for again.

- **Give one:** when connecting (the connect form's passphrase field, or `llacer vaults connect`
  asks), in the unlock dialog's second step (**Remember this passphrase**, ticked by default), in
  **Settings → Vaults → Remember it**, or `llacer vaults passphrase <id>`. It is checked first: a vault
  on another computer is unlocked there and locked again at once (unless it was unlocked already);
  a folder vault's identity file is opened with it.
- **Forget one:** **Settings → Vaults → Forget**, `llacer vaults passphrase <id> --forget`, or by
  removing the vault.
- **Changing the default vault** re-encrypts them to the new default's key while the old default
  is unlocked; otherwise they are forgotten (the server log says so) and must be given again.
- The default vault must be a folder on this computer with a private tier for any of this; its own
  passphrase is never stored.

## The app folder's `config.json`

Written by `llacer setup` and `llacer vaults`, which save the registered vaults (`vaults`, each
`{id, name, path, enabled, color?}`, or `{id, name, url, token, enabled, color?}` for a vault on
another computer) and the `default_vault`. A file from before multiple vaults has a single
`vault` instead: it reads as one vault, `personal`, and is rewritten in the new form on the first
change. You can add the remote access, map tile and calendar settings here instead of environment
variables (handy for the background task); an environment variable wins over its key:

| Key | Variable |
|---|---|
| `public_origin` | `LLACER_PUBLIC_ORIGIN` |
| `tls_cert` | `LLACER_TLS_CERT` |
| `tls_key` | `LLACER_TLS_KEY` |
| `remote_unlock_minutes` | `LLACER_REMOTE_UNLOCK_MINUTES` |
| `session_idle_hours` | `LLACER_SESSION_IDLE_HOURS` |
| `session_max_days` | `LLACER_SESSION_MAX_DAYS` |
| `behind_proxy` | `LLACER_BEHIND_PROXY` |
| `listen_host` | `LLACER_LISTEN_HOST` |
| `map_tiles` | `LLACER_MAP_TILES` |
| `map_tiles_attribution` | `LLACER_MAP_TILES_ATTRIBUTION` |
| `journal_nudge_hours` | `LLACER_JOURNAL_NUDGE_HOURS` |
| `link_listen` | `LLACER_LINK_LISTEN` |
| `calendar_ics` (a string or a list) | `LLACER_CALENDAR_ICS` (space-separated) |
| `calendar_refresh_minutes` | `LLACER_CALENDAR_REFRESH_MINUTES` |
| `claude_model` | `LLACER_CLAUDE_MODEL` |
| `claude_effort` | `LLACER_CLAUDE_EFFORT` |
| `api_model` | `LLACER_API_MODEL` |
| `api_effort` | `LLACER_API_EFFORT` |
| `web` | `LLACER_WEB` |
| `update_check` (`false`: the desktop app doesn't look for updates once a day) | none |
| `voice_model` (set by Settings → Voice: which downloaded Whisper model to use, `base.en`, `small.en` or `small`) | none |

```json
{
  "vaults": [
    { "id": "personal", "name": "Personal", "path": "C:\\Users\\maya\\llacer", "enabled": true },
    { "id": "work", "name": "Work", "path": "D:\\Work\\llacer", "enabled": true, "color": "#e8590c" },
    { "id": "demo", "name": "Demo", "path": "C:\\Users\\maya\\llacer-demo", "enabled": false },
    { "id": "laptop", "name": "Laptop", "url": "http://192.168.1.30:4824", "token": "llk1.3f9a1c20.…", "enabled": true }
  ],
  "default_vault": "personal",
  "public_origin": "https://llacer.example.com",
  "tls_cert": "C:\\ProgramData\\llacer-tls\\llacer.example.com-chain.pem",
  "tls_key": "C:\\ProgramData\\llacer-tls\\llacer.example.com-key.pem"
}
```

## Settings

Most of what's above can be left alone: **Settings** in the web app covers the everyday choices. One
click on the gear, or Ctrl + , opens it at `/settings/<category>`, in a browser and in the desktop
app's window alike.

**This device**, kept by the browser (or the desktop app's window) in its `localStorage`, so each one
has its own:

| Category | What | Key |
|---|---|---|
| General | The view llacer opens on | `llacer.start`: `explore`, `projects` or `health` (absent: Today) |
| Appearance | Theme | `llacer.theme`: `dark` or `light` (absent: the system's) |
| Appearance | Zoom | `llacer.zoom`: 80, 90, 110, 125 or 150 (absent: 100) |
| Appearance | The Assistant pane's width (*Reset width*) | `llacer.pane` |
| Appearance | Time strip, *Always* or *On hover* | `llacer.strip`: `hover` (absent: always) |
| Voice | Transcribe on the PC; read private things aloud | `llacer.voice.onPc`, `llacer.voice.readPrivate`: `on` |

**The PC llacer runs on.** Other devices can look at some of these, but only that PC changes them:

- **General → Start at sign-in** (the installed desktop app): in the system's own startup settings.
- **Notifications → Remind me to journal**: `journal_nudge_hours`, without a restart. Fixed while
  `LLACER_JOURNAL_NUDGE_HOURS` is set. Turning reminders on for a phone or browser is there too, and is that device's own.
- **Voice**: which Whisper model, and downloading it (`voice_model`).
- **Vaults**: the registered vaults (above), and connection codes.
- **Privacy and lock**: lock and unlock, and the passkeys that unlock.
- **Devices**: adding a phone or laptop, and which ones can sign in.
- **AI**: the models, effort and web use, for new conversations, without a restart. One that a
  variable (or `--model`) sets shows as fixed. A separate `llacer worker` needs a restart for the
  API settings. Also research's own model and effort, and whether it may use API credits while Claude Code
  isn't available: on this PC only, in the app folder's `research.json`, for each vault.
- **Research**: the Google account it reads ([connecting it](setup.md#optional-connect-google)), what it reads (folders
  on this PC, GitHub accounts, Gmail, Google Calendar, Google Contacts), when it runs (every night at a time you
  pick, hourly while idle, or only when you start it: the default), and how sure it must be to add something
  without asking. Its model, effort and use of API credits are in **AI**. On this PC only. Sources and schedule are in the app
  folder's `research.json`, for each vault; how sure is in the vault's `.llacer/research/review.json`. Research inside
  llacer doesn't scan the folders in the vault's `sources.yaml`; that file still says whose commits count
  (`git.author_patterns`) and which folders are work.
  - **GitHub accounts** ([how to connect one](setup.md#optional-github-for-research)), for each owner and for single
    repositories: *Include*, *High-level only* (summaries say what you worked on, without details; Claude still gets the
    commit messages) or *Leave out*. Your own repositories are included and others left out until you choose; a new repository
    follows its owner's choice. With a folder too, the stricter of the two counts, and *Leave out* covers the folder.
    Accounts and choices are in `research.json`, each token in a file in the app folder's `credentials/`, and the commits' dates and
    first lines in `research-git/` (safe to delete; it's read again).
- **Connected Google accounts** are in `accounts.json` in the app folder, for this PC and not per vault. The sign-ins in it are encrypted for your
  Windows account, so on another PC, or as another user, you connect again. On macOS and Linux they aren't encrypted; the file is readable by your
  user account only. Which accounts a vault's research reads is in `research.json`.
- The **API key** saved there goes in its own file, `anthropic-key` in the app folder.
  `ANTHROPIC_API_KEY` wins over it. The key is never shown again, logged or returned by the API.
- **About and updates**: this copy's version, *Check for updates*, and (the installed Windows app) *Update and
  restart*. See [desktop/README.md](../desktop/README.md#updates).

## Calendar

Calendar events can show among the reminders: around the NOW line in the Projects view's
Reminders panel (`📅 Design review`, with its time span and location), as Today's single
"Reminder" when an event is the next thing coming up, and as dashed `📅` markers in Today's log
once they've started. It's **off** unless you set `calendar_ics` (or `LLACER_CALENDAR_ICS`):

```json
{
  "calendar_ics": [
    "https://calendar.example.com/calendar/ical/maya/private-3f9a…/basic.ics",
    "C:\\Users\\maya\\Documents\\work-calendar.ics"
  ],
  "calendar_refresh_minutes": 15
}
```

- **Sources.** A calendar's "secret address in iCal format" (Google, Outlook and iCloud all offer
  one), as `https://` or `webcal://` (read as `https://`), or the absolute path of an exported
  `.ics` file. Plain `http://` is refused (the server says so when it starts), since the link
  would travel unencrypted.
- **The link is a secret.** Anyone with it can read the calendar, so it lives only in the app
  folder's `config.json` (or the variable), never in a vault: it isn't synced or exported. It is
  never logged, shown or returned by any API; a failed read is logged as `calendar: source 1
  failed (calendar.example.com: HTTP 403)`, the host only.
- **Read-only, and in memory only.** The server (`llacer serve`) reads each source when the
  reminders are asked for and it's older than `calendar_refresh_minutes` (15 by default, at least
  5), never more often, with a 10-second time limit and a 5 MB cap. A local file is read again
  only when it changed. Nothing is ever sent to the calendar, and the events are never written to
  disk. A read that fails keeps the last events it got.
- **Visible while locked.** Events aren't vault data, so their titles and places show to any
  signed-in session (remote ones too) while the private tier is locked. Don't add a calendar whose
  titles you'd keep private.
- **One server, every vault.** The events belong to this computer's server. With several vaults
  they show once; a vault on another computer doesn't bring its server's calendar.
- **What's read.** Events (`VEVENT`) with their title, place, start and end (or duration). Start
  times as a date (all day), UTC, local, or in a named time zone (an IANA name like
  `Europe/Rome`; one llacer doesn't know, such as Outlook's `Eastern Standard Time`, reads as this
  computer's time, with a note in the log). Repeats: daily, weekly (on given weekdays), monthly
  and yearly, with an interval, a count or an end date; excluded dates; moved or cancelled single
  times; cancelled events are left out. Any other repeat rule (the second Tuesday, the last
  weekday…) shows only its first time, with a note in the log. An event that runs past midnight
  shows on each day it covers, timed on its first.

## Remote access files in the app folder

None of these are in the vault, and none hold a secret that signs anyone in:

| File | What |
|---|---|
| `passkeys.json` | The enrolled passkeys: name, credential ID, public key, sign counter, dates. |
| `sessions.json` | Signed-in browsers: a hash of each cookie, its passkey, and when it signed in, was last seen, and last checked the passkey. |
| `enrollment.json` | The pending `llacer passkey add` link (a hash of it) and when it expires. Deleted once used. |
| `links.json` | Connection codes made here (`llacer link add`): each one's name, vault and key (derived from its secret; anyone with this file could use the links, so it's private like `config.json`), when it was made and last used. |
| `keyring\` | Other vaults' remembered passphrases, one file per vault, each encrypted to the default vault's key (readable only while it is unlocked). |
| `remote-<id>.sqlite` | A vault on another computer's catalogue (titles, dates, tags, links; no texts and no private entries), in the cache folder next to the indexes. Safe to delete; it's fetched again. |
| `unlock.log` | Every unlock, lock, automatic lock, refused unlock, passkey sign-in, enrollment and sign-out: time, where from (`local`, `remote` with the passkey's name and IP address, `unlock page`, `timer`, `link` with the connection's name and IP address). One JSON object per line. |
| `service\` | `llacer service`'s script and task definition, and the server's output (`serve.log`, `serve.err.log`). |

## Signing in

- **On the PC** (`http://127.0.0.1:4823` or `localhost`): the link `llacer serve` prints sets a
  cookie, as before. No passkey needed. Unlocking asks only for the vault passphrase and lasts
  the vault's `unlock_ttl_minutes`.
- **From another device** (`LLACER_PUBLIC_ORIGIN`, over HTTPS): a passkey. The session cookie is
  `__Host-llacer`, `HttpOnly; Secure; SameSite=Strict`. Unlocking the private tier needs a
  passkey check with user verification from the last 60 seconds, then the vault passphrase, and
  lasts `LLACER_REMOTE_UNLOCK_MINUTES`.
- Either way, requests that change something need the `x-llacer: 1` header (CSRF), and the
  server only answers to `127.0.0.1`, `localhost` and the public host name (DNS-rebinding
  protection).
- **Behind a TLS-ending proxy** (`LLACER_BEHIND_PROXY`): exactly as from another device. The
  listener decides, not the address: a request through the proxy's port is never this PC, even
  from 127.0.0.1. `X-Forwarded-For` only goes into the audit log.

## Health check

`GET /healthz` answers `200 {"status":"ok"}`, or `503 {"status":"unavailable"}` when the vault's
folder is gone. No sign-in, and the same answer whatever the lock state or the vault's contents
(no counts, no version). On the proxy and HTTPS listeners it answers any `Host` (probes use the
container's IP); on 127.0.0.1 it keeps the host check. See [container.md](container.md#healthz).

## Chat engines

Chat turns run in one of two engines:

1. **Claude Code** (`claude -p`) on your Claude subscription. This is always preferred.
   It signs in with the CLI's own claude.ai login, or with `CLAUDE_CODE_OAUTH_TOKEN` where
   there's no one to run /login (a container). It's unavailable when the `claude` command isn't
   found, when it isn't signed in (`claude auth status`), or after a run failed to authenticate
   (with a token, because it was revoked or expired; `claude auth status` can't tell, since it
   doesn't check the token). Those checks never make a model call.
2. **The Claude API**, with `ANTHROPIC_API_KEY` or a key saved in Settings → AI. This spends API credits, so it's only a
   fallback:
   - It's used only while Claude Code is unavailable.
   - The first message of a conversation doesn't run. The chat says why Claude Code isn't
     available and asks "Use API credits for this conversation?". Yes sends the message; the
     rest of that conversation uses the API without asking again. The yes is kept in the
     server's memory for that conversation only, never saved, and the next conversation asks again.
   - A conversation that has started on the API stays on it while its history lasts (15 minutes
     without a message), because switching back to Claude Code would lose what was said. Start a
     new conversation (+ New conversation) to go back to Claude Code once it works.
   - Each reply shows the tokens it used and an estimated cost at list prices. That's a guide:
     the Claude Console shows what was actually billed.
   - It has the same llacer tools as Claude Code (through `/mcp`, with the same per-mode
     policy) and the same system prompts. Requests stream, use adaptive thinking at
     `LLACER_API_EFFORT`, cache the system prompt and tool list, and turn on server-side
     refusal fallbacks (`fallbacks: "default"`): if the model declines, the API retries on the
     fallback model Anthropic picks for that kind of refusal.

Without a key, a turn that can't run on Claude Code ends with how to fix Claude Code.

`ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed from Claude Code's environment, so it
always uses your claude.ai login (or `CLAUDE_CODE_OAUTH_TOKEN`) and never bills the key without
asking.

## What goes to Anthropic

Both engines send the conversation to Anthropic: your messages, llacer's system prompt (built
from the skills), and the results of the tools Claude calls, which can include vault content
(private entries only while the private tier is unlocked). With `LLACER_WEB` on, that includes web
search queries and the addresses of pages to read. With Claude Code that's under your
Claude subscription's terms; with the API key, under the API's. llacer keeps each conversation's
turns in the app folder so it can be reopened from the history (encrypted once it has touched
private data; see [SECURITY.md](../SECURITY.md)). When Claude no longer holds a conversation (15
minutes without a message, or a restart), carrying it on sends the transcript so far (the most
recent 40,000 characters) with the next message.

[Research](../SECURITY.md#research) sends what the sources you turned on give, except contacts.

The calendar (above) sends nothing to Anthropic: its feed is fetched only from the calendar's own
host, by the server.
