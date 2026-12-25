// The app's few routes, in the address bar so a reload (or a shared link on the same device)
// lands in the same place. `llacer serve` answers every path without a file extension, and
// anything under /explore/, with index.html.
//
//   /                          the view picked in Settings → General (Today, unless changed)
//   /assistant                 the Assistant, on a phone (on a wide screen it's a pane beside every view)
//   /more                      a phone's More: search, to-dos, projects, settings (on a wide screen, Today)
//   /explore                   Explore: the river
//   /explore/river[/<year>]    the river, a year opened
//   /explore/timeline          the zoomable timeline (?z=decades|years|months|days&at=<date>
//                              &people=a,b&tags=x&places=y: its zoom, center and filters)
//   /explore/graph             the constellation
//   /explore/places            places on a map, and role history
//   /explore/tags              the tag tree
//   /explore/people            people over time (?mode=threads|drift|trace, &at=<date>: the drift
//                              window's end or the day to trace back from, &span=<years>, &days=<n>)
//   /explore/family            the family tree (the vault owner's; ?lens=family on a person's record: theirs)
//   /explore/<slug>            a topic's record (the constellation, centered on it)
//   /explore/entry/<id>        an entry (the river, at its year)
//   /explore/date/<date>       what happened then (the river, at its year)
//   /explore/path/<a>/<b>      the ways from one topic to another
// `?lens=<lens>` overrides the lens a selection would pick (the timeline's own query rides along).
//   /today                     Today: the day's journal, reminders and to-dos
//   /today/<date>              another day (?show=todos: on a phone, its reminder, plan and to-dos)
//   /projects                  Projects: the last project's hub (or a start, with none); /work too
//   /projects/<project>[/<tab>]  a project hub: overview (default), history, todos, or p/<page>
//                              (history?week=<Monday>: one week's entries, from the sparkline)
//   /health                    Health: today's food, exercise and weight
//   /health/day/<date>         another day
//   /health/trends[?range=N]   trends over the last N days (7, 30, 90 or 365)
//   /health/foods[/<slug>]     the food library, a food opened
//   /health/goals              goals and how they're going
//   /research                  Research: what it's doing, and what waits for an answer (this PC only)
//   /settings[/<category>]     Settings (Settings.tsx)
//   /health/plan               plans: meals, vitamins, medications and workouts on a schedule
import { useCallback, useEffect, useRef, useState } from "react";
import { mayLeave } from "./leaving.ts";
import { startView } from "./prefs.ts";

export type Lens = "river" | "timeline" | "graph" | "people" | "places" | "tags" | "family";
export const LENSES: Lens[] = ["river", "timeline", "graph", "people", "places", "tags", "family"];
/** The People lens's three ways of looking: lanes over time, closeness in a window, and who you saw before a day. */
export type PeopleMode = "threads" | "drift" | "trace";
export const PEOPLE_MODES: PeopleMode[] = ["threads", "drift", "trace"];
export const DRIFT_SPANS = [1, 2, 5] as const;
export const TRACE_DAYS = [2, 5, 10, 14] as const;
export type Zoom = "decades" | "years" | "months" | "days";
export const ZOOMS: Zoom[] = ["decades", "years", "months", "days"];
/** The timeline's filters: AND across kinds, OR within one. */
export interface TimelineFilter { people?: string[]; tags?: string[]; places?: string[] }
export type Selection = { kind: "topic" | "entry" | "date"; id: string };

export type WorkTab = "overview" | "history" | "todos" | { page: string };

export type HealthTab = "day" | "trends" | "foods" | "goals" | "plan";
export const HEALTH_RANGES = [7, 30, 90, 365] as const;

export type Route =
  | { view: "assistant" }
  | { view: "research" }
  | { view: "more" }
  | { view: "today"; date?: string; show?: "todos" }
  | { view: "settings"; category?: string }
  | { view: "projects"; project?: string; tab?: WorkTab; week?: string }
  | { view: "health"; tab?: HealthTab; date?: string; food?: string; range?: number }
  | { view: "explore"; lens?: Lens; year?: number; sel?: Selection; path?: [string, string]; zoom?: Zoom; at?: string; filter?: TimelineFilter;
      mode?: PeopleMode; span?: number; days?: number };

export type ExploreRoute = Extract<Route, { view: "explore" }>;

const RESERVED = new Set(["river", "timeline", "graph", "people", "places", "tags", "family", "entry", "date", "path"]);
const DAY = /^\d{4}(-\d{2}(-\d{2})?)?$/;
const FILTERS = ["people", "tags", "places"] as const;

