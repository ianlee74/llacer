# Plan: #24 Add a theme toggle (system / dark / light)

1. **Theme module.** Create `web/src/theme.ts` as `spec.md` describes. It needs `KEY`,
   `readChoice`, `writeChoice`, `nextChoice`, `resolve`, `applyTheme`, `setChoice`, `subscribe`,
   `useThemeChoice` and `useResolvedTheme`, plus the lazily installed `matchMedia` and `storage`
   listeners.
   - Nothing at import time may touch `window`, so #32 can import it in tests.
   - Check: `npm run typecheck --prefix web`.

2. **Boot apply.** Add the inline `<head>` script to `web/index.html`, before
   `<script type="module">`. It reads `llacer.theme` in try/catch, and for `dark` or `light` it sets
   `data-theme` and both metas' `content`. Add "keep in step with theme.ts" comments in both files.
   In `web/src/main.tsx`, call `applyTheme(readChoice())` once before `createRoot`. This syncs the
   module with the DOM and covers the dev server.
   - Check: set `llacer.theme` to `light` in DevTools on a dark OS. A hard reload shows light from
     the first paint, on `/` and `/enroll`.

3. **Masthead control.** In `web/src/App.tsx`, add the `iconbtn` to `.top-right` after `{lockUi}`.
   It uses `useThemeChoice()`, three inline SVG icons, and the `title` and `aria-label` strings from
   `design.md`. Add `app.css` rules only if the icons need them, for example `.theme-btn svg`
   alignment.
   - Check: the button cycles system → dark → light → system. `<html>` gains and loses
     `data-theme`. `llacer.theme` is set and removed. The layout holds at desktop and phone widths.

4. **Mermaid redraw.** In `web/src/Mermaid.tsx`:
   - Replace `dark()` with `useResolvedTheme()`.
   - Add `resolved` to the effect's dependencies.
   - Keep the previous SVG on screen during a redraw.
   - Keep the module-level `theme` initialize cache.
   - Check: a note with a diagram redraws on each switch. System → dark on a dark OS doesn't redraw
     it. An OS switch in system mode redraws it.

5. **Graph and river check (no code).**
   - Check: Explore graph and the timeline river recolour on each switch. If either one doesn't,
     stop and report it, because the assessment says no change is needed.

6. **Desktop window buttons.** In `desktop/src/main.ts`:
   - Add `pageBg` and the `did-change-theme-color` listener in `show()`.
   - Make `theme()` prefer `pageBg` and fall back to `nativeTheme`.
   - Re-apply the overlay and background when the event fires.
   - First confirm the event fires after `applyTheme` changes a meta's `content`. If it doesn't
     while the metas have `media` attributes, change `applyTheme` (in `theme.ts`) and the boot
     script to drop `media` when a theme is forced and restore it for system.
   - Check: `npm run typecheck --prefix desktop` passes. On Windows with the OS dark, force light: the
     window symbols are dark. Back to system: they follow the OS.

7. **Docs.** In `docs/ui-build-plan.md` Phase 0, add one line after the theme-tokens bullet. It
   says the masthead theme button (system → dark → light) sets `data-theme`, is remembered per
   device in `llacer.theme`, and that the desktop window buttons follow it.
   - Check: the line reads correctly next to its neighbours.

8. **Full check.** Run `npm run build --prefix web` and `npm run typecheck --prefix desktop`. Work through
   the manual checklist in `spec.md` and record the results in the pull request description.
