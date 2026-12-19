# Plan: #29

The steps are in build order. Each step leaves `npm test` and `npm run typecheck` passing.

1. **History `week` on the server.**
   - Files: `src/server/work.ts` and `test/work-api.test.ts`.
   - In `history()`, read and validate `week` (400 on a bad value) and normalise it with `weekOf()`.
     Filter before the text search, keep `types` built from all entries, and return `week`.
   - Check: the new week assertions pass (filter, Wednesday normalised to Monday, combined with
     `type` and `q`, 400).

2. **Hub `todos` and `goal` on the server, and the shared type.**
   - Files: `src/server/work.ts`, `src/shared/api.ts` and `test/work-api.test.ts`.
   - Replace the `limit: 1` count with one `todos.list({ about, sort: "order", limit: 5 })` call.
     Add `todos` and keep `open_todos = total`.
   - Add a `projectGoal(t, pages)` helper: the field first, then the Goals page section, with the
     template counted as empty and the 600-character cap.
   - Add `goal?` and `todos` to `ProjectHub`.
   - Check: the goal and to-do tests pass, and `npm run typecheck` is clean.

3. **`ProjectPages.pagesIn`, `adopt` and `trashAll`.**
   - File: `src/core/work.ts`.
   - Read straight from the folder, whatever the topic's type.
   - In `adopt`: plan the renames and orders, then write the new files, remove the old ones, move the
     history folders and remove the empty folders.
   - In `trashAll`: trash each file into `pages/<slug>`, trash the history into `page-history`, then
     remove the folder.
   - Check: covered by step 4's tests. Typecheck is clean.

4. **`mergeTopics` and `deleteTopic` take the pages along.**
   - Files: `src/core/vault.ts` and `test/topics.test.ts`.
   - In merge: refuse (dry run too) when `from` has pages and `into` isn't a project. Add
     `pages`/warnings from `adopt(dry_run)`. Run `adopt` after re-pointing and before the
     `trashFile`/`removePath` of `from`.
   - In delete: list `pages`, count them in `referenced`, extend the advice, and run `trashAll`
     under `force` before the topic file. Return `pages_trashed`.
   - Extend `TopicMergeResult` and `TopicDeleteResult`.
   - Check: the topics tests pass (collision rename and order, history moved, the refusal changes
     nothing, delete needs force, the trash layout, the dry runs change nothing). The existing
     merge/delete tests in `test/topics.test.ts`, `test/mcp.test.ts` and `test/server.test.ts`
     still pass.

5. **MCP descriptions.**
   - File: `src/mcp/tools.ts`.
   - Update the `merge_topics` and `delete_topic` descriptions (spec §5).
   - Check: `npm test`, with `test/mcp.test.ts` green.

6. **The route and API client carry the week.**
   - Files: `web/src/router.ts`, `web/src/api.ts` and `web/src/work/Work.tsx`.
   - Add `week?` to the projects route. Parse `?week=` on `/history` only, and format it only for
     `history`.
   - Add `week` to the `history()` query and reply types.
   - Have `goTab(tab, week?)` pass `week` to `<Hub>`.
   - Check: `npm run web:build`. Opening `/projects/<p>/history?week=2026-12-07` by hand keeps it,
     and `/projects/<p>?week=…` drops it.

7. **Sparkline bars and the History chip.**
   - Files: `web/src/work/Hub.tsx` and `web/src/app.css`.
   - Replace the SVG with a row of 26 bar buttons: disabled when empty, full-height hit areas,
     accessible names.
   - Pass `week` and `onClearWeek` to `History`, add `week` to its effect, and show the
     `Week of … · Show all` chip, plus the old-vault note when the reply lacks `week`.
   - Check by hand: click a bar, reload, Show all, search and type still apply. Tab reaches only the
     non-empty bars.

8. **Overview goal and to-dos.**
   - File: `web/src/work/Hub.tsx`, importing `prioLabel` from `Todos.tsx`, and `web/src/app.css`.
   - Add the Goal section first (with `Open Goals` or `Read the rest`).
   - Add the To-dos section list (priority badge or `?`, title, due), `All <n> open to-dos` or
     `Open the list`, and `No open to-dos.`
   - Check by hand with the template Goals page (no Goal section), a filled-in one, and a `goal`
     field. Check with 0, 3 and 7 to-dos.

9. **Drag and Alt+←/→ on page tabs.**
   - Files: `web/src/work/Hub.tsx` and `web/src/app.css` (`.drop-before` and `.drop-after`; reuse
     `.dragging`).
   - Make page tabs draggable, with drop-position marks, an optimistic reorder, revert and a notice
     on failure, no navigation after a drag, Alt+←/→ with focus kept, and the title hint.
   - Check by hand: drag, reload, order kept. Alt+→ moves and keeps focus. The fixed tabs don't
     move. Stop the server and drag: the order reverts and a notice shows.

10. **Docs.**
    - File: `docs/ui-build-plan.md`.
    - In the project hub line, note the week filter, Overview goal and to-dos, and page-tab drag. In
      the topic tools notes, note that merge and delete carry project pages.
    - Check: read through it.

11. **Final check:** `npm test`, `npm run typecheck` and `npm run web:build`. Commit.
