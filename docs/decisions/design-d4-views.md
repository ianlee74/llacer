# Design D4, phase 7: Explore, Health, Projects and Today

From the approved desktop redesign (mockups "D4"). **Built:** the insides of the views, in the shell's look: a tile's header is a teal line over a title (`web/src/LensHead.tsx` in Explore), with its controls as a segmented control or pills beside it. Mockups existed for Explore and Today; Health and Projects carry the same language over. The day's private-entries line is in [the journal decision](design-d4-journal.md). Tests: `web/test/shell.test.tsx` (the strip), `web/test/record.test.tsx`.

**Overrides**
- **[Phase 1](design-d4-shell.md):** "Their headers sit on the backdrop." Today's and Health's are now the top of their tile; Projects' two buttons still sit above its tiles.
- **[Phase 1](design-d4-shell.md):** "A click opens the month or year on the river, or moves the timeline." In People › Drift it now moves the window instead.
- **[Phase 2](design-d4-assistant.md):** "puts the record under the drawing below 1400 px". It goes by the view's own width now.

**Decisions and why**
- **Explore lays out by the room it has**, not the window's, because the pane's width changes it. From 1080 px: the lens list, the drawing and the record side by side. From 820 px: the lenses are a row on top, and the record stays beside the drawing (a 1440 px window with the pane open). Under that, the record goes under the drawing. A window under 900 px keeps the bottom sheet.
- **One tab list for the lenses**, turned from a list into a row by CSS, so there's one set of controls to keep right.
- **Health's views are the same list** (Day, Trends, Plan, Foods, Goals), with the same styles and the same 1080 px switch to a row on top, so the two pages match. They were a segmented control at the right of its header, where the Trends range still is. The phone keeps its tabs.
- **With nothing picked, the record's tile shows only when there's plenty of room** (1300 px). It would be an empty column.
- **The strip marks Drift's window and can be dragged there and on the timeline.** Drift's span is 1, 2 or 5 years and the timeline's is its zoom, so a drag moves the window and doesn't set its length. No lens takes a free range. Elsewhere a click opens the month, as before. Drift keeps its own slider, which works from the keyboard.
- **"Ask about Maya" goes to the open chat** ("Tell me about Maya Ortiz."), like the ask box.
- **What a locked record hides is one rose row**, naming only the kinds the server already told the page about, with no number.
- **An entry's title and labels wrap among themselves**, and its buttons are a group that doesn't, so a long title no longer pushes them to a second line. It's one component, so Today, the side panel and a project's history all have it.
- **Journal rows lost their boxes**, except one being written or edited, and private ones.
- **Places keeps its map buttons on the map**, where maps have them. The constellation's and the family tree's moved to the header.
- **A locked day with only private entries is titled "Nothing to show"**, not "Nothing here", which the row under it would contradict.
- **Light theme colors are darker** (`--fg-3`, `--accent`, `--live`, `--danger` and four more), because small text on the tinted tiles was under 4.5:1. `--accent-text` is the accent for small text on a raised surface.

**Found on the way:** the Assistant's box measured its height only when its text changed, so when it got wider it kept lines it no longer needed. It now measures again when its width changes. That is the likely cause of an ask box seen too tall after going from 150% zoom to 100%, but that exact case didn't happen again here, before or after.

**Not verified:** a touch drag on the strip (only a mouse, and made-up pointer events). Contrast was measured on page text while locked, not on labels inside drawings. The phone layout is the next phase; narrow windows were only checked for things running off the side.
