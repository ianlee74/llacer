// The theme choice (system, dark or light), remembered per device. theme.css does the colours:
// `data-theme` on <html> forces dark or light, and without it the page follows the system.
// Nothing here touches `window` at import time, so tests can import it (#32).
//
// Keep in step with the boot script in web/index.html: the key, the values and the colours.
import { useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "dark" | "light";
export type Resolved = "dark" | "light";

export const KEY = "llacer.theme";
/** --bg in theme.css, for the theme-color metas (browser, PWA and TWA chrome, desktop window buttons). */
const BG: Record<Resolved, string> = { dark: "#0D0F22", light: "#F4F1EC" };

const parse = (v: string | null | undefined): ThemeChoice => (v === "dark" || v === "light" ? v : "system");

export function readChoice(): ThemeChoice {
  try { return parse(localStorage.getItem(KEY)); } catch { return "system"; } /* private window */
}

export function writeChoice(c: ThemeChoice): void {
  try {
    if (c === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, c);
  } catch { /* private window: the choice applies for this session */ }
}

const ORDER: ThemeChoice[] = ["system", "dark", "light"];
export const nextChoice = (c: ThemeChoice): ThemeChoice => ORDER[(ORDER.indexOf(c) + 1) % ORDER.length];

export const resolve = (c: ThemeChoice, systemDark: boolean): Resolved => (c === "system" ? (systemDark ? "dark" : "light") : c);

const SYSTEM_DARK = "(prefers-color-scheme: dark)";
const systemDark = () => typeof matchMedia === "function" && matchMedia(SYSTEM_DARK).matches;

let current: ThemeChoice | null = null;
const choice = (): ThemeChoice => (current ??= readChoice());

export function applyTheme(c: ThemeChoice): void {
  current = c;
  watch(); // also on SignIn/Enroll, which have no subscribers
  const root = document.documentElement;
  // Never "system": Mermaid and theme.css treat a missing attribute as "follow the system".
  if (c === "system") delete root.dataset.theme;
  else root.dataset.theme = c;
  // Both metas get the resolved colour, so whichever one's `media` matches says the right thing.
  // In system mode each gets its own scheme's colour back, as index.html has them.
  const bg = BG[resolve(c, systemDark())];
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const own = /light/.test(meta.media) ? BG.light : /dark/.test(meta.media) ? BG.dark : bg;
    meta.content = c === "system" ? own : bg;
  }
}

const listeners = new Set<() => void>();
const notify = () => { for (const fn of listeners) fn(); };

export function setChoice(c: ThemeChoice): void {
  writeChoice(c);
  applyTheme(c);
  notify();
}

let watching = false;
/** The system switching light/dark (matters in system mode) and other tabs' choices. Installed once, on first use. */
function watch(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  matchMedia(SYSTEM_DARK).addEventListener("change", () => {
    if (choice() !== "system") return;
    applyTheme("system");
    notify();
  });
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return; // null: storage cleared
    applyTheme(parse(e.newValue));
    notify();
  });
}

export function subscribe(fn: () => void): () => void {
  watch();
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, choice, () => "system");
}

export function useResolvedTheme(): Resolved {
  return useSyncExternalStore(subscribe, () => resolve(choice(), systemDark()), () => "dark");
}
