// The top bar: the views as text tabs, "Jump or ask" (AskBox.tsx), the lock, and the gear. In
// the desktop app it's also the window's title bar (see .desktop in shell.css). The class is still
// `masthead`: the desktop styles and menus hang off it.
import type { ReactNode } from "react";
import type { ContextResponse } from "./api.ts";
import type { Route } from "./router.ts";
import { IS_MAC } from "./zoom.ts";

const VIEWS: { view: Route["view"]; label: string }[] = [
  { view: "today", label: "Today" },
  { view: "explore", label: "Explore" },
  { view: "projects", label: "Projects" },
  { view: "health", label: "Health" },
];

const icon = { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export function TopBar({ route, go, covered, onUncover, research, ask, children }: {
  route: Route;
  go(r: Route): void;
  /** The Assistant is maximized over the view, and the way back: a tab shows its view again. */
  covered?: boolean;
  onUncover?(): void;
  /** On the PC llacer runs on: how many finds wait for an answer. */
  research?: number;
  /** The "Jump or ask" box. */
  ask?: ReactNode;
  /** What sits at the right end. */
  children?: ReactNode;
}) {
  return (
    <header className="masthead">
      <img className="brand" src="/favicon.svg" alt="llacer" />
      <nav className="views" aria-label="View">
        {[...VIEWS, ...(research === undefined ? [] : [{ view: "research" as const, label: research ? `Research · ${research}` : "Research" }])].map(({ view, label }) => (
          // The one showing keeps its place (a date, a lens) when its tab is clicked.
          <button key={view} type="button" aria-current={route.view === view && !covered ? "page" : undefined}
            onClick={() => { if (route.view !== view) go({ view }); else if (covered) onUncover?.(); }}>{label}</button>
        ))}
      </nav>
      <div className="jump-wrap">{ask}</div>
      <div className="top-right">{children}</div>
    </header>
  );
}

/** The lock: unlocks private data, or says how long it stays unlocked and locks it now. Nothing without a private tier. */
export function LockButton({ ctx, onToggle }: { ctx: ContextResponse | null; onToggle(): void }) {
  if (!ctx || ctx.private_tier === "not set up") return null;
  if (ctx.private_tier !== "unlocked") {
    return (
      <button type="button" className="bar-btn lock" onClick={onToggle} aria-label="Private data is locked. Unlock it" title="Private data is locked. Unlock it">
        <svg {...icon}><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>
      </button>
    );
  }
  const min = Math.max(1, Math.ceil(ctx.unlock_seconds_left / 60));
  return (
    <button type="button" className="bar-btn lock open" onClick={onToggle} aria-label={`Private data is unlocked for ${min} more min. Lock now`}
      title="Private data is unlocked; it locks again by itself. Lock now">
      <svg {...icon}><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" /></svg>
      {min} min <span className="lock-word">· Lock</span>
    </button>
  );
}

export const MOD = IS_MAC ? "⌘" : "Ctrl";

/** The gear: opens Settings (Settings.tsx). A dot: a new version is out. */
export function SettingsButton({ update, onOpen }: { update?: string; onOpen(): void }) {
  return (
    <div className="settings">
      <button type="button" className="bar-btn" onClick={() => onOpen()} aria-label={update ? `Settings (llacer ${update} is available)` : "Settings"}
        title={update ? `Settings: llacer ${update} is available` : "Settings"}>
        {update && <span className="settings-dot" aria-hidden="true" />}
        <svg {...icon}>
          <circle cx="8" cy="8" r="2.2" />
          <path d="M6.9 1.5h2.2l.4 1.8 1.2.7 1.8-.6 1.1 1.9-1.4 1.2v1.4l1.4 1.2-1.1 1.9-1.8-.6-1.2.7-.4 1.8H6.9l-.4-1.8-1.2-.7-1.8.6-1.1-1.9 1.4-1.2V7.3L2.4 6.1l1.1-1.9 1.8.6 1.2-.7z" />
        </svg>
      </button>
    </div>
  );
}
