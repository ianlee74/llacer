# Intent: #29 Project hub: week filter, goal and to-dos in Overview, page drag, merge/delete

This is the intent comment on the issue (`<!-- sdlc:intent -->`). The four open questions at the end
are still unanswered in the issue's comments. Each one says what the spec assumes; the owner can
override any of them when reviewing the spec.

## Summary
Finish the project hub. Five additions:
- a clickable activity sparkline that filters History to one week
- the project's goal shown in Overview
- the project's top open to-dos listed in Overview
- drag to reorder page tabs
- project pages that follow the topic when it is merged or deleted

## Type and rationale
Feature. These are five additions found by comparing `main` with the Interface Design doc and
`docs/ui-build-plan.md`. Nothing that exists today is broken. However, deleting or merging a project
currently leaves its pages orphaned on disk.

## Problem or goal
- **Week filter:** `history()` in `src/server/work.ts` filters only by `q` and `type`. The sparkline
  (the `.spark` SVG in `Hub.tsx`, shown only on Overview) can't be clicked. Clicking a week should
  open History filtered to that week, with a clear "show all" that removes the filter.
- **Goal:** Overview shows only `hub.summary` (the topic body). It should show the goal, taken from
  the project's Goals page (a default page template) or from a `goal` field.
- **To-dos:** the hub returns only a count, `open_todos`. Overview should list the top 5 open to-dos
  in the user's order (`sort: "order"`), each with its priority.
- **Page drag:** page tabs move only with the ← → buttons (`move(-1/1)`). Add drag and drop. The
  server already saves a new order with `ProjectPages.reorder`.
- **Merge/delete:** `vault.mergeTopics` and `vault.deleteTopic` trash only the topic file, so
  `topics/projects/<slug>/` is left behind. A merge should move those pages to the surviving topic. A
  delete should trash them. `retypeTopic` already refuses to change a project's type while that
  folder exists.

## Affected areas
- `web/src/work/Hub.tsx` (sparkline, Overview, History, page tabs)
- `src/server/work.ts` (`hub`, `history`, routes in `handleWork`)
- `src/shared/api.ts` (`ProjectHub` type)
- `src/core/vault.ts` (`mergeTopics`, `deleteTopic`, `trashFile`)
- `src/core/work.ts` (`ProjectPages`, page order)
- `src/mcp/tools.ts` (the merge and delete results report pages)

## Acceptance hints
- Clicking a sparkline bar opens History with only that week's entries and a visible "show all".
  The existing search and type filters still work alongside it.
- Overview shows the goal when there is one, and falls back sensibly when there isn't.
- Overview lists up to 5 open to-dos in the user's order, each with its priority, plus a link to the
  full list.
- Dragging a page tab saves the new order. The ← → buttons still work, and there is a keyboard
  alternative to dragging.
- Deleting a project trashes its pages. Merging moves the pages to the surviving project. Dry runs
  report what would happen to the pages.

## Open questions (unanswered; what the spec assumes)
1. **Where does the goal come from, and how much of it does Overview show?**
   *Assumed:* the topic's `goal` field when it is set. Otherwise the Goals page (slug `goals`, or else
   the first page titled "Goals"), showing the text under its first heading up to the next heading,
   capped at about 600 characters, with a link to the full page. An untouched template counts as no
   goal. With no goal, Overview shows the summary as it does today.
2. **On a merge, what happens when page slugs collide, or when the surviving topic isn't a project?**
   *Assumed:* an incoming page whose slug is taken is renamed `<slug>-2`, `-3`… and the rename is
   reported. When the merged topic has pages and the surviving topic isn't a project, the merge is
   refused (dry run too), the same way `retypeTopic` refuses.
3. **Should `deleteTopic`'s reference check count project pages, so a project with pages needs
   `force`?**
   *Assumed:* yes. Pages are listed in their own `pages` field (in dry runs too), they block the
   delete without `force`, and with `force` they go to the trash.
4. **Is the week filter a URL/query parameter (`week=YYYY-MM-DD`, Monday-based like `weekOf`) that
   survives a reload?**
   *Assumed:* yes: `/projects/<slug>/history?week=YYYY-MM-DD`. Any date is normalised to the Monday of
   its week.
