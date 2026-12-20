# 0029: Project hub: week filter, goal and to-dos, page drag, merge/delete carry pages

Issue #29. **Built:** History's entries endpoint takes `week` (any day, normalised to its Monday with `weekOf`; 400 `week must be a date (YYYY-MM-DD).`), ANDed with `type` and `q`; `types` still comes from all entries and the reply echoes `week`. The sparkline is 26 bar buttons (empty weeks disabled, not tab stops) opening `/projects/<slug>/history?week=…`, with a `Week of … · Show all` chip. The hub returns `goal` (the topic's `goal` field, else the Goals page's opening section; capped at 600 chars with `truncated`) and `todos` (first 5 open, user order); Overview shows a Goal section (`Open Goals` / `Read the rest`) and a read-only to-do list with priority or `?` and due label. Page tabs drag (optimistic reorder, revert with `Couldn't save the page order: …`) and move with Alt+←/→ keeping focus. `ProjectPages.pagesIn`/`adopt`/`trashAll` (src/core/work.ts) let `mergeTopics` move pages and their history to the surviving project and `deleteTopic` trash them (`.llacer/trash/pages/<slug>/`, `page-history/`). MCP descriptions and `docs/ui-build-plan.md` updated.

**Decisions and why**
- **Week in the URL, History only**, so a filtered view survives reload and is shareable; Overview drops it. Weeks older than 26 are allowed from an edited URL.
- **`types` from all entries**, so type chips don't vanish while a week is chosen.
- **Goal: field wins, then the Goals page; an untouched template counts as no goal**, so new projects don't show an empty skeleton. With no goal, About shows as before.
- **Merge into a non-project is refused (dry run too) when the merged topic has pages**, matching `retypeTopic`; pages need a project folder to live in.
- **Clashing page slugs get `-2`, `-3`…** and are reported; order continues after the target's pages. `adopt` returns `{ pages, warnings }` to carry the renames.
- **A clashing folder guide (`AGENTS.md`, `_index.md`) goes to the trash, not a suffix**: a renamed guide would be read as a page.
- **Pages count as references on delete**, so a project with pages needs `force`; results report `pages` / `pages_trashed`.
- **Merge/delete accept any topic slug that isn't a path**, so topics whose files another app named still work.
- **`ProjectHub.todos` optional**, with a count-only fallback, and a fine-print note when an older remote vault ignores `week`.

**Turned down:** re-pointing wikilinks inside moved pages (redirects already resolve them); cleaning up pages orphaned earlier; merge/delete buttons in the web app (they stay MCP tools); touch drag (HTML5 DnD doesn't fire on touch; ← → buttons remain); editable to-dos in Overview; extending the sparkline beyond Overview or 26 weeks.

**Not verified:** the manual browser checks (bar click and reload, chip, drag, Alt+←/→ focus, revert on failure). `npm test` (339 pass, 2 skipped), both typechecks and the web build passed.
