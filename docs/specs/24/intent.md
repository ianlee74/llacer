# Intent: #24 Add a theme toggle (system / dark / light)

There's no `<!-- sdlc:intent -->` comment on #24. This intent comes from the issue's Done-when list
and the Intent section of the owner's Triage Report. Nobody has answered the triage report's open
questions, so the spec writer answered them (below). These answers are **spec-writer decisions, not
the owner's**. The owner can overrule any of them on the pull request.

## Intent

Add a three-way theme control to the llacer web app. It cycles **system → dark → light**:

- **dark** and **light** set `data-theme="dark"` or `data-theme="light"` on `<html>`.
- **system** removes the attribute. `web/src/theme.css` then follows `prefers-color-scheme`.

The choice is remembered per device in `localStorage`, and every read and write is wrapped in
try/catch. Everything that depends on the theme picks up the new colors when it changes: Mermaid
diagrams, the Explore graph, and the timeline river. Users who want dark on a light OS, or light on
a dark one, can now have it. The issue is labelled `accessibility` for this reason.

## Done when (from the issue)

- A theme control (system → dark → light) sets `data-theme` on the root element.
- The choice is remembered per device (localStorage, wrapped in try/catch).
- Mermaid diagrams and the graph and river re-render with the new colors.

## Open questions and the answers chosen

1. **Where does the control go?** An `iconbtn` in the masthead's `.top-right` cluster
   (`web/src/App.tsx`). It is not repeated on SignIn/Enroll. Those pages still get the stored theme,
   because it is applied before React mounts.
2. **Should `theme-color` follow the manual choice?** Yes. This is required, not optional, because
   the desktop app reads it to colour the window buttons (see 6).
3. **How does Mermaid re-render?** Through a small shared theme module with a subscribe hook
   (`web/src/theme.ts`). It reacts to the user's choice and to OS changes in system mode. A diagram
   redraws only when the *resolved* theme (dark or light) changes.
4. **Do other canvases need a refresh?** No. The assessment's grep found only intentional
   hard-coded colors: the QR code, the vault identity palette, and the white background for
   transparent photos. The only `getComputedStyle` call reads layout, not colour. Graph and river
   colour through `var(--t-*)`, so they recolour on their own.
5. **localStorage key?** `llacer.theme`, with the value `"dark"` or `"light"`. If the key is absent,
   or holds anything else, the theme follows the system.
6. **Found while writing the spec:** the desktop app (`desktop/src/main.ts`) colours the Windows and
   Linux window-control symbols from the OS theme only. A forced theme that differs from the OS
   would leave those buttons nearly invisible. The desktop app will follow the page's `theme-color`
   instead, using Electron's `did-change-theme-color` event.
7. **Cross-tab sync:** yes. Other tabs on the same device follow a change through the `storage`
   event. It costs a few lines.
