# Plan for #142: Zoom levels

1. **`web/src/zoom.ts` and its tests.** Write `LEVELS`, `DEFAULT`, `KEY = "llacer.zoom"`,
   `parse`, `step`, `readLevel` and `writeLevel` (try/catch), `applyZoom` (sets `style.zoom` and
   `--zoom` on `<html>`, or removes both at 100), `setZoom`, `subscribe`, `useZoom`
   (`useSyncExternalStore`), the lazy cross-tab `storage` listener, the wheel gatherer, `keyAction`
   and `localPoint`. Nothing touches `window` at import. Add a comment saying that any view with
   its own wheel zoom must call `preventDefault()` on its own element. Write `test/zoom.test.ts`
   (spec tests 1–6).
   Check: `npm test` and `npm run typecheck`.

2. **Boot script and startup.** `web/index.html`: extend the existing boot `<script>` to read
   `llacer.zoom` and, for an exact level other than 100, set `documentElement.style.zoom` and
   `--zoom`. Put keep-in-step comments here and in `zoom.ts`. `web/src/main.tsx`: call
   `applyZoom(readLevel())` next to `applyTheme(readChoice())`.
   Check: set `localStorage["llacer.zoom"] = "125"` in devtools and reload. The page comes up at
   125 % with no jump, also on `/enroll` and on the sign-in page. `"115"` comes up at 110 % after
   `main.tsx` runs.

3. **The Settings popover and the shortcuts.** `web/src/App.tsx`: add `SettingsButton` after
   `<ThemeButton />` (the gear, the popover with the Zoom row and the hint, as in design.md, with
   Escape, outside-click and focus return). In the existing `keydown` effect, add the
   `keyAction` branch. Add an effect that installs the window `wheel` listener
   (`passive: false`) using the gatherer and `!e.defaultPrevented`. `web/src/app.css`: add the
   popover styles, based on `.vault-menu` (including the ≤ 600 px rule).
   Check: the buttons step through 80–150 %, and they're disabled at the limits. Reset is disabled
   at 100 %. Ctrl + wheel over Converse steps once per notch and the browser doesn't zoom as well.
   Ctrl + / − / 0 work, also while typing in the ask box. Ctrl + wheel over Timeline still zooms
   the timeline. A second tab follows.

4. **Viewport units.** At 125 % and 150 %, check whether `.shell` overflows the window (a page
   scrollbar, or the dock or ask box off screen), and do the same for `.side.sheet-full` on a phone
   width. For each rule that overflows, divide its viewport length by `var(--zoom, 1)` in
   `web/src/app.css`.
   Check: no page-level scrollbar at any level. On a phone width, the full sheet fits under the
   masthead.

5. **Pointer positions in drawings.** `web/src/panzoom.ts`: `local` uses `localPoint`.
   `web/src/Places.tsx`: `local` and the wheel's point use it. `web/src/Timeline.tsx`: `localX`
   and the wheel's `clientX - rect.left` use it (x only). `web/src/River.tsx`: the wheel's point
   (~line 349) uses it (x only). River's hover and click ratios stay as they are.
   Check, at 80 %, 100 % and 150 %, in Chrome or Edge, Firefox, the desktop app, and a phone
   (Android Chrome or the TWA, iOS Safari if available): in Graph, Family, Places, Timeline and
   River, the wheel zooms about the point under the pointer, a drag keeps the drawing under the
   pointer, and a two-finger pinch (on a touch screen) stays centred. River's hover and click
   still pick the year under the pointer. A tap in Graph and Family opens the node under it. If one view is right without the division (its rect is
   already in layout pixels), adjust `localPoint` and recheck all of them.

6. **The desktop app.** `desktop/src/main.ts`: call `win.webContents.setZoomFactor(1)` in the
   existing `did-finish-load` handler. Run `npm --prefix desktop start`. At 80 % and at 150 %: the
   window drags from the masthead, and the masthead's controls don't sit under the window buttons
   (below 100 % the padding shrinks with the zoom, so check there first). If they do, divide the
   `.desktop .masthead` `padding-right` expression by `var(--zoom, 1)` (or whatever step 4
   showed). At 80 % the 52 px buttons overhang the masthead: check they don't cover anything
   clickable. Press Ctrl + = once and check that the page goes up exactly one level. If it zooms
   twice (Electron's default View menu), add an application menu without the zoom roles in
   `desktop/src/main.ts`.
   Check: as above, plus Ctrl + wheel in the desktop window steps the app zoom only. Zoom the
   window natively before the change (View menu, Alt to show it), then start the new build: it
   opens at 100 % native.

7. **Layout pass at 150 %.** At 1100, 1280 and 1440 px wide (just above the breakpoints, where
   the wide layouts are tightest) and at 380 px wide, go through the masthead (all its
   buttons, with one and with several vaults), Converse with the rail, Today, Projects, Explore
   (each lens), Health, the search palette, a sheet and a dialog. Fix clipping or overlap in
   `web/src/app.css` only (`min-width: 0`, wrapping, overflow). Crowding alone is accepted.
   Check: no clipped text or overlapping controls, and no horizontal page scroll.

8. **Docs and the final checks.** `docs/ui-build-plan.md`: after the theme button's line, add one
   line: "The masthead's Settings (gear) sets the zoom (80–150 %; Ctrl + scroll, Ctrl + / − / 0),
   remembered per device (`llacer.zoom`); over a drawing, Ctrl + scroll zooms the drawing."
   Check: `npm test`, `npm run typecheck` and the web build (`npm --prefix web run build`) pass.
   Repeat step 2's reload check.
