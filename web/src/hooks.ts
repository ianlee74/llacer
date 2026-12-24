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
/**
 * What gets the phone app (docs/decisions/design-d4-phone.md): a window as narrow as a phone's, or a
 * phone held sideways, which is wider than that but has no room for the desktop layout. The screen's own
 * size tells it from a tablet, whose window gets low too when its keyboard opens (Android turns the
 * screen's height with the phone, an iPhone doesn't, so either side counts). Keep in step with the
 * media queries in shell.css, journal.css and settings.css.
 */
export const PHONE = "(max-width: 767px), (hover: none) and (pointer: coarse) and (max-device-height: 499px), (hover: none) and (pointer: coarse) and (max-device-width: 499px)";

/** While unlocked, using the app keeps the unlock from running out (the server extends it a few minutes at a time). */
export function useKeepUnlocked(unlocked: boolean): void {
  useEffect(() => {
    if (!unlocked) return;
    const events = ["keydown", "pointerdown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, noteActivity, { passive: true, capture: true });
    return () => { for (const e of events) window.removeEventListener(e, noteActivity, { capture: true }); };
  }, [unlocked]);
}
