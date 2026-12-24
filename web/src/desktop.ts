// What passes between the page and the desktop app. The app's menu asks the page for something with
// an event (desktop/src/main.ts sends it, so a menu item doesn't reload the page and lose what's
// being typed); keep the names in step with PageCommand in desktop/src/menus.ts. The other way there
// is only an address: opening one under /settings brings up the app's Settings window.
import { useEffect, useRef } from "react";

export type PageCommand = "new-chat" | "zoom-in" | "zoom-out" | "zoom-reset" | `settings:${string}`;

export const inDesktopApp = () => /\bElectron\//.test(navigator.userAgent);
export const openSettingsWindow = (category?: string): void => { window.open(`/settings${category ? `/${category}` : ""}`); };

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
