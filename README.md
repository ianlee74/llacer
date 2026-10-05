<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo.svg" alt="llacer logo" width="160">
  </picture>
</p>

# llacer

*llacer* is "recall" spelled backwards.

A personal second brain that keeps everything in time order. It's a folder of plain
markdown files (by default `%USERPROFILE%\llacer`; set `LLACER_VAULT` to change it)
that Obsidian can open as a vault. An MCP
server lets Claude read and write it, and six skills drive it.

## Layout
```
llacer\
  journal/YYYY/MM/<occurred-stamp>_<slug>.md      one file per entry, dated by when it happened
  private/YYYY/MM/<occurred-stamp>_<id>.md.age    age-encrypted entries
  topics/<type>/<slug>.md                          people, places, projects, orgs, pets, hobbies, media, ideas
  topics/<type>/<slug>.private.md.age              a contact's ID numbers and private notes (encrypted)
  todos/YYYY/MM/<created-stamp>_<slug>.md          To Do items: questions, tasks, journal gaps
  .brain/config.json                               settings + age public key
  .brain/identity.age                              private key, passphrase-encrypted
  .brain/tags.yaml                                 tag registry (hierarchy, aliases, event date ranges)
  .brain/research/                                 sources.yaml, rules.md, cursors, ledger, runs
  .brain/trash/                                    rejected entries (recoverable)
```
- The markdown files are the source of truth. The search index is rebuilt in memory from
  them, so no database files are synced by OneDrive.
- **Decrypted private content is never written to disk.**

## Concepts
- **occurred vs created.** An entry is filed and sorted by when the thing happened.
  `created` records when it was written.
- **events.** Dated facts mentioned inside an entry, each with its own date and
  precision. "Grandma was born 1941-03-08", written in 2026, appears in 1932 on the
  timeline.
- **Places and roles.** A place topic is a physical location. "Home" and "mom's" are
  *roles* with date ranges, resolved at the entry's date, so "home" in 2023 and "home"
  in 2026 can be different houses.
- **Tags.** Tags are data, with a hierarchy: filtering by `work` includes `acme`.
  New tags register themselves the first time they're used. Near-duplicates are flagged
  but never blocked.
- **To Do list.** Three kinds of item:
  - **questions**: llacer needs your answer. Research files these instead of waiting on
    you or guessing. Each one links to the entries, events and topics it's about, so once
    you answer, the answer is applied there and recorded on the question.
  - **tasks**: things you need to do (`brain-todo`, or "I need to remember to…" in a
    journal entry).
  - **gaps**: parts of the journal story to fill in later.

  Items are plain markdown, so you can also tick them off in Obsidian (`status: done`).
  Older `follow_ups` fields and research question lists are imported automatically.
- **Interviews.** Say "interview me" (`llacer-interview-me`) and llacer works through its
  questions, due tasks and gaps, plus months with no entries, people whose relationship
  to you is unknown, and low-confidence entries. It writes each answer back as it goes.
  The journal nudges mention due tasks and offer a question or two.
- **Contact records.** Every person, organization and pet has one record (its topic note):
  names, emails, phones, addresses, dates, organization, relations and public notes.
  Only ID numbers and private notes are encrypted, in a sidecar next to the note. Google
  Contacts imports merge field by field; edits made by hand or by research win.
- **Private tier.** Writing works without unlocking. Reading needs the passphrase,
  typed into a page on 127.0.0.1, never into chat. It auto-locks after 15 minutes.

## Setup
```bash
cd <repo>
npm install
node src/cli/brain.ts init        # creates the vault and asks for the private-tier passphrase
node src/cli/brain.ts mcp-config  # MCP server JSON for Claude
```
Register the MCP server for Claude Code (user scope):
```bash
claude mcp add -s user llacer -e LLACER_VAULT=%USERPROFILE%\llacer -- node <repo>\src\mcp\server.ts
```
For Claude Desktop chat, add the `mcp-config` output to
`%APPDATA%\Claude\claude_desktop_config.json`.

To install the skills as a plugin from a Claude Code session:
`/plugin marketplace add <repo>`, then `/plugin install llacer@llacer-local`.

## Morning brief
To show to-dos in the morning brief, add a section when you run it (or in its
scheduled task prompt):
```
Sections: llacer to-dos (from the llacer MCP server's list_todos: what's due, plus the open question count)
```

## CLI
`brain init | doctor | tag add <slug> [--parent P] [--alias A] | tag list | index-photos | passphrase | mcp-config`
(`node src/cli/brain.ts …`, or `npm link` to get the `brain` command)

## Development
Node ≥ 24 runs the TypeScript directly, so there's no build step.
```bash
npm test
npm run typecheck
```

## License
MIT. See [LICENSE](LICENSE).
