// Explore: one canvas with seven lenses (the river, the zoomable timeline, the constellation,
// people over time, places, tags and the family tree) and a record tile for whatever is selected. How
// they're laid out goes by the room there is, not the window's (shell.css): with plenty, the lenses are a list on the
// left and the record is on the right; with less (the Assistant's pane open), the lenses are a row on top, then the
// record goes under the drawing. In a narrow window the record panel is a bottom sheet. Everything is in the address bar (router.ts), so chips, Back and reloads land
// in the same place.
import { useEffect, useState, type ReactNode } from "react";
import { api, type ExploreItem, type PathResponse, type TagNode } from "./api.ts";
import { RefsProvider } from "./Markdown.tsx";
import { Graph } from "./Graph.tsx";
import { River } from "./River.tsx";
import { Timeline, zoomForSpan } from "./Timeline.tsx";
import { Places } from "./Places.tsx";
import { Tags } from "./Tags.tsx";
import { Family } from "./Family.tsx";
import { People } from "./People.tsx";
import { RecordPanel, type RecordActions } from "./Record.tsx";
import { lensOf, type ExploreRoute, type Lens, type Route, type Selection, type TimelineFilter } from "./router.ts";

const LENS_TABS: { lens: Lens; label: string; short?: string }[] = [
  { lens: "river", label: "River" },
  { lens: "timeline", label: "Timeline" },
  { lens: "graph", label: "Constellation", short: "Graph" },
  { lens: "people", label: "People" },
  { lens: "places", label: "Places" },
  { lens: "tags", label: "Tags" },
  { lens: "family", label: "Family" },
];
/** Lenses that stay put when something is selected (the river and graph pick their own). */
const KEEPS = new Set<Lens>(["timeline", "people", "places", "tags", "family"]);

