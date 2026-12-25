# Plan: #154

Build from the current `origin/main` (d2cfebd or later). Run a single web test file with
`npm --prefix web test -- test/<file>`. Steps 5 and 6 belong together: between them the desktop app's Settings doesn't
work, so don't release one without the other.

## 1. Make the gear a button

Files: `web/src/TopBar.tsx`, `web/src/App.tsx`, `web/src/app.css`, `web/src/shell.css`, `web/test/shell.test.tsx`

- Replace `SettingsMenu` with `SettingsButton({ update, onOpen }: { update?: string; onOpen(): void })`. Call it with
  `onClick={() => onOpen()}`. Keep the `.settings` wrapper, the dot, the name and the title.
- Remove `THEMES` and the imports of theme and React state that nothing else in `TopBar.tsx` uses. Update the comments
  at the top of the file.
- In `App.tsx`, render `<SettingsButton update={ctx?.update} onOpen={() => openSettings()} />`. `signOut` and
  `toggleLock` are still used elsewhere.
- In `app.css`, remove `.settings-menu` (with its media query), `.settings-row`, `.settings-name` and
  `.settings-links`. Keep `.settings`, `.settings-dot` and `.settings-pane`. In `shell.css`, take `.settings-menu` out of
  the no-drag rule.
- Replace the `SettingsMenu` tests with the gear's, and remove the `setChoice` and `KEY` imports if they're unused.

Check: `npm --prefix web test -- test/shell.test.tsx`, `npm run web:typecheck`, and no match for
`settings-menu|SettingsMenu|settings-links|settings-row|settings-name` in `web/src` or `web/test`.

## 2. Rename the category

Files: `web/src/Settings.tsx`, `web/src/SettingsPages.tsx`, `web/test/settings.test.tsx`

- Rename the entry to `id: "ai"`, `label: "AI"`, and `AssistantPage` to `AiPage`. Use the lead in
  [design.md](design.md#settings--ai).
- Add `const RENAMED: Record<string, string> = { assistant: "ai" }`. In `Settings`, work out the wanted id once and use
  it for both `current` and `elsewhere`. Use an own-property check, since the id comes from the address.
- Update the names and summary in the tests. Open `ai` in the page tests, and add the old link's tests.

Check: `npm --prefix web test -- test/settings.test.tsx`.

## 3. Move research's choices

Files: `web/src/SettingsPages.tsx`, `web/src/Settings.tsx`, `web/test/settings.test.tsx`, `web/test/research.test.tsx`

- Take `save`, `busy` and `error` out of `ResearchPage` into a hook, `useResearchSave(host)`. The Research page and the
  new section each call it.
- In `useData`, keep the read errors of `api.ai.get` and `api.research.get` apart from the shared `error`. Show each
  only where its own data is missing: the AI one in the chat's part, the research one in the Research section and on
  the Research page.
- Make `AiPage` render the chat's settings (today's `AssistantPage` body, with its own waiting state) and then
  `ResearchAi`, so neither waits for the other.
- `ResearchAi` returns nothing unless `host.local`, or when `r.unavailable` is set. While `r` is missing it shows its
  heading and the loading text or its error. Otherwise it shows the three rows, moved as they are apart from their
  labels, and the extra option for a saved model that isn't in `MODELS`.
- Remove the *Claude* section from `ResearchPage`, and add the line with the link.
- Add `openCategory` to `Host`, set to `pick` in `Settings`. `host` is built before `pick`, so pass a function that calls
  it, or move `host` down.
- Add the tests listed in the spec. The settings tests need a full research view (the one in `research.test.tsx` shows
  the shape), and the host built by hand in `research.test.tsx` needs `openCategory`.

Check: `npm --prefix web test -- test/settings.test.tsx test/research.test.tsx`, and `npm run web:typecheck`.

## 4. Update the texts

Files: `src/shared/api.ts`, `src/agent/api.ts`, `src/agent/claude-code.ts`, `src/agent/engine.ts`,
`src/agent/prompts.ts`, `src/agent/worker.ts`, `src/core/api-key.ts`, `src/core/app-config.ts`,
`src/server/ai-settings.ts`, `src/server/research.ts`, `src/server/run.ts`, `src/server/server.ts`,
`test/ai-settings.test.ts`, `SECURITY.md`

- *Settings → Assistant* becomes *Settings → AI*. Only strings, comments and test names change.
- In `src/server/research.ts`, name the page in the reason for not running.

Check: `npm test` passes, and the only matches left for `Settings → Assistant` are in `docs/` (step 7 does those).

## 5. The page takes the desktop app's commands

Files: `web/src/App.tsx`, `web/src/desktop.ts`, `web/src/leaving.ts` (new), `web/src/Settings.tsx`, `web/src/main.tsx`,
`web/src/router.ts`, `web/src/SettingsParts.tsx`, `web/src/SettingsWindow.tsx` (deleted), `web/src/sync.ts`,
`web/src/hooks.ts`, `web/src/voiceSetup.ts`, `web/test/desktop.test.tsx` (new), `web/test/settings.test.tsx`

