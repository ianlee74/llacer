// The Assistant pane's place on this device: whether it's open, how wide, and whether it fills the
// window. Shell.tsx lays it out and has the edge to drag.
import { useCallback, useEffect, useState } from "react";

export const KEY = "llacer.pane";
/** px. The most is half the window (shell.css). */
export const MIN_WIDTH = 320, DEFAULT_WIDTH = 440;
/** Under this there's little room for a view and the pane, so it starts out hidden. */
const ROOMY = 1100;

export interface PaneState { open: boolean; width: number; maximized: boolean }

export function readPane(windowWidth = window.innerWidth): PaneState {
  let s: Partial<PaneState> | null = null;
  try { s = JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { /* blocked, or not ours */ }
  return {
    open: typeof s?.open === "boolean" ? s.open : windowWidth >= ROOMY,
    width: Number.isFinite(s?.width) ? Math.max(MIN_WIDTH, Math.round(s!.width!)) : DEFAULT_WIDTH,
    maximized: s?.maximized === true,
  };
}

/** The pane's state, and a way to change part of it (kept on this device from the first change). */
export function usePane(): [PaneState, (patch: Partial<PaneState>) => void] {
  const [state, setState] = useState(() => readPane());
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!touched) return;
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* private window: until the page reloads */ }
  }, [state, touched]);
  const set = useCallback((patch: Partial<PaneState>) => {
    setTouched(true);
    setState((s) => ({ ...s, ...patch }));
  }, []);
  return [state, set];
}