export function parseRoute(pathname: string, search = ""): Route {
  const parts = pathname.split("/").filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  if (parts[0] === "today") return {
    view: "today", date: /^\d{4}-\d{2}-\d{2}$/.test(parts[1] ?? "") ? parts[1] : undefined,
    ...(new URLSearchParams(search).get("show") === "todos" ? { show: "todos" as const } : {}),
  };
  if (parts[0] === "projects" || parts[0] === "work") { // /work: its old name
    const [, project, tab, page] = parts;
    if (!project) return { view: "projects" };
    const t: WorkTab | undefined = tab === "history" || tab === "todos" ? tab : tab === "p" && page ? { page } : undefined;
    // History's week (its Monday), from the sparkline: kept only on the History tab.
    const week = t === "history" ? new URLSearchParams(search).get("week") ?? "" : "";
    return { view: "projects", project, tab: t, ...(/^\d{4}-\d{2}-\d{2}$/.test(week) ? { week } : {}) };
  }
  if (parts[0] === "health") {
    const [, tab, x] = parts;
    if (tab === "day" && x && /^\d{4}-\d{2}-\d{2}$/.test(x)) return { view: "health", tab: "day", date: x };
    if (tab === "trends") {
      const range = Number(new URLSearchParams(search).get("range"));
      return { view: "health", tab: "trends", range: (HEALTH_RANGES as readonly number[]).includes(range) ? range : undefined };
    }
    if (tab === "foods") return { view: "health", tab: "foods", food: x || undefined };
    if (tab === "goals") return { view: "health", tab: "goals" };
    if (tab === "plan") return { view: "health", tab: "plan" };
    return { view: "health" };
  }
  if (parts[0] === "assistant") return { view: "assistant" };
  if (parts[0] === "more") return { view: "more" };
  if (parts[0] === "research") return { view: "research" };
  if (parts[0] === "settings") return { view: "settings", category: parts[1] };
  if (parts[0] !== "explore") return { view: "today" };
  const q = new URLSearchParams(search);
  const lensQ = q.get("lens") as Lens | null;
  const lens = lensQ && LENSES.includes(lensQ) ? lensQ : undefined;
  const [, a, b, c] = parts;
  const r: ExploreRoute = { view: "explore", lens, ...timelineQuery(q), ...peopleQuery(q) };
  if (!a) return r;
  if (a === "river") return { ...r, lens: "river", year: /^\d{4}$/.test(b ?? "") ? Number(b) : undefined };
  if (a === "timeline" || a === "graph" || a === "people" || a === "places" || a === "tags" || a === "family") return { ...r, lens: a };
  if (a === "entry" && b) return { ...r, sel: { kind: "entry", id: b } };
  if (a === "date" && b) return { ...r, sel: { kind: "date", id: b }, year: Number(b.slice(0, 4)) || undefined };
  if (a === "path" && b && c) return { ...r, sel: { kind: "topic", id: b }, path: [b, c] };
  if (!RESERVED.has(a)) return { ...r, sel: { kind: "topic", id: a } };
  return r;
}

