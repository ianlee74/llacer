// What a phone leaves out (docs/decisions/design-d4-phone.md), when an old link or address asks for it:
// where it is, and the way back. A window that's only narrow, on the PC, can be made wider instead.
import { lensOf, type Route } from "../router.ts";

export interface LeftOut {
  /** Its name, as the desktop app has it. */
  what: string;
  /** The nearest thing a phone does have, and where. */
  to: Route;
  toLabel: string;
}

const LENS_NAMES = { river: "The river", timeline: "The timeline", graph: "The constellation", places: "The places map", tags: "Tags", people: "People over time", family: "Family" };

/** What's left out at a route, or undefined when the phone has it. */
export function leftOut(r: Route): LeftOut | undefined {
  const people = { to: { view: "explore", lens: "family" } as Route, toLabel: "Go to People" };
  if (r.view === "research") return { what: "Research", to: { view: "today" }, toLabel: "Go to Today" };
  if (r.view === "health" && r.tab === "plan") return { what: "Health's Plan", to: { view: "health" }, toLabel: "Go to your day" };
  if (r.view === "health" && r.tab === "foods") return { what: "The food library", to: { view: "health" }, toLabel: "Go to your day" };
  if (r.view === "projects" && r.tab === "history") return { what: "A project's History", to: { view: "projects", project: r.project }, toLabel: "Go to the project" };
  if (r.view !== "explore" || r.sel || r.path || (!r.lens && !r.year)) return undefined;
  const lens = lensOf(r);
  if (lens === "family" || (lens === "people" && (!r.mode || r.mode === "trace"))) return undefined;
  return { what: LENS_NAMES[lens], ...people };
}

export function OnDesktop({ what, toLabel, onGo, narrow }: { what: string; toLabel: string; onGo(): void; narrow?: boolean }) {
  return (
    <div className="on-desktop">
      <h2>{narrow ? "This needs a wider window" : "This is on the desktop app"}</h2>
      <p>{narrow ? `${what} has no room in a window this narrow. Make it wider to see it.` : `${what} isn't in the phone app. Open llacer on your computer to use it.`}</p>
      <button type="button" className="btn-primary" onClick={onGo}>{toLabel}</button>
    </div>
  );
}
