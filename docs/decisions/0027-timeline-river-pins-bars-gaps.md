# 0027: Timeline river: milestone pins, fuzzy-date bars, gap → to-do (#27)

**Built.** `GET /api/explore/river` also returns `milestones`, `spans` and `gap_todos`; year counts are unchanged. River draws blurred bars (3 lanes wide, 2 narrow) and lane-placed pin labels (2 or 1 lanes; the rest as dots, hollow for rough dates) under the axis, with ‹ › where the zoom clips a bar. Empty years under a decade or approx date become `ROUGH` gaps. Tapping a gap (or Enter on the chart) opens a menu: "Add a gap to-do" or "Interview me about these years", which opens Converse with an outline-first question and sends nothing. `rv-data` gains Milestones, Gaps and Rough dates tables. `POST /api/work/todos` takes `gap_from`/`gap_to` for gap to-dos.

**Decisions** (the triage's open questions had no owner answers; each is a filter or constant, easy to change):
- **Pins: owner and immediate family only** (parent, child, spouse/partner, sibling via `FamilyGraph` from the `relationship: self` record). An entry event naming nobody is the owner's. Rejected: every contact's dates, because imported birthdays would swamp the river. Without a self record, pins are sparse but never wrong.
- **Pin kinds:** birth, death, marriage, divorce, adoption, graduation, move, job, plus home/work role starts as moves and new jobs. Generic `milestone` events and event tags aren't pins. A same-month event beats a role start. Capped at 200 by kind rank; pins never stretch the year range.
- **Bars add to the river, not replace.** The "Sometime in" card stays, and fuzzy items still count once in their start year. Rejected: spreading counts across the interval, which would change existing totals. Multi-year spans with no named precision are labelled `range`. Capped at 500, narrowest first.
- **Gap to-dos:** fixed title `Write about a–b` so the store's dedupe catches repeat taps; no default `work` tag; 400s for bad or backwards dates. The river lists open gap to-dos so gaps show `· TO-DO`. "Add" is disabled only when one open to-do covers the whole gap; partial overlap still allows a full-range one (no exact-match dedupe).
- **To-dos through every reader:** `VaultReader` gained `todos.all()` and `UnionView` merges every vault's to-dos (the spec wrongly assumed this existed).
- **Accessibility:** the SVG stays `role="img"`; the tables are the keyboard and screen-reader path. Escape closes the menu via a page-wide listener, since focus is lost once the button becomes its result.
- **Interview** switches to Converse on every layout, as Health's Ask does.

**Verification.** Server tests cover pins, spans, counts, gap to-dos, locked/unlocked privacy and the to-do route. No web harness yet (#32), so drawing and clicks are only type-checked; manual browser checks weren't done.
