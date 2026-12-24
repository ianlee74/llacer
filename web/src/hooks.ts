// Small hooks the app and the Settings window share.
import { useEffect, useState } from "react";
import { noteActivity } from "./api.ts";

/** Whether a media query matches, following changes. */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const change = () => setOn(m.matches);
    change();
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, [query]);
  return on;
}
/** A phone, or a window as narrow as one (keep in step with shell.css and settings.css). */
export const PHONE = "(max-width: 767px)";

/** While unlocked, using the app keeps the unlock from running out (the server extends it a few minutes at a time). */
export function useKeepUnlocked(unlocked: boolean): void {
  useEffect(() => {
    if (!unlocked) return;
    const events = ["keydown", "pointerdown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, noteActivity, { passive: true, capture: true });
    return () => { for (const e of events) window.removeEventListener(e, noteActivity, { capture: true }); };
  }, [unlocked]);
}
