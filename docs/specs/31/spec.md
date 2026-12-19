---
issue: 31
type: Feature
risk: low
files_touched:
  - src/mcp/tools.ts
  - src/server/tool-events.ts
  - src/agent/prompts.ts
  - skills/journal/SKILL.md
  - skills/todo/SKILL.md
  - docs/ui-build-plan.md
  - test/mcp.test.ts
  - test/mcp-vaults.test.ts
---

# Spec for #31: MCP tools for drafts and templates

## Goal
Let Claude list, create, change, append and discard the web app's drafts, and save and delete
templates, over MCP. The tools do the same as `/api/work/drafts` and `/api/work/templates` and use
the storage that already exists (`Drafts` and `Templates` in `src/core/work.ts`). The skills say
when to use them.

## Scope
- Seven new tools in `src/mcp/tools.ts`, in the "Projects and templates" section next to
  `list_templates`: `list_drafts`, `create_draft`, `update_draft`, `append_draft`,
  `discard_draft`, `save_template` and `delete_template`.
- `list_drafts` is added to `READ_ONLY`.
- The tool guide (`instructions()`, the "Projects" line) names the new tools and says what a draft
  is.
- The `interview_agenda` description is reworded: "pending drafts" becomes "research entries
  waiting for review", so it isn't confused with work drafts.
- `src/agent/prompts.ts`: `discard_draft` and `delete_template` join the Converse rule "Merges and
  deletes: always confirm first".
- `src/server/tool-events.ts`: `append_draft` reports the entry it created, like `create_entry`
  does, so Converse shows the change.
- Skills: `skills/journal/SKILL.md` and `skills/todo/SKILL.md`.
- `docs/ui-build-plan.md`: the MCP line of the Projects/Today section lists the new tools.
- Tests in `test/mcp.test.ts` and `test/mcp-vaults.test.ts`.

