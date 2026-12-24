// The application menu and the right-click menus, as templates for Menu.buildFromTemplate. Nothing
// here uses Electron, not even its types, so tests and the root typecheck can take it without
// desktop/'s packages (test/desktop.test.ts).

type Role = "hide" | "hideOthers" | "unhide" | "close" | "undo" | "redo" | "cut" | "copy" | "paste" | "pasteAndMatchStyle" | "selectAll"
  | "togglefullscreen" | "reload" | "toggleDevTools" | "minimize" | "zoom" | "front" | "help";
/** The part of Electron's MenuItemConstructorOptions used here. */
export interface Item {
  label?: string; role?: Role; type?: "separator"; accelerator?: string; registerAccelerator?: boolean;
  enabled?: boolean; visible?: boolean; submenu?: Item[]; click?: () => void;
}

/** What a menu item asks of the page, sent as an event. Keep in step with web/src/desktop.ts. */
export type PageCommand = "new-chat" | "zoom-in" | "zoom-out" | "zoom-reset" | `settings:${string}`;

export interface AppMenuActions {
  page(command: PageCommand): void;
  /** Opens the Settings window, on a category. */
  settings(category?: string): void;
  journal(): void;
  openInBrowser(): void;
  showLog(): void;
  quit(): void;
}

/**
 * File, Edit, View, Window and Help. The page has its own zoom and takes its keys itself
 * (web/src/zoom.ts), so those items only show the keys: registering them would zoom twice.
 */
export function appMenu(a: AppMenuActions, mac = false): Item[] {
  const shown = (accelerator: string): Item => ({ accelerator, registerAccelerator: false });
  const about: Item = { label: "About llacer", click: () => a.settings("about") };
  const settings: Item = { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => a.settings() };
  const quit: Item = { label: "Quit llacer", accelerator: "CmdOrCtrl+Q", click: () => a.quit() };
  return [
    ...(mac ? [{ label: "llacer", submenu: [about, { type: "separator" }, settings, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, quit] } satisfies Item] : []),
    {
      label: "&File",
      submenu: [
        { label: "New chat", accelerator: "CmdOrCtrl+T", click: () => a.page("new-chat") },
        { label: "Journal now", click: () => a.journal() },
        { type: "separator" },
        ...(mac ? [] : [settings]),
        { label: "Open in browser", click: () => a.openInBrowser() },
        { type: "separator" },
        { role: "close", label: "Close window" },
        ...(mac ? [] : [quit]),
      ],
    },
    {
      label: "&Edit",
      submenu: [
        { role: "undo" }, { role: "redo" }, { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { type: "separator" },
        { role: "selectAll" },
      ],
    },
    {
      label: "&View",
      submenu: [
        { label: "Zoom in", ...shown("CmdOrCtrl+Plus"), click: () => a.page("zoom-in") },
        { label: "Zoom out", ...shown("CmdOrCtrl+-"), click: () => a.page("zoom-out") },
        { label: "Actual size", ...shown("CmdOrCtrl+0"), click: () => a.page("zoom-reset") },
        { type: "separator" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "reload" },
        { role: "toggleDevTools" },
      ],
    },
    { label: "&Window", submenu: [{ role: "minimize" }, { role: "zoom", label: "Maximize", visible: mac }, ...(mac ? [{ role: "front" } satisfies Item] : [])] },
    { label: "&Help", role: "help", submenu: [{ label: "Show log", click: () => a.showLog() }, ...(mac ? [] : [about])] },
  ];
}

/** The category a Settings address names ("" for none), or null when it isn't one of Settings' addresses. */
export function settingsCategory(url: string): string | null {
  try { return /^\/settings(?:\/([a-z-]*))?$/.exec(new URL(url).pathname)?.slice(1).map((c) => c ?? "")[0] ?? null; } catch { return null; }
}

export interface ContextActions {
  replaceMisspelling(word: string): void;
  copyText(text: string): void;
  openExternal(url: string): void;
}

/** What was clicked: the part of Electron's ContextMenuParams used here. */
export interface Clicked {
  isEditable: boolean; selectionText: string; linkURL: string; misspelledWord: string; dictionarySuggestions: string[];
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean };
}

/** Links that open outside llacer. Anything else (its own pages, javascript:, file:) can only be copied, or not at all. */
const OUTSIDE = /^(https?|mailto|tel):/i;

/**
 * The menu for a right-click: spelling, cut, copy, paste and select all in a field, copy on selected
 * text, and a link's own items. Empty where there's nothing to offer. `ours`: whether an address is
 * one of llacer's own pages, which the browser wouldn't be signed in to.
 */
export function contextMenu(p: Clicked, a: ContextActions, ours: (url: string) => boolean): Item[] {
  const groups: Item[][] = [];
  if (p.linkURL && OUTSIDE.test(p.linkURL)) {
    groups.push([
      ...(ours(p.linkURL) ? [] : [{ label: "Open link in browser", click: () => a.openExternal(p.linkURL) }]),
      { label: "Copy link", click: () => a.copyText(p.linkURL.replace(/^mailto:|^tel:/i, "")) },
    ]);
  }
  if (p.isEditable) {
    if (p.misspelledWord && p.dictionarySuggestions.length) groups.push(p.dictionarySuggestions.slice(0, 5).map((w) => ({ label: w, click: () => a.replaceMisspelling(w) })));
    groups.push([
      { role: "cut", enabled: p.editFlags.canCut }, { role: "copy", enabled: p.editFlags.canCopy },
      { role: "paste", enabled: p.editFlags.canPaste }, { role: "selectAll", enabled: p.editFlags.canSelectAll },
    ]);
  } else if (p.selectionText.trim()) {
    groups.push([{ role: "copy" }]);
  }
  return groups.flatMap((g, i) => (i ? [{ type: "separator" } satisfies Item, ...g] : g));
}