/** The timeline's zoom, center and filters, from the query string. */
function timelineQuery(q: URLSearchParams): Pick<ExploreRoute, "zoom" | "at" | "filter"> {
  const z = q.get("z") as Zoom | null, at = q.get("at") ?? "";
  const filter: TimelineFilter = {};
  for (const k of FILTERS) {
    const list = (q.get(k) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (list.length) filter[k] = [...new Set(list)];
  }
  return { zoom: z && ZOOMS.includes(z) ? z : undefined, at: DAY.test(at) ? at : undefined, filter: Object.keys(filter).length ? filter : undefined };
}

/** The People lens's mode, window and days, from the query string. */
function peopleQuery(q: URLSearchParams): Pick<ExploreRoute, "mode" | "span" | "days"> {
  const mode = q.get("mode") as PeopleMode | null, span = Number(q.get("span")), days = Number(q.get("days"));
  return {
    mode: mode && PEOPLE_MODES.includes(mode) ? mode : undefined,
    span: (DRIFT_SPANS as readonly number[]).includes(span) ? span : undefined,
    days: (TRACE_DAYS as readonly number[]).includes(days) ? days : undefined,
  };
}

/** The lens a route shows: its own, or the one that suits its selection. */
export function lensOf(r: ExploreRoute): Lens {
  return r.lens ?? (r.path || r.sel?.kind === "topic" ? "graph" : "river");
}

/** Something selected in the lens on screen (the timeline keeps its zoom and filters, the river finds its year). */
export function selectIn(r: ExploreRoute, sel: Selection): ExploreRoute {
  const lens = lensOf(r);
  return lens === "river" || lens === "graph" ? { view: "explore", lens, sel } : { ...r, lens, path: undefined, sel };
}

export function formatRoute(r: Route): string {
  if (r.view === "assistant") return "/assistant";
  if (r.view === "more") return "/more";
  if (r.view === "research") return "/research";
  if (r.view === "settings") return r.category ? `/settings/${encodeURIComponent(r.category)}` : "/settings";
  if (r.view === "today") return `/today${r.date ? `/${r.date}` : ""}${r.show ? `?show=${r.show}` : ""}`;
  if (r.view === "projects") {
    if (!r.project) return "/projects";
    const t = r.tab;
    const week = t === "history" && r.week ? `?week=${r.week}` : "";
    return `/projects/${encodeURIComponent(r.project)}${!t || t === "overview" ? "" : typeof t === "string" ? `/${t}` : `/p/${encodeURIComponent(t.page)}`}${week}`;
  }
  if (r.view === "health") {
    if (r.tab === "trends") return `/health/trends${r.range ? `?range=${r.range}` : ""}`;
    if (r.tab === "goals") return "/health/goals";
    if (r.tab === "plan") return "/health/plan";
    if (r.tab === "foods") return `/health/foods${r.food ? `/${encodeURIComponent(r.food)}` : ""}`;
    return r.date ? `/health/day/${r.date}` : "/health";
  }
  const enc = encodeURIComponent;
  let p = "/explore";
  if (r.path) p += `/path/${enc(r.path[0])}/${enc(r.path[1])}`;
  else if (r.sel?.kind === "topic") p += `/${enc(r.sel.id)}`;
  else if (r.sel) p += `/${r.sel.kind}/${enc(r.sel.id)}`;
  else if (r.lens === "river" || (!r.lens && r.year)) p += r.year ? `/river/${r.year}` : "/river";
  else if (r.lens) p += `/${r.lens}`;
  const q = new URLSearchParams();
  // A selection's own lens is implied; another one goes in the query.
  if ((r.sel || r.path) && r.lens && r.lens !== lensOf({ ...r, lens: undefined })) q.set("lens", r.lens);
  if (r.lens === "timeline") {
    if (r.zoom) q.set("z", r.zoom);
    if (r.at) q.set("at", r.at);
    for (const k of FILTERS) if (r.filter?.[k]?.length) q.set(k, r.filter[k]!.join(","));
  }
  if (r.lens === "people") {
    if (r.mode) q.set("mode", r.mode);
    if (r.at) q.set("at", r.at);
    if (r.span && r.mode !== "trace") q.set("span", String(r.span));
    if (r.days && r.mode === "trace") q.set("days", String(r.days));
  }
  const qs = q.toString().replace(/%2C/g, ",");
  return qs ? `${p}?${qs}` : p;
}

/** The address's route; without one, the view the app opens on here. */
const here = (): Route => (location.pathname === "/" ? { view: startView.read() } : parseRoute(location.pathname, location.search));

/** What the browser keeps with each step in its history: how many steps of llacer's own are behind it,
 *  and whether it's only there for Back to close something over the view (back.ts). */
interface Step { depth?: number; over?: boolean }
export const step = (): Step => (history.state as Step | null) ?? {};
/** There's a step of llacer's own to go back to. */
export const canGoBack = () => (step().depth ?? 0) > 0;

/** The current route, and a way to go somewhere (a new history entry, so Back works). */
export function useRoute(): [Route, (r: Route, opts?: { replace?: boolean }) => void] {
  const [route, setRoute] = useState<Route>(here);
  const showing = useRef(route);
  showing.current = route;
  useEffect(() => {
    const onPop = () => {
      const to = here(), url = formatRoute(showing.current);
      // Staying (leaving.ts) puts the address back. The same address is only something closing over the view (back.ts).
      if (formatRoute(to) !== url && !mayLeave()) history.pushState({ depth: (step().depth ?? 0) + 1 }, "", url);
      else setRoute(to);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((r: Route, opts: { replace?: boolean } = {}) => {
    const url = formatRoute(r);
    const { depth = 0, over } = step();
    // Leaving something open over the view takes its step's place, so Back doesn't stop there.
    if (url !== location.pathname + location.search || over) {
      if (opts.replace || over) history.replaceState({ depth }, "", url);
      else history.pushState({ depth: depth + 1 }, "", url);
    }
    setRoute(parseRoute(location.pathname, location.search));
  }, []);
  return [route, go];
}
