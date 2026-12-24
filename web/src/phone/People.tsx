// People on a phone: the family tree, and the trace (who you were with, a day at a time). Tapping
// someone opens their record over the whole view; so does anything picked in search or a chat.
import { Family } from "../Family.tsx";
import { RecordPanel, type RecordActions } from "../Record.tsx";
import { RefsProvider } from "../Markdown.tsx";
import type { ExploreRoute, Route, Selection } from "../router.ts";
import { usePath } from "../usePath.ts";
import { PhoneTop } from "./PhoneShell.tsx";
import { Trace } from "./Trace.tsx";

export function PhonePeople({ route, go, reloadKey, onPathFrom, onUnlock, onAsk }: {
  route: ExploreRoute;
  go(r: Route, opts?: { replace?: boolean }): void;
  reloadKey: string;
  onPathFrom(slug: string): void;
  onUnlock(): void;
  onAsk(text: string): void;
}) {
  const open = (sel: Selection) => go({ view: "explore", sel });
  const path = usePath(route.path, reloadKey);
  if (route.path || (route.sel && route.lens !== "family")) {
    const actions: RecordActions = {
      open, pathFrom: onPathFrom, unlock: onUnlock,
      family: (slug) => go({ view: "explore", lens: "family", sel: { kind: "topic", id: slug } }),
      ask: (title) => onAsk(`Tell me about ${title}.`),
    };
    const kind = route.path ? "Path" : route.sel!.kind === "entry" ? "Entry" : route.sel!.kind === "date" ? "Day" : "Record";
    return (
      <>
        <PhoneTop title={kind} back={{ view: "explore", lens: "family" }} />
        <div className="phone-tile phone-record">
          <RefsProvider onOpen={(t) => open({ kind: t.kind, id: t.id })}>
            <RecordPanel sel={route.sel} path={route.path ? path : undefined} reloadKey={reloadKey} actions={actions} />
          </RefsProvider>
        </div>
      </>
    );
  }
  const trace = route.lens === "people";
  const someone = route.sel?.kind === "topic" ? route.sel.id : undefined;
  return (
    <>
      <PhoneTop label={trace ? "Who you were with" : "Family tree"} title="People" back={someone ? { view: "explore", lens: "family" } : undefined} />
      <div className="phone-seg">
        <div className="seg" role="group" aria-label="People">
          <button type="button" aria-pressed={!trace} onClick={() => { if (trace) go({ view: "explore", lens: "family" }); }}>Family</button>
          <button type="button" aria-pressed={trace} onClick={() => { if (!trace) go({ view: "explore", lens: "people", mode: "trace" }); }}>Trace</button>
        </div>
      </div>
      <div className={`phone-tile ${trace ? "phone-trace" : "phone-family"}`}>
        {trace
          ? <Trace reloadKey={reloadKey} at={route.at} days={route.days ?? 14} onUnlock={onUnlock}
              onView={(v) => go({ view: "explore", lens: "people", mode: "trace", at: route.at, days: route.days, ...v }, { replace: true })}
              onSelect={(slug) => open({ kind: "topic", id: slug })} onEntry={(id) => open({ kind: "entry", id })} />
          : <Family slug={someone} reloadKey={reloadKey} onSelect={(slug) => open({ kind: "topic", id: slug })} onChanged={() => {}} />}
      </div>
    </>
  );
}
