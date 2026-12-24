// What the desktop app's menu asks of the page (desktop/src/main.ts sends it as an event, so a menu
// item doesn't reload the page and lose what's being typed). Keep the names in step with
// PageCommand in desktop/src/menus.ts.
import { useEffect, useRef } from "react";

export type PageCommand = "new-chat" | "settings" | "about" | "zoom-in" | "zoom-out" | "zoom-reset";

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
