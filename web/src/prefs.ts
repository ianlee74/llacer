// Two choices kept on this device, set in Settings: the view the app opens on (General) and whether
// the time strip always shows (Appearance). Like theme.ts, another window hears of a change through
// the `storage` event; the default stores nothing.
import { useSyncExternalStore } from "react";

function devicePref<T extends string>(key: string, values: readonly T[]) {
  const watchers = new Set<() => void>();
  const read = (): T => {
    let v: string | null = null;
    try { v = localStorage.getItem(key); } catch { /* blocked storage: the default */ }
    return values.find((x) => x === v) ?? values[0];
  };
  const subscribe = (fn: () => void) => {
    watchers.add(fn);
    window.addEventListener("storage", fn);
    return () => { watchers.delete(fn); window.removeEventListener("storage", fn); };
  };
  return {
    key,
    read,
    set(v: T): void {
      try {
        if (v === values[0]) localStorage.removeItem(key);
        else localStorage.setItem(key, v);
      } catch { /* blocked storage: not kept */ }
      for (const fn of watchers) fn();
    },
    use: (): T => useSyncExternalStore(subscribe, read, () => values[0]),
  };
}

/** The view the app opens on, when its address names none. The first of each is the default. */
export const startView = devicePref("llacer.start", ["today", "explore", "projects", "health"] as const);
/** The time strip along the foot: always there, or when the pointer (or the keyboard) goes to it. */
export const timeStrip = devicePref("llacer.strip", ["always", "hover"] as const);
