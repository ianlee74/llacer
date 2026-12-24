# Design D4, phase 1: the shell

No issue: the numbers here are issue numbers, and this came from the approved desktop redesign (mockups "D4"), so the file is named for the design. **Built:** the frame around every view. `web/src/Shell.tsx` places a top bar (`TopBar.tsx`), the view as tiles on a darker backdrop, a slot for a pane beside it, and the time spine (`Spine.tsx`) along the foot; `web/src/shell.css` styles it, with new `--shell`, `--tile*` tokens in `theme.css`. `GET /api/explore/spine` counts entries per month. The desktop app keeps its window's place (`desktop/src/window-state.ts`) and has an application menu and right-click menus (`desktop/src/menus.ts`). Tests: `test/explore.test.ts`, `test/desktop.test.ts`, `web/test/shell.test.tsx`.

**Overrides**
- **0024:** the masthead's cycling theme button is gone. Theme is System / Dark / Light in the gear's menu; storage, `data-theme` and the boot script are as 0024 has them. `theme-color` is now `--shell`. The web manifest and the Android colors keep the old background, which the app icon is drawn on.
- **0142:** the desktop app now has its own menu, which 0142 turned down. Its zoom items ask the page and only show their keys (`registerAccelerator: false`), so nothing zooms twice.
- **Pill navigation, the lock chip with its own "Lock now", and separate buttons for reminders, adding a device and signing out:** the views are text tabs, the lock is one button (locks when open, asks when locked), and the rest are in the gear's menu.
- **The ask box centered on the screen** in Today and Explore: it's centered in its tile, since a pane will sit beside the view.

**Decisions and why**
- **The Assistant's slot is `Shell`'s `pane`**, a column of `--pane-w` beside the view, never over it. [Phase 2](design-d4-assistant.md) fills it, and makes the bar's "Jump or ask…" the ask box itself.
- **Tiles are the views' own columns**, styled from `shell.css`, so no view was rewritten. Their headers sit on the backdrop ([phase 7](design-d4-views.md) moved them into the tiles).
- **The spine counts entries only**, not their events or contact records' dates: a grandparent's birthday would squeeze the journal into the last few pixels. The river shows those. It covers 200 years at most, runs through this year, and an entry known only to its year counts only when bars are years.
- **An endpoint of its own**, because the river's has years only and works out milestones, family and gaps, too much to fetch on every view.
- **Bars are three SVG paths**, a month, a quarter or a year each by the room there is; heights are a square root, so one busy month doesn't flatten the rest. Year labels are the keyboard's way in. A click opens the month or year on the river, or moves the timeline when that's showing ([phase 7](design-d4-views.md) added dragging, and Drift's window).
- **It clears if it can't reload**, because after a lock the old bars would still count private entries.
- **Hidden under 768 px wide or 600 px high.** A phone has a shell of its own ([phase 8](design-d4-phone.md)).
- **`--fg-3` is lighter in dark and darker in light**, as the mockups have it, for contrast. `--t-other`, which followed it, keeps the old values.
- **Menu items send the page an event** (`llacer:command`, `web/src/desktop.ts`) instead of loading an address, so what's being typed survives. With no page open they load `/?new` or `/?settings=…`.
- **Alt or F10 opens the menu** under the top bar: a window without a frame has no menu bar on Windows and Linux.
- **The window's place is checked against the screens' work areas:** if its top can't be reached, only its size is used, centered. Differences of up to 4 px aren't saved, because Windows rounds on scaled screens and the window would grow with every launch.
- **Right-click on a link** offers the browser only for web, mail and phone links outside llacer.
- **A timeline moved by its address no longer counts as "fitted"**, or it went back to showing everything a second after a jump from the spine.

**Not verified:** macOS and Linux (their menus are only built, not opened); a screen being unplugged for real (the rules are tested with made-up screens); the installed app, as opposed to Electron run on the checkout.
