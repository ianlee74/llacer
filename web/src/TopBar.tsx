// The top bar: the views as text tabs, "Jump or ask" (AskBox.tsx), the lock, and the gear's menu. In
// the desktop app it's also the window's title bar (see .desktop in shell.css). The class is still
// `masthead`: the desktop styles and menus hang off it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ContextResponse } from "./api.ts";
import type { Route } from "./router.ts";
import { setChoice, useThemeChoice, type ThemeChoice } from "./theme.ts";
import { IS_MAC } from "./zoom.ts";

const VIEWS: { view: Route["view"]; label: string }[] = [
  { view: "today", label: "Today" },
  { view: "explore", label: "Explore" },
  { view: "projects", label: "Projects" },
  { view: "health", label: "Health" },
];

const icon = { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export function TopBar({ route, go, covered, onUncover, assistant, research, ask, children }: {
  route: Route;
  go(r: Route): void;
  /** The Assistant is maximized over the view, and the way back: a tab shows its view again. */
  covered?: boolean;
  onUncover?(): void;
  /** On a phone the Assistant is a view, so it has a tab; `unseen`: with an answer not seen yet. */
  assistant?: { unseen: boolean };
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
        {assistant && (
          <button type="button" aria-current={route.view === "assistant" ? "page" : undefined} onClick={() => { if (route.view !== "assistant") go({ view: "assistant" }); }}>
            Assistant{assistant.unseen && <span className="conv-dot" role="img" aria-label="New reply" />}
          </button>
        )}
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
const THEMES: [ThemeChoice, string][] = [["system", "System"], ["dark", "Dark"], ["light", "Light"]];

/**
 * The gear: the theme, the lock and signing out at hand, and the way to everything else
 * (Settings.tsx). A dot: a new version is out.
 */
export function SettingsMenu({ update, ctx, onLock, onOpen, onSignOut, passkey }: {
  update?: string;
  ctx: ContextResponse | null;
  /** Locks private data, or asks to unlock it. */
  onLock(): void;
  /** Opens Settings (on a category). */
  onOpen(category?: string): void;
  /** On a device signed in with a passkey. */
  onSignOut?: () => void;
  passkey?: string;
}) {
  const theme = useThemeChoice();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    first.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); gear.current?.focus(); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const then = (f: () => void) => () => { setOpen(false); f(); };
  return (
    <div className="settings" ref={box}>
      <button type="button" ref={gear} className="bar-btn" onClick={() => setOpen(!open)} aria-label={update ? `Settings (llacer ${update} is available)` : "Settings"}
        aria-haspopup="true" aria-expanded={open} title={update ? `Settings: llacer ${update} is available` : "Settings"}>
        {update && <span className="settings-dot" aria-hidden="true" />}
        <svg {...icon}>
          <circle cx="8" cy="8" r="2.2" />
          <path d="M6.9 1.5h2.2l.4 1.8 1.2.7 1.8-.6 1.1 1.9-1.4 1.2v1.4l1.4 1.2-1.1 1.9-1.8-.6-1.2.7-.4 1.8H6.9l-.4-1.8-1.2-.7-1.8.6-1.1-1.9 1.4-1.2V7.3L2.4 6.1l1.1-1.9 1.8.6 1.2-.7z" />
        </svg>
      </button>
      {open && (
        <div className="settings-menu" role="dialog" aria-label="Settings">
          <div className="settings-row">
            <span className="settings-name">Theme</span>
            <div className="seg" role="group" aria-label="Theme" ref={first}>
              {THEMES.map(([value, label]) => <button key={value} type="button" aria-pressed={theme === value} onClick={() => setChoice(value)}>{label}</button>)}
            </div>
          </div>
          <div className="settings-links">
            <button type="button" className="btn-ghost" onClick={then(() => onOpen())}>Settings…</button>
            {update && <button type="button" className="btn-ghost" onClick={then(() => onOpen("about"))}>Update to {update}…</button>}
            {ctx && ctx.private_tier !== "not set up" && (
              <button type="button" className="btn-ghost" onClick={then(onLock)}>{ctx.private_tier === "unlocked" ? "Lock private data" : "Unlock private data…"}</button>
            )}
            {onSignOut && <button type="button" className="btn-ghost" onClick={then(onSignOut)} title={passkey ? `Passkey: ${passkey}` : undefined}>Sign out</button>}
          </div>
        </div>
      )}
    </div>
  );
}