export function Explore({ route, go, reloadKey, onPathFrom, onUnlock, onInterview, onAsk }: {
  route: ExploreRoute;
  go(r: Route, opts?: { replace?: boolean }): void;
  /** Changes when the private tier locks or unlocks, so everything reloads. */
  reloadKey: string;
  onPathFrom(slug: string): void;
  onUnlock(): void;
  /** "Interview me about these years", from a gap on the river: opens the Assistant. */
  onInterview(from: number, to: number): void;
  /** "Ask about Maya", on her record: asks in the Assistant's open chat. */
  onAsk(text: string): void;
}) {
  const lens = lensOf(route);
  const [entryDate, setEntryDate] = useState<string | undefined>();
  const [path, setPath] = useState<PathResponse | null>(null);
  const [sheet, setSheet] = useState<"half" | "full">("half");
  /** Bumped by the family editor, so the record panel shows the new relatives. */
  const [edits, setEdits] = useState(0);
  const sel = route.sel;
  const [pa, pb] = route.path ?? [];

  useEffect(() => { setEntryDate(undefined); }, [sel?.kind, sel?.id]);
  useEffect(() => {
    if (!pa || !pb) { setPath(null); return; }
    let live = true;
    api.explore.path(pa, pb).then((p) => live && setPath(p), () => live && setPath({ from: pa, to: pb, paths: [], hidden_private: 0 }));
    return () => { live = false; };
  }, [pa, pb, reloadKey]);

  const timelineOf = (filter: TimelineFilter, extra: Partial<ExploreRoute> = {}) => go({ view: "explore", lens: "timeline", filter, ...extra });
  const open = (s: Selection) => go(KEEPS.has(lens) ? { ...route, lens, path: undefined, sel: s } : { view: "explore", sel: s });
  const setLens = (l: Lens) => go({ ...route, lens: l });
  const year = route.year ?? (sel?.kind === "date" ? Number(sel.id.slice(0, 4)) : undefined) ?? (entryDate ? Number(entryDate.slice(0, 4)) : undefined);
  const actions: RecordActions = {
    open, pathFrom: onPathFrom, unlock: onUnlock, onEntryDate: setEntryDate,
    // The record stays open beside its timeline.
    timeline: (slug, type) => timelineOf(type === "places" ? { places: [slug] } : { people: [slug] }, { sel }),
    tag: (slug) => timelineOf({ tags: [slug] }, { sel }),
    family: (slug) => go({ view: "explore", lens: "family", sel: { kind: "topic", id: slug } }),
    ask: (title) => onAsk(`Tell me about ${title}.`),
  };
  const panel = !!sel || !!route.path;
  const closePanel = () => go(lens === "river" ? { view: "explore", lens, year }
    : lens === "people" ? { ...route, sel: undefined, path: undefined }
    : { view: "explore", lens, zoom: route.zoom, at: route.at, filter: route.filter });
  const openItem = (i: ExploreItem) => open(i.entry_id ? { kind: "entry", id: i.entry_id } : { kind: "topic", id: i.topic! });
  // A tag with dates opens the timeline zoomed to them; otherwise it fits the tag's entries.
  const pickTag = (t: TagNode) => {
    const a = t.kind === "event" && t.start ? t.start : undefined, b = a ? t.end ?? a : undefined;
    if (!a || !b) return timelineOf({ tags: [t.slug] });
    const days = (Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86_400_000 + 1;
    const mid = new Date((Date.parse(a.slice(0, 10)) + Date.parse(b.slice(0, 10))) / 2).toISOString().slice(0, 10);
    timelineOf({ tags: [t.slug] }, { zoom: zoomForSpan(days * 1.5), at: mid });
  };

  let canvas: ReactNode;
  if (lens === "river") {
    canvas = <River reloadKey={reloadKey} year={year}
      onYear={(y) => go({ view: "explore", lens: "river", year: y })}
      onDate={(d) => open({ kind: "date", id: d })}
      onItem={openItem} onUnlock={onUnlock} onInterview={onInterview} />;
  } else if (lens === "timeline") {
    canvas = <Timeline reloadKey={reloadKey} zoom={route.zoom} at={route.at} filter={route.filter} sel={sel}
      onView={(zoom, at) => go({ ...route, lens: "timeline", zoom, at }, { replace: true })}
      onFilter={(filter) => go({ ...route, lens: "timeline", filter })}
      onItem={openItem} onUnlock={onUnlock} />;
  } else if (lens === "people") {
    canvas = <People reloadKey={reloadKey} mode={route.mode ?? "drift"} at={route.at} span={route.span} days={route.days}
      selected={sel?.kind === "topic" ? sel.id : undefined}
      onView={(v, replace) => go({ ...route, lens: "people", ...v }, { replace })}
      onSelect={(slug) => open({ kind: "topic", id: slug })}
      onEntry={(id) => open({ kind: "entry", id })} onUnlock={onUnlock} />;
  } else if (lens === "places") {
    canvas = <Places reloadKey={reloadKey} selected={sel?.kind === "topic" ? sel.id : undefined}
      onSelect={(slug) => open({ kind: "topic", id: slug })}
      onTimeline={(slug) => timelineOf({ places: [slug] })} onUnlock={onUnlock} />;
  } else if (lens === "tags") {
    canvas = <Tags reloadKey={reloadKey} onTag={pickTag} onUnlock={onUnlock} />;
  } else if (lens === "family") {
    canvas = <Family slug={sel?.kind === "topic" ? sel.id : undefined} reloadKey={reloadKey}
      onSelect={(slug) => open({ kind: "topic", id: slug })} onChanged={() => setEdits((n) => n + 1)} />;
  } else {
    canvas = <Graph reloadKey={reloadKey} selected={sel?.kind === "topic" ? sel.id : undefined} path={path}
      onSelect={(slug) => go({ view: "explore", sel: { kind: "topic", id: slug } })}
      onPathTo={sel?.kind === "topic" ? () => onPathFrom(sel.id) : undefined}
      onClearPath={() => go({ view: "explore", sel: { kind: "topic", id: pa! } })}
      onUnlock={onUnlock} />;
  }

  return (
    <RefsProvider onOpen={(t) => open({ kind: t.kind, id: t.id })}>
      <div className="explore-box">
      <div className="explore-view">
        <div className="ex-bar">
          <span className="eyeline" aria-hidden="true">Lenses</span>
          <div className="lenses" role="tablist" aria-label="Lens">
            {LENS_TABS.map((t) => (
              <button key={t.lens} type="button" role="tab" aria-selected={lens === t.lens} onClick={() => setLens(t.lens)} aria-label={t.short ? t.label : undefined}>
                {t.short ? <><span className="wide-only">{t.label}</span><span className="narrow-only" aria-hidden="true">{t.short}</span></> : t.label}
              </button>
            ))}
          </div>
        </div>
        <div className={`stage${panel ? " has-panel" : ""}`}>
          <div className="ex-main">
            <div className="canvas">{canvas}</div>
          </div>
          <aside className={`side sheet-${sheet}`} aria-label="Record">
            {panel && (
              <div className="sheet-bar">
                <button type="button" className="grab-btn" onClick={() => setSheet((s) => (s === "half" ? "full" : "half"))}
                  aria-label={sheet === "half" ? "Expand" : "Shrink"}><span className="grab" /></button>
                <button type="button" className="iconbtn" onClick={closePanel} aria-label="Close">✕</button>
              </div>
            )}
            <RecordPanel sel={sel} path={route.path ? path : undefined} reloadKey={`${reloadKey}:${edits}`} actions={actions} />
          </aside>
        </div>
      </div>
      </div>
    </RefsProvider>
  );
}
