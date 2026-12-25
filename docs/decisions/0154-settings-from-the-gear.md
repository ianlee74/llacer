# 0154: Settings from the gear, and one AI page

Issue #154. **Built:** the gear (`SettingsButton` in `web/src/TopBar.tsx`) opens Settings in one click. In the desktop app Settings is a view of the main window, as in a browser. The category Assistant is now AI (`/settings/ai`; `/settings/assistant` still opens it), and research's model, effort and use of API credits moved there from the Research page. Tests: `web/test/shell.test.tsx`, `settings.test.tsx`, `research.test.tsx`, `desktop.test.tsx` and `test/desktop.test.ts`.

**Overrides** (in [design D4, phase 5](design-d4-settings.md))
- **The gear's menu is gone.** It repeated the theme (Appearance), the lock (beside the gear), signing out (Devices) and the update (About and updates), and cost a second click. The dot stays on the gear.
- **The desktop app's separate Settings window is gone.** The owner chose Settings inside the main window over keeping it. The window's reasons were that it brought no second app with it, and that it had a close button of its own. Neither is needed now: there's one app, chats and drafts carry on behind Settings, and *‹ Back to llacer* goes back. What's given up is seeing Settings beside a chat.

**Decisions and why**
- **The menu and tray send the page a command** (`runCommand` in `web/src/desktop.ts`) instead of loading an address, so nothing typed is lost. An address is loaded only when no page is open. Under a dialog a settings command only brings the window up.
- **Leaving a recovery passphrase asks first** (`web/src/leaving.ts`). It shows once, and the main window can be left in ways the Settings window couldn't: Back in history, a menu command, a reload, an address opened by the tray, or something opened in Explore from a call. Back now asks in a browser too, and staying puts the address back. For a load, Electron asks (`will-prevent-unload`), with the window brought up first. Closing the window only hides it, so it doesn't ask; nor does quitting, as before.
- **Addresses asked for during the first sign-in wait for it.** Loading over the launch link could leave the window signed out. The last one asked for opens.
- **Research's choices are still research's:** the same route and `research.json`, this PC only, for the default vault, so saved values are kept. The chat's part and research's load, fail and save apart, so one that can't be read doesn't take the other with it. A saved model that isn't in the list shows as itself, not as the default.
- **The chat pane is still called Assistant.** Only the settings category changed.

**Turned down:** keeping the desktop window and only dropping the menu (the owner wanted full-page settings); rewriting an old `/settings/assistant` address on opening it; deleting a leftover `settings-window.json` (it's ignored).

**Not checked when built:** the desktop app wasn't started, and `desktop/src/main.ts` has no unit tests. Before a release, try by hand: the gear, Ctrl + , and the tray and menu items with the window showing, hidden, minimized and never opened; a draft and a call surviving a visit to Settings; a reload on Settings; each way of leaving the passphrase; and dragging the window by the top of Settings. The look in dark and light, wide and narrow, wasn't checked either.
