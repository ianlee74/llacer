// Which conversation on screen is waiting for the user's answer (a check-in, a ⚑ talk or a draft
// review on Today). The ask box steps back while one is (it shrinks to a pill), and an answer typed
// into the ask box by mistake can still go where it belongs.
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Reply } from "../chat.ts";

export interface Waiting {
  /** What llacer is waiting on, for "Reply to …". */
  title: string;
  /** Sends `text` as the answer. */
  send(text: string): void;
  /** Brings the reply box into view and puts the caret in it. */
  focus(): void;
}

let current: Waiting | null = null;
const listeners = new Set<() => void>();
const set = (w: Waiting | null) => { current = w; for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };

/** The conversation waiting for an answer, if any. */
export function useWaiting(): Waiting | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** Says this conversation is waiting for an answer while `waiting` (the latest to start waiting wins). */
export function useWaitingFor(waiting: boolean, w: Waiting) {
  const latest = useRef(w);
  latest.current = w;
  const title = w.title;
  useEffect(() => {
    if (!waiting) return;
    const mine: Waiting = { title, send: (t) => latest.current.send(t), focus: () => latest.current.focus() };
    set(mine);
    return () => { if (current === mine) set(null); };
  }, [waiting, title]);
}

/** llacer finished its turn cleanly (or asked first) and the conversation is the user's to carry on. */
export const waitsForAnswer = (busy: boolean, state: string, last: Reply | undefined) =>
  !busy && (state === "ready" || (state === "new" && !!last?.opening)) && !!last?.done && !last.error && !last.approval && !last.waiting;
