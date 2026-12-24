// The app-wide zoom level (#142), remembered per device. CSS `zoom` on <html> scales text,
// controls and layout together; `--zoom` holds the same number for the few CSS rules that use
// viewport units (they'd be zoomed too, see .shell in app.css).
// Nothing here touches `window` at import time, so tests can import it (#32).
//
// Keep in step with the boot script in web/index.html: the key and the levels.
//
// Ctrl + wheel: useZoomInput installs `onZoomWheel` on window. A view with its own wheel zoom (Timeline,
// River, Places, and Graph and Family through panzoom.ts) must call preventDefault() in a wheel
// listener on its own element: that runs first, so over a drawing the drawing zooms and the app
// zoom is left alone.
import { useEffect, useSyncExternalStore } from "react";

export const KEY = "llacer.zoom";
/** Per cent. */
export const LEVELS = [80, 90, 100, 110, 125, 150] as const;
export const DEFAULT = 100;
const MIN = LEVELS[0];
const MAX = LEVELS[LEVELS.length - 1];

/** A stored value as a level: an exact level as is, other sensible numbers snapped to the nearest (a tie goes lower), anything else 100. */
export function parse(v: string | null | undefined): number {
  if (v == null || v.trim() === "") return DEFAULT;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 50 || n > 300) return DEFAULT;
  let best: number = LEVELS[0];
  for (const l of LEVELS) if (Math.abs(l - n) < Math.abs(best - n)) best = l;
  return best;
}

/** The next level up (+1) or down (-1), stopping at the ends; 0 is back to 100. */
export function step(level: number, dir: -1 | 0 | 1): number {
  if (dir === 0) return DEFAULT;
  const i = LEVELS.indexOf(parse(String(level)) as (typeof LEVELS)[number]);
  return LEVELS[Math.max(0, Math.min(LEVELS.length - 1, i + dir))];
}

export const canStep = (level: number, dir: -1 | 1): boolean => (dir < 0 ? level > MIN : level < MAX);

export function readLevel(): number {
  try { return parse(localStorage.getItem(KEY)); } catch { return DEFAULT; } /* private window */
}

export function writeLevel(level: number): void {
  try {
    if (level === DEFAULT) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(level));
  } catch { /* private window: the level applies for this session */ }
}

let current: number | null = null;
const level = (): number => (current ??= readLevel());

export function applyZoom(l: number): void {
  current = l;
  watch(); // also on SignIn/Enroll, which have no subscribers
  const root = document.documentElement;
  if (l === DEFAULT) {
    root.style.removeProperty("zoom");
    root.style.removeProperty("--zoom");
  } else {
    root.style.setProperty("zoom", String(l / 100));
    root.style.setProperty("--zoom", String(l / 100));
  }
}

const listeners = new Set<() => void>();
const notify = () => { for (const fn of listeners) fn(); };

export function setZoom(l: number): void {
  writeLevel(l);
  applyZoom(l);
  notify();
}

/** Steps the current level; does nothing at a limit. */
export function zoomBy(dir: -1 | 0 | 1): void {
  const next = step(level(), dir);
  if (next !== level()) setZoom(next);
}

let watching = false;
/** Other tabs' levels. Installed once, on first use. */
function watch(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return; // null: storage cleared
    applyZoom(parse(e.newValue));
    notify();
  });
}

export function subscribe(fn: () => void): () => void {
  watch();
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useZoom(): number {
  return useSyncExternalStore(subscribe, level, () => DEFAULT);
}

/** Wheel distance (px) for one zoom step: about one mouse notch. */
export const WHEEL_STEP = 60;
/** A pause that starts a new gesture. */
export const WHEEL_IDLE_MS = 250;

export interface WheelSample { deltaY: number; deltaMode: number; time: number }

/** Gathers Ctrl + wheel deltas into zoom steps: one notch is one step, and a trackpad pinch needs a deliberate movement. */
export class WheelGatherer {
  private total = 0;
  private last = -Infinity;
  /** The step this event makes: +1 in (scrolling up), -1 out, or 0. */
  push(s: WheelSample): -1 | 0 | 1 {
    const px = s.deltaY * (s.deltaMode === 1 ? 33 : s.deltaMode === 2 ? 800 : 1); // as Timeline does
    if (s.time - this.last > WHEEL_IDLE_MS || Math.sign(px) !== Math.sign(this.total)) this.total = 0;
    this.last = s.time;
    this.total += px;
    if (Math.abs(this.total) < WHEEL_STEP) return 0;
    const dir = this.total < 0 ? 1 : -1;
    this.total = 0;
    return dir;
  }
}

export type KeyAction = "in" | "out" | "reset";

/** Ctrl (⌘) + = / + / - / 0, without Alt. The numpad gives the same keys. */
export function keyAction(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): KeyAction | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.key === "=" || e.key === "+") return "in";
  if (e.key === "-") return "out";
  if (e.key === "0") return "reset";
  return null;
}

const gatherer = new WheelGatherer();
/** The window's Ctrl + wheel listener (install with { passive: false }). Over a drawing the drawing has already taken it. */
export function onZoomWheel(e: WheelEvent): void {
  if (!e.ctrlKey || e.defaultPrevented) return;
  e.preventDefault(); // neither the browser nor Electron zooms as well
  const dir = gatherer.push({ deltaY: e.deltaY, deltaMode: e.deltaMode, time: e.timeStamp });
  if (dir) zoomBy(dir);
}

/** Ctrl (⌘) + = / + / − / 0 and Ctrl + wheel zoom the page, also while typing, as browser zoom does (#142). */
export function useZoomInput(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const zoom = keyAction(e);
      if (!zoom) return;
      e.preventDefault(); // also at a limit, so the browser doesn't take over
      zoomBy(zoom === "in" ? 1 : zoom === "out" ? -1 : 0);
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onZoomWheel, { passive: false });
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onZoomWheel);
    };
  }, []);
}

/**
 * A pointer position in the element's own layout pixels. With CSS zoom on <html>, clientX and
 * getBoundingClientRect() are in screen-sized CSS pixels, while a drawing's layout (clientWidth,
 * SVG user units) is in zoomed pixels.
 */
export function localPoint(e: { clientX: number; clientY: number }, el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  // Only <html> is zoomed, so the level is the fallback where currentCSSZoom is missing; a browser
  // without CSS zoom (Firefox before 126) ignores the level, so there it's 1.
  const supported = typeof CSS !== "undefined" && CSS.supports("zoom", "1");
  const z = (el as Element & { currentCSSZoom?: number }).currentCSSZoom ?? (supported ? level() / 100 : 1);
  return { x: (e.clientX - r.left) / z, y: (e.clientY - r.top) / z };
}

export const IS_MAC = typeof navigator !== "undefined" && /mac/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "");