- Move `losing` and `mayLeave` out of `Settings.tsx` into `leaving.ts`, so `App` and the router can ask too without
  loading Settings, which a phone loads only when it's opened. `beforeunload` stays in `Settings.tsx`.
- `openSettings` no longer checks `inDesktopApp()`. Remove `openSettingsWindow`.
- Put what a command does in a function in `desktop.ts` that takes the route and callbacks, so it can be tested without
  mounting `App`:
  - With an `aria-modal` dialog open, a `settings:` command does nothing. Nor does `new-chat` while on Settings.
  - `settings:` with no category does nothing on Settings, and opens Settings elsewhere.
  - `settings:<category>` opens it there from another view. On Settings it goes to it after `mayLeave()`, replacing the
    step in history except in a narrow window, as `pick` does. The category already showing isn't asked about.
  - `new-chat` on Settings asks `mayLeave()`, goes back to the view before, then starts the chat. Elsewhere it's as now.
  - The zoom commands stay as they are.
- In `useRoute`, when `popstate` would leave the address showing for another one and `mayLeave()` says no, push the
  address that was showing again and keep the route. Don't ask when the address is the same: closing something over the
  view (`phone/back.ts`) does that.
- In `main.tsx`, mount `App` (or `Enroll`) at every address, and remove `SettingsAlone` and `settingsWindow`.
- Remove `inWindow`, `SettingsWindow.tsx` and its export. Update the comments that mention the window, in the files
  above. Keep `sync.ts` itself: other browser tabs still use it.
- Leave `App`'s own Ctrl + , skipped in the desktop app: the menu has that key.

Check: `npm --prefix web test`, `npm run web:typecheck`, `npm run web:build`, and no match for
`SettingsWindow|SettingsAlone|openSettingsWindow|inWindow` in `web/` outside `People.tsx`, whose `inWindow` is unrelated.

## 6. One window in the desktop app

Files: `desktop/src/main.ts`, `desktop/src/menus.ts`, `desktop/src/window-state.ts`, `test/desktop.test.ts`,
`desktop/README.md`

- `openSettings(category)` goes through `page()`: it shows a loaded main window and sends `settings:<category>`. With no
  loaded page, `page()` calls `show()` with the `/settings` address, as it does with `/?new` for a new chat.
- In `show(url)`, bring the window up before loading `url`, and catch the rejection when the load is cancelled.
- While the launch link is still signing the first window in, remember the last `url` asked for and open it afterwards,
  instead of loading over the link.
- Attach `will-prevent-unload` to the main window, with the same question. The second button reads *Leave*, since the
  window doesn't close.
- Remove `settingsWin`, `SETTINGS_FILE`, `SETTINGS_SIZE`, `settingsCategory`, and their uses in `page`, `followTheme` and
  `setWindowOpenHandler`. An address of llacer's own opened as a new window is just denied, as now.
- Don't ask while quitting: `quit()` ends the app without closing its windows, as now.
- Update `test/desktop.test.ts`, and the README's paragraphs on the window and the app's own files.

Check: `node --test test/desktop.test.ts`, `npm --prefix desktop run typecheck`. Then start the app from the checkout
with `LLACER_DATA` and `PORT` set to a scratch folder and a free port, on a demo vault, and go through this list:

1. The gear, Ctrl + , and each tray and menu item open the right category. Try them with the window showing, hidden,
   minimized, and never opened (`--hidden`). Pick two tray items quickly on a first start: the second one opens, signed in.
2. Start typing in a chat, open Settings and go back: the text is still there. The same with a call in progress.
3. Reload on Settings (View → Reload): *‹ Back to llacer* still works.
4. Make a vault. With its recovery passphrase showing, try *New chat*, *About and updates…*, *Journal now*, a reload and
   a mouse's Back button. Each asks, and staying keeps the passphrase.
5. The same passphrase, with the window closed to the tray: opening it again still shows it. Closed again, *Journal now*
   brings the window up and then asks.
6. The window can be dragged by the top of Settings, and its buttons don't cover anything.

## 7. Docs and the full check

Files: `docs/configuration.md`, `docs/remote-access.md`, `docs/ui-build-plan.md`,
`docs/decisions/0154-settings-from-the-gear.md` (new)

- Make the changes listed in [design.md](design.md#user-docs).
- The decision record says that the owner chose Settings inside the main window, and what that overrides in
  `design-d4-settings.md`: the gear's menu, and the separate desktop window with its reasons (no second app, its own
  close button). It also says that Back now asks about the passphrase. Leave the old records as they are.

Check: `npm run check`, `npm run web:build` and `npm run check:private` pass, and `Settings → Assistant` has no match
outside `docs/specs/` and `docs/decisions/`. Look at the AI page and the gear in dark and light, in a wide and a narrow
window, and once from another device.
