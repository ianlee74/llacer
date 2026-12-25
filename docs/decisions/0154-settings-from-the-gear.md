# 0154: Settings from the gear, and one AI page

Issue #154. **Built:** the gear (`SettingsButton` in `web/src/TopBar.tsx`) opens Settings in one click. In the desktop app Settings is a view of the main window, as in a browser. The category Assistant is now AI (`/settings/ai`; `/settings/assistant` still opens it), and research's model, effort and use of API credits moved there from the Research page. Tests: `web/test/shell.test.tsx`, `settings.test.tsx`, `research.test.tsx`, `desktop.test.tsx` and `test/desktop.test.ts`.

**Overrides** (in [design D4, phase 5](design-d4-settings.md))
- **The gear's menu is gone.** It repeated the theme (Appearance), the lock (beside the gear), signing out (Devices) and the update (About and updates), and cost a second click. The dot stays on the gear.
- **The desktop app's separate Settings window is gone.** The owner chose Settings inside the main window on 2026-12-25, over keeping the window. Its reasons were that it brought no second app with it, and that it had a close button of its own. Neither is needed now: there's one app, chats and drafts carry on behind Settings, and *‹ Back to llacer* goes back. What's given up is seeing Settings beside a chat.

**Decisions and why**
- **The menu and tray send the page a command** (`runCommand` in `web/src/desktop.ts`) instead of loading an address, so nothing typed is lost. An address is loaded only when no page is open. Under a dialog a command only brings the window up.
- **Every way of leaving a recovery passphrase asks** (`web/src/leaving.ts`). The passphrase shows once, and the main window can be left in ways the Settings window couldn't: Back in history, which nothing checked before, a menu command, a reload, or an address opened by the tray. **Back now asks too**, in a browser as well, and staying puts the address back. For a load, Electron asks (`will-prevent-unload`), with the window brought up first. Closing the window doesn't ask: it only hides.
- **Addresses asked for during the first sign-in wait for it.** Loading over the launch link could leave the window signed out; the last one asked for opens.
- **Research's choices are still research's:** the same routes and `research.json`, this PC only, for the default vault. The chat's part and research's load, fail and save apart, so one that can't be read doesn't take the other with it.
- **The chat pane is still called Assistant.** Only the settings category changed.

**Turned down:** keeping the desktop window and only dropping the menu (the owner wanted full-page settings); rewriting an old `/settings/assistant` address on opening it.
