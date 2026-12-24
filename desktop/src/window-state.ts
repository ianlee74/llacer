// Where the windows were, kept between launches in the app folder's desktop/window.json (Settings:
// settings-window.json). Nothing here
// uses Electron, so tests can import it (test/desktop.test.ts).
import { readFileSync, writeFileSync } from "node:fs";

export interface Bounds { x: number; y: number; width: number; height: number }
export interface WindowState { bounds: Bounds; maximized: boolean }

export const DEFAULT_SIZE = { width: 1280, height: 860 };
export const MIN_SIZE = { width: 380, height: 500 };
/** The Settings window's. */
export const SETTINGS_SIZE = { width: 1100, height: 720 };
/** How much of the top bar must be on a screen for the window to be draggable back: its height, and enough width to grab. */
const GRAB = { width: 120, height: 40 };

/** The saved state, or null when there's none or it makes no sense. */
export function readState(file: string): WindowState | null {
  try {
    const { bounds, maximized } = JSON.parse(readFileSync(file, "utf8"));
    const { x, y, width, height } = bounds;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
    return { bounds: { x, y, width, height }, maximized: maximized === true };
  } catch {
    return null;
  }
}

export function writeState(file: string, state: WindowState): void {
  writeFileSync(file, JSON.stringify(state));
}

/**
 * What to save now: `now`, but keeping the bounds saved before when the difference is only rounding.
 * On a scaled display (125 %, 150 %) Windows hands back a pixel or three more than was asked for, so
 * the window would otherwise grow with every launch.
 */
export function nextState(before: WindowState | null, now: WindowState): WindowState {
  const near = before && (["x", "y", "width", "height"] as const).every((k) => Math.abs(before.bounds[k] - now.bounds[k]) <= 4);
  return near ? { bounds: before.bounds, maximized: now.maximized } : now;
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

/**
 * The bounds to open with: the saved ones if the window's top can still be reached on one of the
 * screens (their work areas), no larger than that screen. Otherwise only a size, which the system
 * centers: the screen it was on is gone, or is arranged differently now.
 */
export function placeWindow(saved: Bounds | undefined, screens: Bounds[], usual = DEFAULT_SIZE): { width: number; height: number; x?: number; y?: number } {
  if (!saved) return { ...usual };
  const reach = (s: Bounds) => {
    const w = overlap(saved.x, saved.x + saved.width, s.x, s.x + s.width);
    const h = overlap(saved.y, saved.y + GRAB.height, s.y, s.y + s.height);
    // A little above the screen is fine (Windows does that at its top edge), but not out of reach.
    return w >= Math.min(GRAB.width, saved.width) && h >= GRAB.height / 2 ? w : 0;
  };
  const home = screens.filter((s) => reach(s) > 0).sort((a, b) => reach(b) - reach(a))[0];
  const fit = (s?: Bounds) => ({
    width: Math.max(MIN_SIZE.width, Math.min(saved.width, s?.width ?? usual.width)),
    height: Math.max(MIN_SIZE.height, Math.min(saved.height, s?.height ?? usual.height)),
  });
  return home ? { x: saved.x, y: saved.y, ...fit(home) } : fit(screens[0]);
}
