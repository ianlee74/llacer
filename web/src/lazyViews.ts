// The parts of the app a phone doesn't start with: the views only a wide screen has (DesktopViews.tsx),
// and Settings (SettingsParts.tsx). A wide window loads both before it draws anything (main.tsx), so
// nothing there waits or flashes; a phone loads Settings when it's opened, and the other never.
import { useEffect, useSyncExternalStore } from "react";

export interface Part<T> { it?: T; failed?: boolean }

export function part<T>(get: () => Promise<T>) {
  let now: Part<T> = {};
  let going: Promise<void> | undefined;
  const waiting = new Set<() => void>();
  const set = (next: Part<T>) => { now = next; for (const f of waiting) f(); };
  /** Loads it once. It never rejects: `failed` says it couldn't. */
  const load = () => (going ??= get().then((it) => set({ it }), () => { going = undefined; set({ failed: true }); }));
  const subscribe = (f: () => void) => { waiting.add(f); return () => { waiting.delete(f); }; };
  /** What there is of it, loading it if it's wanted. */
  const use = (want: boolean): Part<T> => {
    useEffect(() => { if (want) void load(); }, [want]);
    return useSyncExternalStore(subscribe, () => now);
  };
  return { load, use };
}

const desktop = part(() => import("./DesktopViews.tsx"));
const settings = part(() => import("./SettingsParts.tsx"));
export const loadDesktopViews = desktop.load, useDesktopViews = desktop.use;
export const loadSettings = settings.load, useSettings = settings.use;
