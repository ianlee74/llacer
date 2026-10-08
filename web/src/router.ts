// The app's few routes, in the address bar so a reload (or a shared link on the same device)
// lands in the same place. `brain serve` answers every path without a file extension, and
// anything under /explore/, with index.html.
//
//   /                          Converse
//   /explore                   Explore: the river
//   /explore/river[/<year>]    the river, a year opened
//   /explore/graph             the constellation
//   /explore/<slug>            a topic's record (the constellation, centered on it)
//   /explore/entry/<id>        an entry (the river, at its year)
//   /explore/date/<date>       what happened then (the river, at its year)
//   /explore/path/<a>/<b>      the ways from one topic to another
// `?lens=river|graph` overrides the lens a selection would pick.
//   /work                      Work: today's log
//   /work/<project>[/<tab>]    a project hub: overview (default), history, todos, or p/<page>
import { useCallback, useEffect, useState } from "react";

export type Lens = "river" | "graph";
export type Selection = { kind: "topic" | "entry" | "date"; id: string };

export type WorkTab = "overview" | "history" | "todos" | { page: string };

export type Route =
  | { view: "converse" }
  | { view: "work"; project?: string; tab?: WorkTab }
  | { view: "explore"; lens?: Lens; year?: number; sel?: Selection; path?: [string, string] };

export type ExploreRoute = Extract<Route, { view: "explore" }>;

const RESERVED = new Set(["river", "graph", "entry", "date", "path"]);

export function parseRoute(pathname: string, search = ""): Route {
  const parts = pathname.split("/").filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  if (parts[0] === "work") {
    const [, project, tab, page] = parts;
    if (!project) return { view: "work" };
    const t: WorkTab | undefined = tab === "history" || tab === "todos" ? tab : tab === "p" && page ? { page } : undefined;
    return { view: "work", project, tab: t };
  }
  if (parts[0] !== "explore") return { view: "converse" };
  const q = new URLSearchParams(search);
  const lensQ = q.get("lens");
  const lens: Lens | undefined = lensQ === "river" || lensQ === "graph" ? lensQ : undefined;
  const [, a, b, c] = parts;
  const r: ExploreRoute = { view: "explore", lens };
  if (!a) return r;
  if (a === "river") return { ...r, lens: "river", year: /^\d{4}$/.test(b ?? "") ? Number(b) : undefined };
  if (a === "graph") return { ...r, lens: "graph" };
  if (a === "entry" && b) return { ...r, sel: { kind: "entry", id: b } };
  if (a === "date" && b) return { ...r, sel: { kind: "date", id: b }, year: Number(b.slice(0, 4)) || undefined };
  if (a === "path" && b && c) return { ...r, sel: { kind: "topic", id: b }, path: [b, c] };
  if (!RESERVED.has(a)) return { ...r, sel: { kind: "topic", id: a } };
  return r;
}

/** The lens a route shows: its own, or the one that suits its selection. */
export function lensOf(r: ExploreRoute): Lens {
  return r.lens ?? (r.path || r.sel?.kind === "topic" ? "graph" : "river");
}

export function formatRoute(r: Route): string {
  if (r.view === "converse") return "/";
  if (r.view === "work") {
    if (!r.project) return "/work";
    const t = r.tab;
    return `/work/${encodeURIComponent(r.project)}${!t || t === "overview" ? "" : typeof t === "string" ? `/${t}` : `/p/${encodeURIComponent(t.page)}`}`;
  }
  const enc = encodeURIComponent;
  let p = "/explore";
  if (r.path) p += `/path/${enc(r.path[0])}/${enc(r.path[1])}`;
  else if (r.sel?.kind === "topic") p += `/${enc(r.sel.id)}`;
  else if (r.sel) p += `/${r.sel.kind}/${enc(r.sel.id)}`;
  else if (r.lens === "graph") p += "/graph";
  else if (r.lens === "river" || r.year) p += r.year ? `/river/${r.year}` : "/river";
  // A selection's own lens is implied; another one goes in the query.
  if ((r.sel || r.path) && r.lens && r.lens !== lensOf({ ...r, lens: undefined })) p += `?lens=${r.lens}`;
  return p;
}

/** The current route, and a way to go somewhere (a new history entry, so Back works). */
export function useRoute(): [Route, (r: Route, opts?: { replace?: boolean }) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.pathname, location.search));
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(location.pathname, location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((r: Route, opts: { replace?: boolean } = {}) => {
    const url = formatRoute(r);
    if (url !== location.pathname + location.search) history[opts.replace ? "replaceState" : "pushState"](null, "", url);
    setRoute(parseRoute(location.pathname, location.search));
  }, []);
  return [route, go];
}
