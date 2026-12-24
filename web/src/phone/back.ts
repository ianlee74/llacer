// The phone's Back closes what's open over a view (a sheet, search, voice mode, the history list) before
// it leaves the view. While anything is open the browser's history has one more step, marked `over`
// (router.ts); going back from it closes the topmost, and closing it any other way takes the step off.
import { useEffect, useRef } from "react";
import { step } from "../router.ts";

const layers: { close(): void }[] = [];
/** Taking our own step off: the `popstate` that follows closes nothing. */
let leaving = false;

function settle() {
  if (leaving) return;
  if (layers.length && !step().over) history.pushState({ depth: (step().depth ?? 0) + 1, over: true }, "");
  else if (!layers.length && step().over) { leaving = true; history.back(); }
}
/** After React is done: opening one thing from another (or going somewhere) is one change, not two. */
const settleSoon = () => setTimeout(settle, 0);

if (typeof window !== "undefined") {
  // A reload closed whatever was open, so its step is an ordinary one now.
  if (step().over) history.replaceState({ depth: step().depth }, "");
  window.addEventListener("popstate", () => {
    if (leaving) { leaving = false; settleSoon(); return; }
    layers.at(-1)?.close();
    settleSoon();
  });
}

/** While `open`, Back calls `close` instead of leaving the view. */
export function useBackCloses(open: boolean, close: () => void): void {
  const now = useRef(close);
  now.current = close;
  useEffect(() => {
    if (!open) return;
    const layer = { close: () => now.current() };
    layers.push(layer);
    settleSoon();
    return () => { layers.splice(layers.indexOf(layer), 1); settleSoon(); };
  }, [open]);
}
