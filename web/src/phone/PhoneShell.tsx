// The phone's shell (docs/decisions/design-d4-phone.md): the view, with its own header (PhoneTop), over
// a bar of five places at the thumb. It's the window's height less the on-screen keyboard, so what's
// typed in stays in sight, and while the keyboard is up the bar gives its room to it. The styles are
// in phone.css.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { canGoBack, type Route } from "../router.ts";
import { BackIcon, ChatIcon, HealthIcon, MoreIcon, PeopleIcon, SearchIcon, TodayIcon } from "./icons.tsx";

export type Tab = "today" | "assistant" | "people" | "health" | "more";

/** The place in the bar a route belongs to. None: a record, which is opened from any of them. */
export function tabOf(r: Route): Tab | undefined {
  if (r.view === "explore") return r.path || (r.sel && r.lens !== "family") ? undefined : "people";
  return r.view === "projects" || r.view === "settings" || r.view === "research" ? "more" : r.view;
}

const PLACES: { tab: Tab; label: string; Icon(): ReactNode; to: Route }[] = [
  { tab: "today", label: "Today", Icon: TodayIcon, to: { view: "today" } },
  { tab: "assistant", label: "Assistant", Icon: ChatIcon, to: { view: "assistant" } },
  { tab: "people", label: "People", Icon: PeopleIcon, to: { view: "explore", lens: "family" } },
  { tab: "health", label: "Health", Icon: HealthIcon, to: { view: "health" } },
  { tab: "more", label: "More", Icon: MoreIcon, to: { view: "more" } },
];

interface Bar {
  /** Opens search ("Jump to…"). */
  onSearch(): void;
  /** The lock button. */
  lock: ReactNode;
  /** Back a step, or to `otherwise` when llacer was opened right here. */
  back(otherwise: Route): void;
}
const BarContext = createContext<Bar>({ onSearch() {}, lock: null, back() {} });
export const usePhoneBar = () => useContext(BarContext);

/** The badge on a place, and what it says to a screen reader. */
export type Marks = Partial<Record<Tab, string>>;

export function PhoneShell({ route, go, marks, bar, above, children }: {
  route: Route;
  go(r: Route): void;
  marks: Marks;
  bar: Bar;
  /** Warnings, over the view. */
  above?: ReactNode;
  children: ReactNode;
}) {
  const typing = useKeyboard();
  // A record keeps the place it was opened from lit; opened from outside llacer, it's one of People's.
  const [last, setLast] = useState<Tab>("people");
  const tab = tabOf(route) ?? last;
  useEffect(() => setLast(tab), [tab]);
  return (
    <BarContext.Provider value={bar}>
      <div className={`phone-shell ${route.view}${typing ? " typing" : ""}`}>
        {above}
        <main className="phone-view">{children}</main>
        {!typing && (
          <nav className="phone-nav" aria-label="Places">
            {PLACES.map((p) => (
              // Its own place, tapped again, goes back to its start (Today to today, a record to the tree).
              <button key={p.tab} type="button" aria-current={tab === p.tab ? "page" : undefined} onClick={() => go(p.to)}>
                <span className="phone-nav-icon"><p.Icon />{marks[p.tab] && <span className="conv-dot" role="img" aria-label={marks[p.tab]} />}</span>
                {p.label}
              </button>
            ))}
          </nav>
        )}
      </div>
    </BarContext.Provider>
  );
}

/** A view's header: a small line over its title, then what it does, search and the lock. */
export function PhoneTop({ label, title, back, children }: {
  label?: ReactNode;
  title: string;
  /** It's a step further in: ‹, and where that goes when there's nothing to go back to. */
  back?: Route;
  children?: ReactNode;
}) {
  const bar = usePhoneBar();
  return (
    <header className="phone-top">
      {back && <button type="button" className="bar-btn" onClick={() => bar.back(back)} aria-label="Back"><BackIcon /></button>}
      <div className="phone-title">
        {label && <span className="phone-label">{label}</span>}
        <h1>{title}</h1>
      </div>
      {children}
      <button type="button" className="bar-btn" onClick={bar.onSearch} aria-label="Search or jump"><SearchIcon /></button>
      {bar.lock}
    </header>
  );
}

const TEXT = 'textarea, select, [contenteditable="true"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="file"], [type="range"])';

/**
 * Whether the on-screen keyboard is up. Android makes the page shorter for it (`interactive-widget` in
 * index.html), and the shell with it. An iPhone lays the keyboard over the page: there the room above it
 * goes in --above-keyboard, which the shell takes for its height.
 */
export function useKeyboard(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    /** The tallest the page has been at each width: less than that, and something took the room. */
    const tallest = new Map<number, number>();
    const look = () => {
      if (vv.scale > 1.01) return; // zoomed in with two fingers, not a keyboard
      const width = window.innerWidth, full = Math.max(tallest.get(width) ?? 0, window.innerHeight);
      tallest.set(width, full);
      const over = window.innerHeight - vv.height > 80;
      if (over) { root.style.setProperty("--above-keyboard", `${vv.height}px`); window.scrollTo(0, 0); }
      else root.style.removeProperty("--above-keyboard");
      setUp(full - vv.height > 140 && !!document.activeElement?.matches(TEXT));
    };
    look();
    vv.addEventListener("resize", look);
    const soon = () => setTimeout(look, 0); // once the focus has moved
    window.addEventListener("focusin", soon);
    window.addEventListener("focusout", soon);
    return () => {
      vv.removeEventListener("resize", look);
      window.removeEventListener("focusin", soon);
      window.removeEventListener("focusout", soon);
      root.style.removeProperty("--above-keyboard");
    };
  }, []);
  return up;
}

/** Back a step in llacer, or to `otherwise` when this is where it was opened. */
export function goBack(go: (r: Route, opts?: { replace?: boolean }) => void, otherwise: Route): void {
  if (canGoBack()) history.back();
  else go(otherwise, { replace: true });
}
