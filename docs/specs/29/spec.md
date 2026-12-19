---
issue: 29
type: Feature
risk: medium
files_touched:
  - src/server/work.ts
  - src/shared/api.ts
  - src/core/work.ts
  - src/core/vault.ts
  - src/mcp/tools.ts
  - web/src/router.ts
  - web/src/api.ts
  - web/src/work/Work.tsx
  - web/src/work/Hub.tsx
  - web/src/app.css
  - test/work-api.test.ts
  - test/topics.test.ts
  - docs/ui-build-plan.md
---

# Spec: #29 Project hub: week filter, goal and to-dos in Overview, page drag, merge/delete

## Goal
Finish the project hub so that:
- History can be narrowed to one week from the sparkline.
- Overview shows the project's goal and its next open to-dos.
- Page tabs can be dragged into order.
- Merging or deleting a project topic takes its pages (`topics/projects/<slug>/`) along with it
  instead of leaving them orphaned in the vault.

## Scope
1. **Week filter**: a `week` parameter on `GET /api/work/projects/<slug>/entries`, clickable
   sparkline bars, the `?week=` URL parameter on the History tab, and a "show all" chip.
2. **Goal in Overview**: a `goal` field on `ProjectHub`, shown above About.
3. **Top open to-dos in Overview**: a `todos` field on `ProjectHub` (the first 5 open to-dos in the
   user's order), shown in the To-dos section with their priorities.
4. **Drag to reorder page tabs**, plus Alt+←/→ on a focused page tab, saved through the existing
   `POST …/pages/order`.
5. **Merge/delete take the pages along**:
   - `mergeTopics` moves the merged topic's pages, and their edit history, to the surviving project.
   - `deleteTopic` counts pages as a reason to need `force`, and trashes them (with their history).
   - Both report the pages in dry runs and results, through MCP too.

## Non-goals
- No cleanup of pages already orphaned by earlier merges or deletes.
- Wikilinks inside project pages are not re-pointed on a merge. They resolve through the redirects
  table, as other links to a merged topic do.
- No merge or delete buttons in the web app. These stay MCP tools (`merge_topics`, `delete_topic`).
- Drag on touch screens: HTML5 drag and drop doesn't fire on touch. On a phone, pages are still
  reordered with the ← → buttons in the page editor.
- Overview's to-dos are read-only (no checkbox, no priority menu). Changes happen on the To-dos tab.
- The sparkline stays on Overview only, and still covers the last 26 weeks.
- Nothing changes for health goals (`src/core/goals.ts`). They are unrelated to a project's goal.

## Behaviour

### 1. Week filter
**Server** (`history()` in `src/server/work.ts`):
- Reads `week` from the query.
- An empty or missing `week` means no filter.
- Any value `normalizeDate` accepts as a day is normalised to the Monday of its week with
  `weekOf()`. So `2026-12-10` means the week of `2026-12-07`.
- A value that isn't a date gets a 400 with `week must be a date (YYYY-MM-DD).`
- Only entries with `weekOf(e.meta.occurred) === week` are kept. This is applied before the text
  search and alongside `type`. All three filters combine (AND).
- `types` is still worked out from all of the project's entries, so the type chips don't vanish
  while a week is chosen.
- `total` counts the filtered list.
- The reply gains `week?: string`, the normalised Monday, so the client can show the week it
  actually got.
- Weeks older than the sparkline's 26 are allowed (for example from an edited URL).

**Multi-vault:** `work-vaults.ts` forwards project requests to the one vault that holds the project,
query included, so it needs no change. A remote vault running an older llacer ignores `week` and
returns everything (see Risks).

**Route** (`web/src/router.ts`):
- The projects route gains `week?: string`.
- `parseRoute` reads `?week=` only on `/projects/<slug>/history`, and keeps it only when it matches
  `^\d{4}-\d{2}-\d{2}$`.
- `formatRoute` writes `?week=<week>` only when the tab is `history` and `week` is set. Any other
  tab drops it.
- So `/projects/acme/history?week=2026-12-07` survives a reload, and Back works.

**Web:**
- `Work.tsx` passes `week` to `<Hub>`. Its `goTab(tab, week?)` puts it in the route.
- `Hub` gets a `week?: string` prop, and its `go(tab, opts?)` passes the week through.
- On Overview, the sparkline becomes a row of 26 bar buttons (see design.md). A bar with entries
  goes to `history` with `week` set. A bar with no entries is shown but disabled, so it isn't a tab
  stop.
- `History` gets `week` and `onClearWeek()`:
  - It passes `week` to `api.work.history`. `web/src/api.ts` adds `week?: string` to the query
    type and the reply.
  - Its effect depends on `week`.
  - While `week` is set, a chip shows above the count. It reads `Week of <Monday> · Show all` and
    has the accessible name `Show all weeks`. Clicking it calls `onClearWeek()`, which goes to
    `history` with no week.
  - The search text and the type chip are local state and are kept when the week changes or is
    cleared.
- Leaving History by its tab button drops the week. So does reaching History by the tab button.

### 2. Goal in Overview
`ProjectHub.goal?: { text: string; source: "field" | "page"; page?: string; truncated?: boolean }`.

`hub()` works it out in this order:
1. **Field:** the topic's `goal` frontmatter, when it is a non-empty string after trimming. Its text
   is the whole field, with `source: "field"`.
2. **Goals page:** the page with slug `goals`, or else the first page in tab order whose title is
   "Goals" (case-insensitive, trimmed). From its body:
   - If the body starts (after blank lines) with a heading, take the lines after it up to the next
     heading of the same or a higher level. Otherwise take the lines up to the first heading.
   - Treat it as empty when nothing is left after dropping blank lines and empty list items
     (`-`, `*`, `+`, `- [ ]`, `1.` with nothing after them). So the untouched template
     `## Goals\n\n- \n\n## Not doing\n\n- \n` gives no goal and the next step is tried.
   - Cap it at 600 characters, cut at the last line break before the cap, or at a word when there is
     none. Set `truncated: true` when anything was cut.
   - `source: "page"`, with `page` set to the page's slug.
3. **Neither:** `goal` is left out.

**Overview:**
- When `goal` is set, a wide **Goal** section comes first and renders `goal.text` as Markdown.
  - For `source: "page"` it ends with a link button, `Open Goals` (or `Read the rest` when
    `truncated`), that goes to `{ page: goal.page }`.
  - For `source: "field"`, nothing more is shown.
- The **About** section (the summary) stays below, unchanged, including its empty-state text.
- When `goal` is missing, Overview looks as it does today.

### 3. Top open to-dos in Overview
- `hub()` makes one call: `vault.todos.list({ about: slug, sort: "order", limit: 5 })`.
  - `open_todos` stays its `total`.
  - New `todos: WorkTodo[]` holds its `items` mapped with `workTodo()`.
- These are exactly the first five rows of the To-dos tab, which also lists open to-dos about the
  project with sort `"order"`.
- Overview's **To-dos** section:
  - Lists each to-do: a read-only priority badge (`prioLabel()` from `Todos.tsx`, so `!!!`, `P1`…
    or `–`), the title, and the due label when there is one.
  - A question to-do shows the `?` mark instead of a priority badge.
  - Clicking a row goes to the To-dos tab.
  - Below the list: `All <n> open to-dos` (a link button to the To-dos tab) when `n > 5`.
    Otherwise `Open the list`.
  - With none: `No open to-dos.` and `Open the list`.

### 4. Drag to reorder page tabs
- In `Hub.tsx`, only page tabs (not Overview, History or To-dos) are `draggable`.
- **Dragging:**
  - `dragstart` remembers the slug and adds `.dragging`.
  - `dragover` on another page tab calls `preventDefault` and marks it `.drop-before` or
    `.drop-after`, depending on which half of the tab the pointer is over.
  - `drop` works out the new slug order, updates `hub.pages` locally straight away, then calls
    `api.work.orderPages(slug, order)`.
    - On success it reloads the hub.
    - On failure it puts back the previous order and shows the error in the hub's error line for
      that moment (a `notice` state, not the full-page error).
  - A drop onto the fixed tabs, or outside the tabs, does nothing.
  - `dragend` clears the marks.
- A drag never navigates: the click that follows a drag is ignored.
- **Keyboard:** Alt+← and Alt+→ on a focused page tab move it one place, saving the same way. Focus
  stays on the moved tab. At the ends, nothing happens.
- Page tabs get the title `Drag, or Alt ← / → to move`.
- The editor's ← → buttons in `PageView` stay as they are.

### 5. Merge and delete take the pages along
**Pages of a topic:**
- These are the `*.md` files directly in `topics/projects/<slug>/` (not starting with `.`). They are
  read straight from the folder, whatever the topic's type, because `ProjectPages.dir()` refuses
  non-projects and the topic may be mid-merge.
- Page history is `.llacer/history/pages/<slug>/<page>/`.
- Other files in the folder are carried along as they are (see Edge cases).

**New `ProjectPages` methods** (`src/core/work.ts`):
- `pagesIn(slug)`: the list above, in page order.
- `adopt(from, into, { dry_run })`: plans the move and, without `dry_run`, carries it out. It returns
  `{ from: string; to: string; renamed: boolean }[]`.
  - Incoming pages keep their relative order. They are placed after `into`'s pages, with `order`
    set to last + 10, +20…
  - A taken slug becomes `<slug>-2`, `-3`…, using the same rule as `create`. Taken means one of
    `into`'s pages, or an earlier incoming page.
  - Each page file is written into `topics/projects/<into>/` with its new order (the title, body and
    dates are unchanged). Then the old file is removed.
  - Its history folder is moved to `.llacer/history/pages/<into>/<new slug>/`. If that folder
    already exists, the versions are moved in one by one, with a `-2`… suffix on a name clash.
  - The empty `topics/projects/<from>/` and `.llacer/history/pages/<from>/` folders are removed.
- `trashAll(slug)`:
  - Trashes each file in `topics/projects/<slug>/` with `vault.trashFile(rel, "pages/<slug>")`, the
    same layout as `ProjectPages.remove`, so they land in `.llacer/trash/pages/<slug>/`.
  - Moves `.llacer/history/pages/<slug>/` with `trashFile(rel, "page-history")`. A later project
    with the same slug doesn't inherit it.
  - Removes the empty folder.
  - Returns the trashed paths.

**`mergeTopics(from, into)`:**
- When `from` has pages and `into` isn't a `projects` topic, it throws before anything changes, dry
  run included:
  `"<from>" has project pages (topics/projects/<from>/); merge it into a project, or move or delete
  the pages first.`
- Otherwise the result gains `pages?: { from; to; renamed }[]`, present when `from` had pages. It
  comes from `adopt(…, { dry_run: true })` in a dry run.
- A rename adds a warning: `Page "<slug>" was renamed "<slug>-2" (the name was taken in <into>).`
- The real move runs after the references are re-pointed and before `from`'s file is trashed and
  removed from the store. A failure while moving pages therefore leaves `from` in place, and the
  merge can be run again.
- Any pages already moved stay in `into`. That is harmless: on a re-run they are just no longer in
  `from`.

**`deleteTopic(slug)`:**
- The result gains `pages?: string[]` (the page slugs), present when there are pages, in dry runs
  too.
- `referenced` also counts pages. Without `force`, nothing is deleted. The advice adds:
  `It has <n> project page(s); force moves them to the trash too.`
- With `force`, `trashAll(slug)` runs before the topic file is trashed. The result gains
  `pages_trashed?: string[]`.
- `TopicMergeResult` and `TopicDeleteResult` in `vault.ts` get the new optional fields.

**MCP** (`src/mcp/tools.ts`): no new parameters. The descriptions gain:
- `merge_topics`: "A project's pages (topics/projects/<from>/) move to `into` with their history.
  A clashing page name gets -2, reported in `pages` and `warnings`. A topic with pages can only be
  merged into a project."
- `delete_topic`: "A project's pages count as references (listed in `pages`). With force they go to
  the trash too."

## Edge cases
- **Week:**
  - `week` on a week with no entries: an empty list, `total: 0`, with the chip still shown so the
    user can get back.
  - An invalid `?week=` in the URL is dropped by `parseRoute`, so the full History is shown.
  - Entries whose `occurred` has a time: only the date part counts. `weekOf` already slices.
  - Private entries while locked are still left out, as today.
- **Goal:**
  - A `goal` field that isn't a string (a list, say) is ignored.
  - A Goals page with only a heading: no goal.
  - A Goals page that is private? Pages aren't encrypted today, so this doesn't arise.
  - Renaming the Goals page's title keeps slug `goals`, so it is still found.
- **To-dos:** fewer than 5 open: show them all. To-dos whose `about_topics` names the project second
  are included, the same as the To-dos tab.
- **Drag:**
  - Dropping a tab on itself, or where it already is: no request.
  - A request fails, for example because a page was deleted in another window: the previous order is
    restored and the error is shown.
- **Merge:**
  - `from` has an empty pages folder: it is removed, and no `pages` is reported.
  - `into` has no pages folder: it is created.
  - A non-project into a project (`from` has no pages): unchanged, with the existing type warning.
  - A project into a project: pages move.
  - A project with pages into a non-project: refused.
  - A project without pages into a non-project: allowed, with the existing warning.
  - A non-`.md` file in `from`'s folder (an image, say) is moved with its name kept. If the name
    clashes, the moved file gets a ULID suffix (as `trashFile` does), with a warning.
  - Pages linking `[[from]]` resolve through the redirect that the merge already writes.
- **Delete:**
  - The trash already has `.llacer/trash/pages/<slug>/<page>.md` from an earlier page delete:
    `trashFile` already adds a ULID suffix.
  - Locked vault: pages aren't encrypted, so locking doesn't affect them. The existing
    `requireReadable` check still applies first.

## Tests that prove it
**`test/work-api.test.ts`**, extending the "projects, hubs, history, pages…" test or a new test
beside it:
- **History `week`:**
  - Entries in two different weeks, `?week=<Monday>` → only that week's entries.
  - `?week=<a Wednesday>` → the same, with `week` in the reply equal to the Monday.
  - `week` combined with `type` and `q` narrows further.
  - `types` is unchanged.
  - `?week=nonsense` → 400.
- **Hub `goal`:**
  - No field and no page → absent.
  - Goals page created from the template text → absent.
  - A Goals page with `## Goals\n\n- Ship v1\n\n## Not doing\n\n- X` → `text` contains "Ship v1",
    not "Not doing", with `source: "page"` and `page: "goals"`.
  - A body over 600 characters → `truncated: true`.
  - A `goal` field on the topic wins over the page.
- **Hub `todos`:**
  - Seven open to-dos about the project, reordered with `POST /todos/order` → `todos` holds the
    first five in that order, with their priorities, and `open_todos` is 7.
  - A done to-do isn't listed.
- **Page order:** the existing `POST …/pages/order` test covers saving. Add one case where moving
  the last page to the front gives that order back from the hub.

**`test/topics.test.ts`**:
- **Merge, project into project:**
  - `a` has pages `goals` and `notes`, `b` has `goals` → after the merge, `b` has `goals`, `notes`
    and `goals-2` (in that order), with `renamed: true` for `goals-2` and a warning.
  - `topics/projects/a/` is gone.
  - Page history moved under `pages/b/goals-2`.
  - A dry run reports the same `pages` and changes nothing on disk.
- **Merge, into a non-project:** `a` has pages, `b` is `orgs` → throws (dry run too), and nothing
  moved.
- **Delete:**
  - A project with pages and no other references: without `force` → `deleted: false`, `pages`
    listed.
  - A dry run lists `pages`.
  - With `force` → the folder is gone, the files are in `.llacer/trash/pages/<slug>/`, history is in
    `.llacer/trash/page-history/`, and `pages_trashed` is listed.
- **Delete, no pages:** behaviour and result as before (no `pages` key).

**Manual checks in the web app** (`npm run web:dev`):
- Click a bar → History with the chip, and the URL has `?week=`. Reload keeps it. "Show all" clears
  it. Search and type still apply.
- Overview shows the goal and up to 5 to-dos.
- Drag a page tab and reload → the order is kept. Alt+→ on a focused tab moves it.

Run `npm test`, `npm run typecheck` and `npm run web:build`.

## Risks
- **Merge and delete move vault files (medium).** A bug could misplace pages or history. Mitigations:
  - Pages move before the source topic is trashed, so a failed merge can be run again.
  - Delete uses the trash, never `unlink`.
  - Dry runs report the plan.
  - The tests cover collisions and the refusal.
- **Behaviour change for `delete_topic`:** a project with pages that used to delete without `force`
  now needs it. This is intended, and is documented in the tool description.
- **Older remote vaults** ignore `week` and return unfiltered History. The reply then has no `week`.
  The client shows the chip from the route anyway, so the list could look wrong. Mitigation: when
  the reply lacks `week` while one was asked for, show `This vault's llacer is too old to filter by
  week.` under the chip.
- **The goal heuristic** may pick up text the user didn't mean as "the goal". It is capped, shows
  its source page, and the `goal` field overrides it.
- **No automated UI tests:** the drag and keyboard behaviour is checked by hand.
