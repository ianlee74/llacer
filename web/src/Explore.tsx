// Explore: one canvas with two lenses (the timeline river and the constellation) and a record
// panel for whatever is selected. On a phone the record panel is a bottom sheet. Everything is
// in the address bar (router.ts), so chips, Back and reloads land in the same place.
import { useEffect, useState, type ReactNode } from "react";
import { api, type ExploreItem, type PathResponse } from "./api.ts";
import { RefsProvider } from "./Markdown.tsx";
import { Graph } from "./Graph.tsx";
import { River } from "./River.tsx";
import { RecordPanel, type RecordActions } from "./Record.tsx";
import { lensOf, type ExploreRoute, type Lens, type Route, type Selection } from "./router.ts";

export function Explore({ route, go, reloadKey, top, onSearch, onPathFrom, onUnlock }: {
  route: ExploreRoute;
  go(r: Route): void;
  /** Changes when the private tier locks or unlocks, so everything reloads. */
  reloadKey: string;
  /** The app's header bits (brand, views, lock), shown here when Converse isn't beside it. */
  top: ReactNode;
  onSearch(): void;
  onPathFrom(slug: string): void;
  onUnlock(): void;
}) {
  const lens = lensOf(route);
  const [entryDate, setEntryDate] = useState<string | undefined>();
  const [path, setPath] = useState<PathResponse | null>(null);
  const [sheet, setSheet] = useState<"half" | "full">("half");
  const sel = route.sel;
  const [pa, pb] = route.path ?? [];

  useEffect(() => { setEntryDate(undefined); }, [sel?.kind, sel?.id]);
  useEffect(() => {
    if (!pa || !pb) { setPath(null); return; }
    let live = true;
    api.explore.path(pa, pb).then((p) => live && setPath(p), () => live && setPath({ from: pa, to: pb, paths: [], hidden_private: 0 }));
    return () => { live = false; };
  }, [pa, pb, reloadKey]);

  const open = (s: Selection) => go({ view: "explore", sel: s });
  const setLens = (l: Lens) => go({ ...route, lens: l });
  const year = route.year ?? (sel?.kind === "date" ? Number(sel.id.slice(0, 4)) : undefined) ?? (entryDate ? Number(entryDate.slice(0, 4)) : undefined);
  const actions: RecordActions = { open, pathFrom: onPathFrom, unlock: onUnlock, onEntryDate: setEntryDate };
  const panel = !!sel || !!route.path;
  const closePanel = () => go({ view: "explore", lens, year: lens === "river" ? year : undefined });

  return (
    <RefsProvider onOpen={(t) => open({ kind: t.kind, id: t.id })}>
      <div className="explore-view">
        <div className="ex-bar">
          <div className="ex-top">{top}</div>
          <button type="button" className="cmdk" onClick={onSearch}>
            <span aria-hidden="true">⌕</span><span className="cmdk-text">Jump to a person, place, entry or date…</span><span className="kbd">Ctrl K</span>
          </button>
          <div className="lenses" role="tablist" aria-label="Lens">
            <button type="button" role="tab" aria-selected={lens === "river"} onClick={() => setLens("river")}>Timeline</button>
            <button type="button" role="tab" aria-selected={lens === "graph"} onClick={() => setLens("graph")}>Constellation</button>
          </div>
        </div>
        <div className={`stage${panel ? " has-panel" : ""}`}>
          <div className="canvas">
            {lens === "river"
              ? <River reloadKey={reloadKey} year={year}
                  onYear={(y) => go({ view: "explore", lens: "river", year: y })}
                  onDate={(d) => open({ kind: "date", id: d })}
                  onItem={(i: ExploreItem) => open(i.entry_id ? { kind: "entry", id: i.entry_id } : { kind: "topic", id: i.topic! })}
                  onUnlock={onUnlock} />
              : <Graph reloadKey={reloadKey} selected={sel?.kind === "topic" ? sel.id : undefined} path={path}
                  onSelect={(slug) => go({ view: "explore", sel: { kind: "topic", id: slug } })}
                  onPathTo={sel?.kind === "topic" ? () => onPathFrom(sel.id) : undefined}
                  onClearPath={() => go({ view: "explore", sel: { kind: "topic", id: pa! } })}
                  onUnlock={onUnlock} />}
          </div>
          <aside className={`side sheet-${sheet}`} aria-label="Record">
            {panel && (
              <div className="sheet-bar">
                <button type="button" className="grab-btn" onClick={() => setSheet((s) => (s === "half" ? "full" : "half"))}
                  aria-label={sheet === "half" ? "Expand" : "Shrink"}><span className="grab" /></button>
                <button type="button" className="iconbtn" onClick={closePanel} aria-label="Close">✕</button>
              </div>
            )}
            <RecordPanel sel={sel} path={route.path ? path : undefined} reloadKey={reloadKey} actions={actions} />
          </aside>
        </div>
      </div>
    </RefsProvider>
  );
}
