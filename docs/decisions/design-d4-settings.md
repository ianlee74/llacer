# Design D4, phase 5: Settings

From the approved desktop redesign, like [phase 1](design-d4-shell.md). **Built:** one Settings surface, a list of categories with the picked one's page beside it. `web/src/Settings.tsx` has the frame and the list (`CATEGORIES`), `SettingsPages.tsx` the pages, `settings.css` the styles. In a browser it's a route, `/settings/<category>`; in the desktop app it's a window of its own (`SettingsWindow.tsx`, `openSettings` in `desktop/src/main.ts`). New on the server: `GET`/`PATCH /api/settings/reminders`, `GET`/`PATCH /api/startup` and `GET /api/passkeys`. Tests: `web/test/settings.test.tsx`, `test/settings-api.test.ts`, `test/desktop.test.ts`.

**Overrides**
- **0024 and 0142 turned a settings page down** (the masthead was enough for a theme and a zoom). The owner decided otherwise: there are now nine groups of settings, spread over a menu, two dialogs and the tray, and a menu can't hold them or say what each one does. How theme and zoom are stored and applied is unchanged.
- **The gear's menu** (phase 1) keeps what's worth one click: the theme, the lock, signing out, and an update that's out. The rest is behind "Settings…".

**Decisions and why**
- **"This device" and "This PC" are real.** The first is kept by the browser, the second by the server; from another device the second group is called "The PC llacer runs on", and what can't be changed there is shown but fixed, or left out (Vaults).
- **The desktop window isn't a second app.** It mounts Settings alone, so there's no second set of chats, views or microphone. In a browser it's a view inside the app, so chats and drafts survive the visit, and Back returns to where it was.
- **No preload and no IPC.** The page opens the window by opening a `/settings` address, which the desktop app catches; main sends the page events, as its menu already did. "Start at sign-in" goes through the server, as updates do, on routes only this PC can use.
- **Changes show in the main window at once:** the browser's own by the `storage` event, the PC's by a `BroadcastChannel` (`sync.ts`) that says what to read again, never what changed. The pane's width is written over what's stored, not with a window's whole state, or the main window would undo a reset.
- **Start at sign-in is only offered in the installed app.** From a checkout it would register a bare `electron.exe`, and `startAtSignIn` refuses too.
- **The reminder's hours can be set.** They were only in `config.json`; without them the desktop app's Notifications page would have nothing to change, since it has no push. It applies without a restart.
- **The devices that can sign in are listed, not removed.** Removing one stays with `llacer passkey remove`: this phase adds no security function. Nor does Privacy and lock: it gathers the lock, the passkeys that unlock (the Unlock dialog, opened on them) and how to change the passphrase.
- **A summary in the list is true or absent.** "0.2.0 is out", not "ready": nothing is downloaded until it's asked for.
- **The time strip on hover** takes the gap under the tiles, and comes up over the view for the pointer or for Tab (its years are buttons). Where nothing hovers it always shows and the choice isn't offered.
- **A phone gets a short list:** Appearance, Notifications, Voice, Privacy and lock, Sign out. Voice is there because its choice of who transcribes is that phone's own. "A phone" is a narrow window on another device; a narrow window on the PC has everything.
- **Escape closes it, except** from a field with something typed in it or under a dialog, and leaving asks first while a new vault's recovery passphrase shows. So does the window's own close button: the main window only hides, but this one really closes, and the passphrase would be gone.
- **Arrow keys show each category as they go**, replacing the address, so Back doesn't walk through them.

**Adding a category** (Research, phase 6): an entry in `CATEGORIES` with `group: "pc"` between Assistant and Devices, and its page. What its summary needs goes in `useData`.

**Turned down:** a Research category now (nothing for the web to show yet); showing the lock's length on the PC (`unlock_ttl_minutes` isn't in the API); settings that follow you between devices.
