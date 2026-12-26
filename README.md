<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="llacer logo" width="160">
  </picture>
</p>

# llacer

*llacer* is "recall" spelled backwards.

A personal second brain that keeps everything in time order. Tell it what happened; it files what you
say by date, links the people and places, and finds it again when you ask.

**[Download it for Windows or Mac](https://ianlee74.github.io/llacer/#install)**, or see
[what it does](https://ianlee74.github.io/llacer/).

<a href="https://ianlee74.github.io/llacer/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/img/today-dark.webp">
    <img src="site/img/today-light.webp" alt="llacer's Today page: journal entries, a to-do list and the chat">
  </picture>
</a>

- **Plain files.** Your *vault* is a folder of markdown files, wherever you choose. Obsidian can open it too.
- **Private when you say so.** Private entries are encrypted, and open only with your passphrase.
  [What's protected, and what isn't](SECURITY.md)
- **Works with Claude.** Chat in the app, on your Claude subscription (through
  [Claude Code](https://claude.com/claude-code)) or an Anthropic API key. An MCP server and nine
  skills let Claude Code and Claude Desktop use the same vault.

## Install
**Windows:** run `llacer-Setup-<version>.exe` from the
[latest release](https://github.com/ianlee74/llacer/releases/latest). It installs for your account only. It isn't
code-signed yet, so if Windows warns you, choose *More info*, then *Run anyway*. The first run makes your vault,
and the app [keeps itself up to date](desktop/README.md#updates).

**Mac:** download the `.dmg` from [llacer's website](https://ianlee74.github.io/llacer/#install), open it and drag
llacer to Applications. It runs on Apple silicon and Intel, and is signed and notarized by Apple. To update, download
the new `.dmg` and replace the app. Voice typing and scanning local photos and documents are Windows-only for now.

**Linux, or to work on it:** run it [from source](#setup-from-source).

## Layout
```
<vault>/
  journal/YYYY/MM/<occurred-stamp>_<slug>.md      one file per entry, dated by when it happened
  private/YYYY/MM/<occurred-stamp>_<id>.md.age    age-encrypted entries
  topics/<type>/<slug>.md                          people, places, projects, orgs, pets, hobbies, media, ideas
  topics/<type>/<slug>.private.md.age              a contact's ID numbers and private notes (encrypted)
  topics/projects/<slug>/<page>.md                 a project's own pages (Goals, a Mermaid diagram, a decision log…)
  templates/<slug>.md                              entry templates (Meeting, 1:1, Standup, Decision record are built in)
  todos/YYYY/MM/<created-stamp>_<slug>.md          To Do items: questions, tasks, journal gaps
  foods/<slug>.md                                  the food library: nutrition per serving, and where each value came from
  goals/<slug>.md                                  health goals: weight, a daily nutrient, weekly exercise
  plans/<slug>.md, plans/log/<YYYY-MM>.json        scheduled meals, supplements, medications, workouts, and their check-offs
  water/<YYYY-MM>.json                             water drunk, by day (Health › Day's Water card, water_log)
  media/YYYY/MM/<date>-<name>.jpg                  kept food photos: meal photos and nutrition labels (public)
  inbox/                                           drop food photos here for any chat app to read (photo_inbox)
  .llacer/config.json                              settings + age public key
  .llacer/identity.age                             private key, passphrase-encrypted
  .llacer/tags.yaml                                tag registry (hierarchy, aliases, event date ranges)
  .llacer/research/                                sources.yaml, rules.md, cursors, ledger, runs
  .llacer/drafts/<id>.md                           Work drafts, until appended to the log
  .llacer/history/                                 earlier versions of edited entries and pages (private ones encrypted)
  .llacer/trash/                                   rejected entries, deleted pages and templates (recoverable)
```
- The full file formats, for other apps and AI tools that read or write the vault directly, are in
  [docs/brain-vault-spec.md](docs/brain-vault-spec.md) (the base standard) and
  [docs/llacer-vault-profile.md](docs/llacer-vault-profile.md) (what llacer adds). `llacer guides`
  writes `AGENTS.md` guides and `_index.md` lists into the vault so an AI tool opening the folder
  can find its way; `llacer guides on` keeps the lists current while the app runs.
- The markdown files are the source of truth. The search index is a cache kept outside the
  vault, so a sync client (OneDrive, Dropbox, iCloud Drive) never syncs database files.
- **Decrypted private content is never written to disk.**

## Concepts
- **occurred vs created.** An entry is filed and sorted by when the thing happened.
  `created` records when it was written.
- **events.** Dated facts mentioned inside an entry, each with its own date and
  precision. "Grandma was born 1941-03-08", written in 2026, appears in 1941 on the
  timeline.
- **Places and roles.** A place topic is a physical location. "Home" and "mom's" are
  *roles* with date ranges, resolved at the entry's date, so "home" in 2023 and "home"
  in 2026 can be different houses.
- **Edits keep history.** New information is appended to an entry; when its text is
  rewritten (the Projects view, or `edit_entry`), the earlier version is kept under
  `.llacer/history/`, encrypted for a private entry. A work entry belongs to one `project`.
- **Tags.** Tags are data, with a hierarchy: filtering by `work` includes `acme`.
  New tags register themselves the first time they're used. Near-duplicates are flagged
  but never blocked.
- **To Do list.** Three kinds of item:
  - **questions**: llacer needs your answer. Research files these instead of waiting on
    you or guessing. Each one links to the entries, events and topics it's about, so once
    you answer, the answer is applied there and recorded on the question.
  - **tasks**: things you need to do (`todo`, or "I need to remember to…" in a
    journal entry).
  - **gaps**: parts of the journal story to fill in later.

  A to-do you add in the web app is looked over by llacer once, in the background, as soon as
  it's added. It sets the due date, project, priority and repeat that your words give ("call the
  dentist Friday !!!") and tidies the title. A red ⚑ means it had questions ("Which Sam?"). The
  questions are in the to-do's notes: open it, fix what you can and Save, and the ⚑ goes.
  Nothing reviews it again after that.

  Write `- [ ] Send the deck` in a draft or an entry and it becomes a task linked to the entry:
  when you append the draft, or when you press Done after editing the entry. Only new lines count.
  A task you've already done, dismissed or deleted isn't added again. Nothing is taken from private
  entries or `<private>` parts. Ticking the line doesn't close the task; tick the task itself.

  `/remind tomorrow 9am call Maya` (or `15:00`, `3pm`, `fri 10:00`, `2027-01-04`, `in 2h`) makes
  a timed reminder and leaves `⏰ 2026-12-20 09:00 — call Maya` in the text. To change it later,
  change the task's due date. Editing the note doesn't move it.

  Calendar events can show among the reminders: see Calendar in
  [docs/configuration.md](docs/configuration.md#calendar).

  Items are plain markdown, so you can also tick them off in Obsidian (`status: done`).
  Older `follow_ups` fields and research question lists are imported automatically.
- **Interviews.** Say "interview me" (`interview-me`) and llacer works through its
  questions, due tasks and gaps, plus months with no entries, people whose relationship
  to you is unknown, and low-confidence entries. It writes each answer back as it goes.
  The journal nudges mention due tasks and offer a question or two.
- **Daily check-in.** Say "journal today" (`journal-today`) and llacer reads today's
  entries, then lists every daily question they haven't answered yet, all at once: to-dos
  due today, your health, your pets' health and temperament, breakfast, lunch, dinner and
  snacks, vitamins, anything memorable, exercise and weight. Answer in your own words; after each
  reply it saves what you said and lists what's still open. The answers go in one "Daily
  check-in" entry for the day, with health kept private. Once they're all answered, it
  asks llacer's most important research question, then the next, one at a time, until you
  say stop.
- **Food, exercise and weight.** Say what you ate, how you moved or what you weighed in any
  entry ("Big Mac and medium fries for lunch", "45 min hilly bike ride", "182.4 this
  morning"), and llacer logs it on the entry. Each food is looked up once (USDA FoodData
  Central, Open Food Facts, or the brand's own page) and kept in a food library under
  `foods/`, so the next Big Mac needs no lookup; every value says where it came from, and a
  correction updates every day that logged it. Exercise calories come from how hard the
  activity is and your weight. Say what was wrong and it's corrected; when llacer reviews a draft
  with you in the web app, its **Logged** list is tappable: change a food's amount or swap it for
  another before saving, with the day's totals updating as you go. The web app's **Health** view shows each day's meals and every nutrient against
  its Daily Value, the day's water (a tap per glass or bottle), trends (weight with a smoothed
  trend line, calories, water, any nutrient), and the food library. Meals, nutrients and weight are public; medications and
  health issues stay private.
- **Food photos.** Send a photo instead of typing: a Nutrition Facts label goes into the food
  library at label accuracy (the Foods tab's **Scan label** does the same), and a plate of food
  is logged as estimated amounts you can correct afterwards. The web app's camera button
  shrinks a photo and strips its location before it leaves the phone; kept photos live in the
  vault's `media/` folder and show with the day's meals and on the food's page. Other chat apps
  can read photos you drop in the vault's `inbox/` folder.
- **Health goals.** Say a goal ("lose 15 lb by March", "160 g of protein a day", "150 active
  minutes a week") and llacer tracks it: weight against the smoothed trend with a projected date,
  each day's nutrients against their targets (with streaks), and each week's exercise. A weight
  goal comes with a suggested calorie budget and protein goal, worked out from your height, age,
  sex and activity (kept on your own person record), and once a few weeks are logged, from what
  you actually ate against how your weight moved; a changed budget is only proposed, never
  applied without your yes. The Health view's **Goals** tab shows them, the "day so far" line
  counts toward them, and the evening check-in adds a tip when you're short. See
  [docs/health-tracking.md](docs/health-tracking.md).
- **The Assistant.** The web app's chat is a pane beside every view: drag its edge, hide it (Ctrl J) or
  let it fill the window. Each chat is a tab, and a few can answer at once. Its clock lists earlier
  ones, archived too.
- **Web look-ups.** Ask in the web app's chat ("is the ferry strike over?") and llacer searches the
  web, links its sources, and says what came from the web and what from your vault. It also looks
  things up on its own when an answer needs current facts. Nothing it finds is saved unless you say
  so (a food you log keeps its nutrition facts, as above). Each search shows in the chat. It's on
  with Claude Code and off with an API key, where searches are billed: `LLACER_WEB` in
  [docs/configuration.md](docs/configuration.md).
- **Contact and company look-ups.** When research creates a person or an organization,
  `research-contact` looks the person up on the public web for their profiles (LinkedIn,
  GitHub, X, Mastodon, Bluesky, a personal site) and a published email, and
  `research-company` fills in an organization's type (public, private, nonprofit…), stock
  ticker, size, industry, headquarters, website and jobs page. Both are bounded (about a
  minute each), write only confirmed matches, stamp the record `researched`, and turn a
  doubtful match into a question. Say "research <name>" to run either by hand.
- **Journal nudge.** After 4 hours without an entry, `llacer serve` shows a ✎ indicator in
  the web app and a Windows toast. Only the latest is kept (a new one replaces the last),
  writing an entry (or adding to one) clears it and restarts the clock, and **Journal now** (or the ✎ indicator) starts the daily check-in
  in a panel on the Today page, beside the journal
  (`LLACER_JOURNAL_NUDGE_HOURS`, see [docs/configuration.md](docs/configuration.md)).
- **Contact records.** Every person, organization and pet has one record (its topic note):
  names, emails, phones, addresses, dates, organization, relations and public notes.
  Only ID numbers and private notes are encrypted, in a sidecar next to the note. Google
  Contacts imports merge field by field; edits made by hand or by research win. The record
  panel in Explore shows the contact card (phones, emails, websites, social handles,
  addresses, employer and job title, birthday…) and edits it in place.
- **Private tier.** Writing works without unlocking. Reading needs the passphrase,
  typed into a page on 127.0.0.1, never into chat. It auto-locks after 15 minutes, or 3 minutes
  at a time later while you're still using the app or waiting for a reply. While locked, a private
  conversation on screen is hidden until you unlock.

## Setup from source
Needs Node.js 24 or later and [Claude Code](https://claude.com/claude-code) (or Claude Desktop).
```bash
git clone https://github.com/ianlee74/llacer.git
cd llacer
npm install
node src/cli/llacer.ts setup
```
`llacer setup` asks where to keep the vault, creates it with a private-tier passphrase,
saves it as this computer's default, registers the MCP server with Claude Code, and prints
the steps for the skills plugin and Claude Desktop. Run `npm link` to get an `llacer` command.
See [docs/setup.md](docs/setup.md) for the details and the optional research sources.

### Manual setup
```bash
node src/cli/llacer.ts init --vault <vault>
claude mcp add -s user llacer -- node <repo>/src/mcp/server.ts --vault <vault>
```
For Claude Desktop, add the output of `node src/cli/llacer.ts mcp-config` to its
`claude_desktop_config.json` (Settings → Developer → Edit Config). To install the skills,
run `/plugin marketplace add ianlee74/llacer`, then `/plugin install llacer@llacer-local`, in a
Claude Code session.

### Which vault is used
`--vault <path>`, else `$LLACER_VAULT`, else the vault saved by `llacer setup`
(in `%USERPROFILE%\.llacer\config.json` on Windows, `~/.config/llacer/` on Linux,
`~/Library/Application Support/llacer/` on macOS), else `~/llacer`.

## Example: to-dos in a daily brief
If you run a scheduled daily-brief task in Claude, you can add llacer's to-dos to it:
```
Sections: llacer to-dos (from the llacer MCP server's list_todos: what's due, plus the open question count)
```

## Web app
`llacer serve` runs the web app on http://127.0.0.1:4823 and prints a sign-in link. It's one
process that owns the vault: the app's API, the chat's job queue, and llacer's MCP tools over
HTTP at `/mcp` all share it, so unlocking in the app also unlocks the chat's tools. Chat turns
run in Claude Code (`claude -p`) on your Claude subscription, so the `claude` CLI must be
installed and signed in. If it isn't and `ANTHROPIC_API_KEY` is set, the chat offers to use API
credits instead: it asks once per conversation and shows tokens and an estimated cost under each
reply. To use it from your phone (a VPN home, HTTPS on your own domain, passkeys, and a
background task at Windows sign-in), see [docs/remote-access.md](docs/remote-access.md). To run it
in a container instead (a `Dockerfile`, usually behind a TLS-ending proxy), see
[docs/container.md](docs/container.md). What's encrypted, what the server sees and what goes to
Anthropic: [SECURITY.md](SECURITY.md).
On a phone the web app is a shorter one of its own: Today, the Assistant, People, Health, and the rest under
More ([what it leaves out](docs/decisions/design-d4-phone.md)).
**Research** (its tab, on the PC itself) goes through the sources you add in Settings → Research: folders with
repositories, photos, documents or contacts, your commits [on GitHub](docs/setup.md#optional-github-for-research), and
Gmail, Google Calendar and Google Contacts from a Google account you [connect](docs/setup.md#optional-connect-google),
with any AI model. Without one, Gmail and Google Calendar can be read through your Claude account.
It adds what it's at least 80% sure of, asks about the rest, and learns from your answers
([how, and what it can't do](docs/decisions/design-d4-research.md)).
Settings are in [docs/configuration.md](docs/configuration.md); the plan is in
[docs/ui-build-plan.md](docs/ui-build-plan.md).
```bash
npm run web:install   # once
npm run web:build     # builds web/dist, which llacer serve serves
npm run serve
```
Or let llacer keep itself current: double-click **`Start llacer.cmd`** (or `npm start`). It
installs dependencies when they change, runs `llacer serve` (restarting it when `src/` changes) and
rebuilds `web/dist` when `web/` changes, so a browser reload shows the new app. Every minute it
also fast-forwards the checkout from its upstream branch when there are new commits and no local
changes, so merged pull requests go live on their own. `--no-pull` turns that off, `--no-open`
skips opening the browser, and other options go to `llacer serve` (e.g. `--port 4900`). It won't
start while something else (such as the `llacer service` task) holds the port.

Or as a **desktop app**: `llacer serve` and the web app in one tray app, which keeps serving
your phone while its window is closed and can start at sign-in. See [desktop/README.md](desktop/README.md).

## CLI
`llacer setup | init | doctor | tag add <slug> [--parent P] [--alias A] | tag list | index-photos | passphrase | mcp-config | serve | worker | passkey add|list|remove | service install|remove|status`
(`node src/cli/llacer.ts …`, or `npm link` to get the `llacer` command)

## Development
Start with [CONTRIBUTING.md](CONTRIBUTING.md). Node ≥ 24 runs the TypeScript directly, so there's no build step.
```bash
npm test
npm run typecheck
```
Tests never call the real Claude: a fake `claude` (`test/fixtures/fake-claude.mjs`) and a fake
Anthropic client (`test/fixtures/fake-anthropic.ts`) stand in, so no API key is needed.

The web app (`web/`, React + Vite + TypeScript) has its own `package.json`. For hot reload, run
`npm run serve` and `npm run web:dev` side by side, then sign in once through the dev server at
`http://localhost:5173/signin?t=<code>` (the code from `llacer serve`'s link); it forwards `/api` to
`llacer serve`.

`node scripts/demo-vault.ts <empty folder>` makes a vault of invented people and events to try things on, and
`node scripts/site-screenshots.ts` takes the pictures on the [website](site/index.html) with it.

## License
MIT. See [LICENSE](LICENSE).
