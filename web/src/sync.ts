// Telling llacer's other windows on this device that something kept on the PC changed, so the main
// window follows the Settings window at once instead of at its next look. What's kept in the browser
// (theme, zoom, the pane…) needs none of this: the `storage` event says it.
import { useEffect, useRef } from "react";

/** "context": the vaults, the lock, the engine. "voice": what's set up for speech. */
export type Changed = "context" | "voice";

const listeners = new Set<(what: Changed) => void>();
let channel: BroadcastChannel | null = null;
function open(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel === "undefined") return channel;
  channel = new BroadcastChannel("llacer");
  channel.onmessage = (e: MessageEvent<Changed>) => { for (const fn of listeners) fn(e.data); };
  return channel;
}

export const tellOthers = (what: Changed): void => open()?.postMessage(what);

/** Runs `on` when another window says something changed (never for this window's own changes). */
export function useOthers(on: (what: Changed) => void): void {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    open();
    const hear = (what: Changed) => latest.current(what);
    listeners.add(hear);
    return () => { listeners.delete(hear); };
  }, []);
}