## Non-goals
- No change to `src/core/work.ts` or the web API. In particular, `Drafts.discard` still deletes the
  file outright (it doesn't go to the trash), as it does from the web app.
- `interview_agenda` doesn't list work drafts.
- `update_draft` doesn't take `conversation`, which the web app sets for Today's review.
- No `read_draft` or `read_template` tool. Drafts and templates are few and short, and their list
  tools return the whole text.
- The journal-today, interview-me and tellme skills don't change.
- No UI change, so there is no design.md.

## Behaviour

### Shared
- Every tool takes `...writeVault`, so with several vaults there is a `vault` parameter, and with
  one there isn't. Each tool reaches the vault through `targetOf({ vault })`, so a vault on another
  computer is forwarded there (`RemoteCall`), the same as for the other write tools.
- With several vaults, results are wrapped with `tagged(b, …)` so they say which vault they came
  from.
- A draft is returned as the web API returns it (`draftView`): its meta without `kind`, plus `body`
  and `rev`. That is `{ id, title, type?, project?, template?, started, saved, view?, conversation?,
  body, rev }`. The helper is a few lines in `tools.ts`, so the MCP code doesn't import from
  `src/server`.
- **Finding a draft by id** (`update_draft`, `append_draft`, `discard_draft`): with `vault`, only
  that vault is looked in. Without it, the default vault is tried first, then the other open local
  vaults. A new helper, `vaultOfDraft(id, vault?)`, does this by trying `drafts.get(id)` in each
  vault. If no vault has the draft, the error is `Draft <id> not found.`, and with several vaults it
  adds: `If it's in a vault on another computer, name that vault.`

### Drafts
- **`list_drafts`** `{ vault? }` returns `{ drafts: Draft[] }`, oldest first by `started`. It is
  read-only. Description: "Drafts being written in the web app's Today and Projects views
  (autosaved; they become journal entries on append_draft): title, type, project, the whole text and
  `rev`."
- **`create_draft`** `{ title?, type?, project?, template?, body?, view?: "inline"|"panel"|"full",
  vault? }` calls `drafts.create`. With `template`, the template's body is copied in with
  `{{date}}`, `{{time}}` and `{{project}}` filled. Its type, project, panel view and name are used
  wherever the call leaves them out. A `project` that isn't a projects topic is an error (`No
  project "x".` or `"x" is a people topic, not a project.`). An unknown template gives `No template
  "x".`. The tool returns the draft.
- **`update_draft`** `{ id, title?, type?, project?, view?, body?, expected_rev?, vault? }` calls
  `drafts.save`. A field that is left out stays as it is, and an empty string clears it (title
  becomes ""). `body` replaces the whole text. If `expected_rev` is given and differs from the
  draft's current `rev`, nothing is written and the tool fails with the `ConflictError` message
  followed by ` Its rev is now <current>; read it again with list_drafts before changing it.`. The
  tool returns the draft with its new `rev`. Description: say to pass the `rev` it last read as
  `expected_rev` whenever the user might be typing in the web app at the same time.
- **`append_draft`** `{ id, end?, vault? }` calls `drafts.append`. That creates a journal entry
  with the draft's title (or its first line, or "Untitled"), body, type and project. The entry's
  `occurred` is the draft's `started`, and its `end` is `end` or now. Each unchecked `- [ ]` item
  becomes a task to-do (`origin: "journal"`) linked to the entry and to the project, and then the
  draft is deleted. The tool returns whatever `append` returns, tagged with the vault: the
  `createEntry` result (`id`, `warnings` and so on) with `todos_created` including the new task
  ids. An empty draft (no title, no text) is an error: `The
  draft is empty.`. Description: say its `- [ ]` items become to-dos, so they shouldn't also be
  added with `add_todo`.
- **`discard_draft`** `{ id, vault? }` calls `drafts.discard` and returns `{ discarded: id }`.
  Description: "Throw a draft away. It is deleted, not moved to the trash, so confirm with the user
  first."

### Templates
- **`save_template`** `{ slug?, name, type?, project?, panel?, body, vault? }` calls
  `templates.save`. The slug is `slug` (slugified), or the slugified name if `slug` is left out. If
  a template with that slug exists, it is replaced. Using a built-in's slug (`meeting`,
  `one-on-one`, `standup`, `decision-record`) saves your own copy, which `list_templates` then
  shows in place of the built-in, without `builtin: true`. A missing or blank name is an error: `A
  template needs a name.`. The tool returns the saved template. Description: list the placeholders
  `{{date}}`, `{{time}}` and `{{project}}`, and say that changing a built-in means saving with its
  slug.
- **`delete_template`** `{ slug, vault? }` calls `templates.remove` and returns `{ removed: true,
  builtin_restored }`. Your own template goes to `.llacer/trash`. Deleting your copy of a built-in
  brings back the built-in (`builtin_restored: true`). Deleting a built-in you haven't changed is an
  error (`"meeting" is built in; change it instead (that saves your own copy).`), and so is an
  unknown slug (`No template "x".`).

### Tool guide (`instructions()`)
The "Projects" line becomes, in substance: projects pages as now; "Drafts (list_drafts /
create_draft / update_draft / append_draft / discard_draft) are entries still being written in the
web app's Today and Projects views. append_draft makes the entry, and its `- [ ]` items become
to-dos. Templates (list_templates / save_template / delete_template) give meeting notes and other
repeated entries their shape."

### Converse (`src/agent/prompts.ts`)
In "Merges and deletes: always confirm first", add discarding a draft (`discard_draft`, which
deletes it outright) and deleting a template (`delete_template`, which goes to `.llacer/trash`) to
the list of things never done without a yes. In step 1, look them up with `list_drafts` or
`list_templates`.

### Tool events (`src/server/tool-events.ts`)
Add `case "append_draft"`: `{ ...event, change: "created", ref: entry(r.id) }`.

### Skills
- **journal** (around line 117, after the `list_templates` sentence): keep creating entries
  directly with `create_entry`. Use `create_draft` only when the user asks for a draft or to "keep
  notes" on something still going on, such as a meeting in progress, which they'll add to and send
  later. Start it from a template when one fits (`template: "meeting"`), and add to it with
  `update_draft`, passing `expected_rev`. When they say it's done, call `append_draft`, and don't
  also call `create_entry`. If the user asks to change how a template looks, call `save_template`
  (on a built-in, that saves their own copy). Also add one line to make clear that the "draft"
  shown in chat for confirmation is not a saved draft.
- **todo**: in "Add an item", add that a draft's `- [ ]` items become to-dos when it's appended
  (`append_draft`), so they aren't added again with `add_todo`. Also add that "start notes on this
  task" opens a draft (`create_draft`) titled after the to-do, with its project, as the web app's ✎
  does.

## Edge cases
- `update_draft` with only `expected_rev`, or with no fields at all, still saves (it updates
  `saved`) and returns a new `rev`. That's harmless, and it's what the web API does too.
- `update_draft` with `project: ""` clears the project. With a slug that isn't a project, it fails
  before writing.
- A malformed id (not a 26-character ULID) is `Draft <id> not found.` and never touches the file
  system outside `drafts/`.
- `append_draft` on a draft with only a title makes an entry with an empty body. `- [ ]` items
  repeated in the body make one to-do each (`openTasks` removes duplicates).
- `save_template` whose name slugifies to nothing ("!!!") fails: `A template needs a name with
  letters or digits.`.
- `delete_template` on a built-in you saved a copy of, called twice: the first call restores the
  built-in, and the second fails because the built-in hasn't been changed.
- Several vaults: a draft id that only exists in the `work` vault is found by `update_draft` without
  `vault`. A template saved with `vault: "work"` doesn't show in the default vault's
  `list_templates`.
- A vault on another computer whose llacer doesn't have these tools yet: the forwarded call fails
  with that llacer's "unknown tool" error. This is the same as for any new tool, and nothing
  special is done.
- A tool policy (`ToolPolicy.allow`/`deny`) can hide any of the new tools, the same as for any
  other tool.

## Tests that prove it
In `test/mcp.test.ts`, either a new `test("MCP server: drafts and templates", …)` or added to the
projects test, which already makes `q4-offsite`:
1. `listTools` includes all seven, and `list_drafts` has `annotations.readOnlyHint === true` while
   `create_draft` doesn't.
2. `create_draft({ template: "meeting", project: "q4-offsite" })`: the title is "Meeting", the type
   is "meeting", and the body has today's date and "Q4 offsite" filled in, with no `{{`.
   `list_drafts` then has one draft.
3. `update_draft({ id, body: "…\n- [ ] Book the bus\n- [x] Done already", expected_rev: rev })`
   succeeds and returns a different `rev`. The same call again with the old `rev` fails with an
   error matching `/changed somewhere else/` and `/rev is now/`.
4. `update_draft` with `project: "jane-doe"` (a person) fails with `/not a project/`.
5. `append_draft({ id })`: the result has an `id`, and `todos_created` has exactly one entry. That
   to-do (`read_todo`) is titled "Book the bus" and its `about_entries` includes the new entry.
   `read_entry` shows `type: "meeting"` and `project: "q4-offsite"`. `list_drafts` is empty
   afterwards.
6. `append_draft` on a blank `create_draft({})` fails with `/empty/`. `discard_draft` on it returns
   `{ discarded: id }`, and `list_drafts` is empty. `discard_draft` again fails with `/not found/`.
7. `save_template({ name: "Retro", body: "## Went well\n" })` returns `slug: "retro"`, and
   `list_templates` includes it. `delete_template({ slug: "retro" })` returns `{ removed: true,
   builtin_restored: false }`, and the template is gone from the list.
8. `save_template({ slug: "meeting", name: "Meeting", body: "My own" })`: in `list_templates`,
   `meeting` has the body "My own" and no `builtin` flag. `delete_template({ slug: "meeting" })`
   returns `builtin_restored: true`, and `meeting` is built in again (`builtin: true`). A second
   `delete_template({ slug: "meeting" })` fails with `/built in/`.
9. `save_template({ name: "  " })` fails with `/needs a name/`.

In `test/mcp-vaults.test.ts`, a new test with the two vaults (personal, which is the default, and
work):
10. `create_draft({ title: "Standup notes", vault: "work" })` is tagged `vault: "work"`.
    `list_drafts({})` (personal) is empty, and `list_drafts({ vault: "work" })` has it.
    `update_draft({ id, body: "- [ ] Ping Sam" })` without `vault` finds it in work.
    `append_draft({ id })` creates the entry and the to-do in work. Check this with the
    vault tag on the result and by reading the entry in work (or by finding it absent from
    personal), whichever the existing helpers in that file make easiest.
11. `save_template({ name: "Retro", body: "x", vault: "work" })` shows in work's `list_templates`
    and not in personal's.

`npm test` and the typecheck pass.

## Risks
- **`discard_draft` can't be undone.** It deletes the file, as the web app's Discard does. This is
  mitigated by the tool description and the Converse confirm-first rule. Sending drafts to the
  trash would be a change to core behaviour and belongs in a separate issue.
- **Concurrent edits.** Claude and the web editor can write the same draft. `expected_rev` guards
  against this only when Claude passes it, so the skill and the tool description tell it to.
  Without it, the last write wins, as it does between two browser tabs today.
- **Duplicate to-dos.** Claude might add a draft's `- [ ]` items with `add_todo` and then append the
  draft. The skills and the `append_draft` description warn against it, and `add_todo` already
  reports `created: false` for an exact duplicate.
- **Choosing the wrong vault.** Without `vault`, `create_draft` and `save_template` write to the
  default vault. That's the same rule as for every other write tool, and the result says which
  vault was used.
- Everything else is small, low-risk wiring around tested core code.
