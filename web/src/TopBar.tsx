// The top bar: the views as text tabs, "Jump or ask" (AskBox.tsx), the lock, and the gear's menu. In
// the desktop app it's also the window's title bar (see .desktop in shell.css). The class is still
// `masthead`: the desktop styles and menus hang off it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ContextResponse } from "./api.ts";
import type { Route } from "./router.ts";
import type { SettingsTab } from "./Settings.tsx";
import { setChoice, useThemeChoice, type ThemeChoice } from "./theme.ts";
import { canStep, DEFAULT as DEFAULT_ZOOM, setZoom, useZoom, zoomBy } from "./zoom.ts";

const VIEWS: { view: Route["view"]; label: string }[] = [
  { view: "today", label: "Today" },
  { view: "explore", label: "Explore" },
  { view: "projects", label: "Projects" },
  { view: "health", label: "Health" },
];

const icon = { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export function TopBar({ route, go, covered, onUncover, assistant, ask, children }: {
  route: Route;
  go(r: Route): void;
  /** The Assistant is maximized over the view, and the way back: a tab shows its view again. */
  covered?: boolean;
  onUncover?(): void;
  /** On a phone the Assistant is a view, so it has a tab; `unseen`: with an answer not seen yet. */
  assistant?: { unseen: boolean };
  /** The "Jump or ask" box. */
  ask?: ReactNode;
  /** What sits at the right end. */
  children?: ReactNode;
}) {
  return (
    <header className="masthead">
      <img className="brand" src="/favicon.svg" alt="llacer" />
      <nav className="views" aria-label="View">
        {VIEWS.map(({ view, label }) => (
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

const IS_MAC = typeof navigator !== "undefined" && /mac/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "");
export const MOD = IS_MAC ? "⌘" : "Ctrl";
const pct = (level: number) => `${level} %`;
const THEMES: [ThemeChoice, string][] = [["system", "System"], ["dark", "Dark"], ["light", "Light"]];

/** This device's journal reminders (usePush). */
interface Notifications { available: boolean; on: boolean; busy: boolean; toggle(): unknown }

/**
 * The gear: what's kept on this device (theme, zoom, reminders), and the way to adding a phone, AI
 * settings, About and signing out. A dot: a new version is out.
 */
export function SettingsMenu({ update, notifications, onOpen, onAddDevice, onSignOut, passkey }: {
  update?: string;
  notifications: Notifications;
  onOpen(tab: SettingsTab): void;
  /** On the PC, with remote access set up. */
  onAddDevice?: () => void;
  /** On a device signed in with a passkey. */
  onSignOut?: () => void;
  passkey?: string;
}) {
  const zoom = useZoom();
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
          <p className="section-label">This device</p>
          <div className="settings-row">
            <span className="settings-name">Theme</span>
            <div className="seg" role="group" aria-label="Theme" ref={first}>
              {THEMES.map(([value, label]) => <button key={value} type="button" aria-pressed={theme === value} onClick={() => setChoice(value)}>{label}</button>)}
            </div>
          </div>
          <div className="settings-row">
            <span className="settings-name">Zoom</span>
            <button type="button" className="iconbtn" onClick={() => zoomBy(-1)} disabled={!canStep(zoom, -1)} aria-label="Zoom out" title={`Zoom out (${MOD} −)`}>−</button>
            <span className="settings-value" aria-live="polite">{pct(zoom)}</span>
            <button type="button" className="iconbtn" onClick={() => zoomBy(1)} disabled={!canStep(zoom, 1)} aria-label="Zoom in" title={`Zoom in (${MOD} +)`}>+</button>
            <button type="button" className="pill-btn" onClick={() => setZoom(DEFAULT_ZOOM)} disabled={zoom === DEFAULT_ZOOM} title={`Back to ${pct(DEFAULT_ZOOM)}`}>Reset</button>
          </div>
          <p className="settings-hint">{IS_MAC ? "Pinch or Ctrl + scroll, or ⌘ + / − / 0" : "Ctrl + scroll, or Ctrl + / − / 0"}</p>
          {notifications.available && (
            <div className="settings-row">
              <span className="settings-name">Journal reminders</span>
              <button type="button" className="pill-btn" aria-pressed={notifications.on} disabled={notifications.busy} onClick={() => void notifications.toggle()}
                aria-label={notifications.on ? "Turn notifications off on this device" : "Turn notifications on for this device"}
                title={notifications.on ? "This device gets journal reminders" : "Get journal reminders on this device, even with llacer closed"}>{notifications.on ? "On" : "Off"}</button>
            </div>
          )}
          <div className="settings-links">
            {onAddDevice && <button type="button" className="btn-ghost" onClick={then(onAddDevice)} title="A passkey on a phone or laptop">Add a device…</button>}
            <button type="button" className="btn-ghost" onClick={then(() => onOpen("ai"))}>AI settings…</button>
            <button type="button" className="btn-ghost" onClick={then(() => onOpen("voice"))}>Voice…</button>
            <button type="button" className="btn-ghost" onClick={then(() => onOpen("about"))}>{update ? `Update to ${update}…` : "About llacer…"}</button>
            {onSignOut && <button type="button" className="btn-ghost" onClick={then(onSignOut)} title={passkey ? `Passkey: ${passkey}` : undefined}>Sign out</button>}
          </div>
        </div>
      )}
    </div>
  );
}
