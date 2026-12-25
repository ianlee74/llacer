// What the desktop app asks of the page. Its menu and tray do it with an event (desktop/src/main.ts
// sends it, so a menu item doesn't reload the page and lose what's being typed); keep the names in step
// with PageCommand in desktop/src/menus.ts.
import { useEffect, useRef } from "react";
import { mayLeave } from "./leaving.ts";
import type { Route } from "./router.ts";

export type PageCommand = "new-chat" | "zoom-in" | "zoom-out" | "zoom-reset" | `settings:${string}`;

export const inDesktopApp = () => /\bElectron\//.test(navigator.userAgent);

/** Runs `on` for each command the desktop app's menu sends. */
export function usePageCommands(on: (c: PageCommand) => void): void {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    const hear = (e: Event) => latest.current((e as CustomEvent<PageCommand>).detail);
    window.addEventListener("llacer:command", hear);
    return () => window.removeEventListener("llacer:command", hear);
  }, []);
}

/** What a command can do in the app (App.tsx). */
export interface CommandActions {
  /** Opens Settings from another view. */
  openSettings(category?: string): void;
  /** Goes to a category with Settings showing. `replace`: not a step to go back through. */
  toCategory(category: string, replace: boolean): void;
  /** Goes back to the view Settings was opened from. */
  closeSettings(): void;
  newChat(): void;
  zoom(by: 1 | -1 | 0): void;
}

/** Does what a command asks, from the view showing. `narrow`: Settings shows its list or a page, not both. */
export function runCommand(c: PageCommand, route: Route, narrow: boolean, to: CommandActions): void {
  if (c === "zoom-in" || c === "zoom-out" || c === "zoom-reset") { to.zoom(c === "zoom-in" ? 1 : c === "zoom-out" ? -1 : 0); return; }
  const inSettings = route.view === "settings";
  // Under a dialog the view stays, and with it what's typed in the dialog.
  const dialog = !!document.querySelector('[aria-modal="true"]');
  if (c === "new-chat") {
    if (inSettings) {
      if (dialog || !mayLeave()) return;
      to.closeSettings();
    }
    to.newChat();
    return;
  }
  if (dialog) return;
  const category = c.slice("settings:".length) || undefined;
  if (!inSettings) to.openSettings(category);
  else if (category && category !== route.category && mayLeave()) to.toCategory(category, !narrow);
}
