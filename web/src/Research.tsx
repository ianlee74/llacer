// The Research view, on the PC llacer runs on: what research is doing, what waits for the user's
// answer, what it added by itself, and the sources it reads (src/server/research.ts does the work).
// Its cards are the journal's (journal.css); one that waits is amber and dashed.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, type ResearchFinding, type ResearchRunSummary, type ResearchSchedule, type ResearchSource, type ResearchView } from "./api.ts";
import { cardWhen, kindOf } from "./journal.ts";
import { Lock } from "./JournalCard.tsx";

export const SOURCE_NAMES: Record<ResearchSource["id"], string> = { gmail: "Gmail", calendar: "Google Calendar", google_contacts: "Google Contacts", git: "Git repositories", photos: "Photos", files: "Documents", contacts: "Contacts file" };
const NOT_SET_UP: Record<ResearchSource["id"], string> = {
  gmail: "Connect Google in Settings", calendar: "Connect Google in Settings", google_contacts: "Connect Google in Settings", git: "Connect GitHub, or add a folder", photos: "Add a folder with photos",
  files: "Add a folder to read", contacts: "Add a vCard export",
};
/** How often to ask how it's going. */
const RUNNING_MS = 2_000, IDLE_MS = 10_000;
/** "Added by itself" starts with this many. */
const FEW = 3;

/** "2 AM", "2:30 AM". */
export function clock(at: string): string {
  const [h, m] = at.split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", ...(m ? { minute: "2-digit" } : {}) });
}
export const scheduleName = (s: ResearchSchedule, at: string) => (s === "nightly" ? `Every night at ${clock(at)}` : s === "idle" ? "Hourly while idle" : "Only when I start it");

/** "Today", "Yesterday", "Mar 4". */
function dayOf(iso: string): string {
  const when = cardWhen({ occurred: new Date(Date.parse(iso)).toLocaleDateString("sv") });
  return when.day === "Today" || when.day === "Yesterday" ? when.day : new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}
const things = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const found = (r: Pick<ResearchRunSummary, "added" | "asked">) => (r.added || r.asked ? `${r.added.toLocaleString()} added, ${r.asked.toLocaleString()} to ask you about` : "Nothing new worth adding");

export function Research({ reloadKey, onEdit, onUnlock, onSettings, onChanged }: {
  /** Changes when what can be shown may have: the lock, an edit. */
  reloadKey: string;
  onEdit(f: ResearchFinding): void;
  onUnlock(): void;
  onSettings(): void;
  /** Something was kept, rejected or brought back: the tab's count changed. */
  onChanged(): void;
}) {
  const [view, setView] = useState<ResearchView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  /** Taken out here, so it can be brought back: the card stays where it was. */
  const [out, setOut] = useState<Record<string, ResearchFinding & { asked: boolean }>>({});
  /** An answer to an earlier question mustn't replace a later one. */
  const asked = useRef(0);
  const load = useCallback(async () => {
    const n = ++asked.current;
    const v = await api.research.get();
    if (n === asked.current) setView(v);
  }, []);
  const running = view?.state === "running";
  useEffect(() => {
    const look = () => void load().catch((err: Error) => setError(err.message));
    look();
    const timer = setInterval(look, running ? RUNNING_MS : IDLE_MS);
    return () => clearInterval(timer);
  }, [load, running, reloadKey]);

  const act = async (f: () => Promise<ResearchView>) => {
    setBusy(true);
    setError("");
    const n = ++asked.current;
    try {
      const v = await f();
      if (n === asked.current) setView(v);
      onChanged();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const reject = async (f: ResearchFinding) => {
    if (await act(() => api.research.reject(f.id))) setOut((o) => ({ ...o, [f.id]: { ...f, asked: f.question !== undefined } }));
  };
  const undo = async (id: string) => {
    if (await act(() => api.research.undo(id))) setOut(({ [id]: _, ...rest }) => rest);
  };

  if (!view) return <div className="res"><div className="tile res-status">{error ? <p className="error" role="alert">{error}</p> : <div className="skel" />}</div></div>;
  const { line } = view;
  const gone = Object.values(out);
  const added = all ? view.added : view.added.slice(0, FEW);
  const card = (f: ResearchFinding) => (
    <Finding key={f.id} f={f} busy={busy} onEdit={() => onEdit(f)} onKeep={() => void act(() => api.research.keep(f.id))} onReject={() => void reject(f)} />
  );
  const outCard = (f: ResearchFinding) => <Out key={f.id} f={f} busy={busy} onUndo={() => void undo(f.id)} />;
  return (
    <div className="res">
      <Status view={view} busy={busy} act={act} onSettings={onSettings} />
      {error && <p className="error res-error" role="alert">{error}</p>}
      {!view.unavailable && (
        <div className="res-cols">
          <section className="tile res-found" aria-label="What research found">
            <h2 className="section-label res-asks">Needs your answer{view.ask_total > 0 && ` · ${view.ask_total} · under ${line.line}% sure, or sensitive`}</h2>
            {view.ask.map(card)}
            {gone.filter((f) => f.asked).map(outCard)}
            {!view.ask.length && <p className="res-none">Nothing waits for you.</p>}
            {view.locked && <p className="res-none"><button type="button" className="linkbtn" onClick={onUnlock}><Lock /> Unlock</button> to see private finds, if there are any. They always wait for you.</p>}
            <div className="res-head">
              <h2 className="section-label res-added">Added by itself{view.added_total > 0 && ` · ${view.added_total} · ${dayOf(view.added[0].facts.created)}${view.added.every((f) => (f.confidence ?? 0) >= line.line) ? ` · ${line.line}% sure or better` : ""}`}</h2>
              {view.added.length > FEW && <button type="button" className="linkbtn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${view.added_total}`}</button>}
            </div>
            {added.map(card)}
            {gone.filter((f) => !f.asked).map(outCard)}
            {!view.added.length && <p className="res-none">What research is sure about shows here.</p>}
            <p className="res-line">
              {line.tune ? `The ${line.line}% line tunes itself from what you keep and reject: ${line.reason}.` : `Research adds what it's at least ${line.line}% sure of. You set that line.`}{" "}
              <button type="button" className="linkbtn" onClick={onSettings}>Change in Settings</button>
            </p>
          </section>
          <section className="tile res-sources" aria-label="Sources">
            <h2 className="section-label">Sources</h2>
            <ul>{view.sources.map((s) => <Source key={s.id} s={s} apiOnly={!!view.api_only} />)}</ul>
            <button type="button" className="pill-btn" onClick={onSettings}>Add a source…</button>
            <p className="res-note">Research runs inside llacer on this PC, with no Claude session or scheduled task open.</p>
          </section>
        </div>
      )}
    </div>
  );
}

function Status({ view, busy, act, onSettings }: { view: ResearchView; busy: boolean; act(f: () => Promise<ResearchView>): Promise<boolean>; onSettings(): void }) {
  const { state, last, run, progress } = view;
  const running = state === "running";
  const none = !view.sources.some((s) => s.on);
  const [label, title, note] =
    view.unavailable ? ["Not available", "Research can't run here", view.unavailable]
    : running ? ["Running now", view.now ?? "Starting…", run && `${found(run)} so far`]
    : state === "paused" ? ["Paused", run ? "Paused mid-run" : "Paused", run ? "It goes on where it was." : "Scheduled runs wait until you resume."]
    : none ? ["Not set up", "Nothing to read yet", "Add a source, and research goes through it for events worth remembering."]
    : run ? ["Interrupted", "A run was cut off", "It goes on where it was, by itself."]
    : last ? [`Last run · ${dayOf(last.ended)}, ${new Date(last.ended).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`, found(last), last.stopped && `Stopped early: ${last.stopped.replace(/\.$/, "")}.`]
    : ["Ready", "Nothing researched yet", "Run it now, or let the schedule start it."];
  const p = running ? progress : undefined;
  const share = p?.total ? Math.min(1, p.done / p.total) : undefined;
  return (
    <section className="tile res-status" aria-label="Research status">
      <div className="res-now">
        <p className={`section-label${running ? " res-added" : last?.failed && !none ? " res-asks" : ""}`}>{label}</p>
        <h1>{title}</h1>
        {p && (
          <div className="res-progress">
            <div className="res-bar" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.total ? p.done : undefined}><i style={{ width: `${(share ?? 0) * 100}%` }} /></div>
            <span>{p.total ? `${p.done.toLocaleString()} of ${p.total.toLocaleString()} ${p.unit}` : `${p.done.toLocaleString()} ${p.unit}`}</span>
          </div>
        )}
        {(view.waiting_for || note) && <p className="res-why" role="status">{view.waiting_for ? `Waiting: ${view.waiting_for.replace(/\.$/, "")}.` : note}</p>}
      </div>
      {!view.unavailable && (
        <div className="res-acts">
          {running && <button type="button" className="pill-btn" disabled={busy} onClick={() => void act(api.research.pause)}>Pause</button>}
          {(running || run) && <button type="button" className="pill-btn" disabled={busy} title="Ends this run. What it hasn't got to waits for the next." onClick={() => void act(api.research.stop)}>Stop</button>}
          <select aria-label="When research runs" className="res-when" value={view.schedule} disabled={busy} onChange={(e) => void act(() => api.research.save({ schedule: e.target.value as ResearchSchedule }))}>
            {(["nightly", "idle", "manual"] as const).map((s) => <option key={s} value={s}>{scheduleName(s, view.at)}</option>)}
          </select>
          {none ? <button type="button" className="btn-primary" onClick={onSettings}>Add a source…</button>
            : state === "paused" ? <button type="button" className="btn-primary" disabled={busy} onClick={() => void act(api.research.resume)}>Resume</button>
            : <button type="button" className="btn-primary" disabled={busy || running} onClick={() => void act(api.research.run)}>Run now</button>}
        </div>
      )}
    </section>
  );
}

function Finding({ f, busy, onEdit, onKeep, onReject }: { f: ResearchFinding; busy: boolean; onEdit(): void; onKeep(): void; onReject(): void }) {
  const waits = f.question !== undefined;
  const when = cardWhen(f.facts);
  const links = f.facts.links?.length ? `links ${f.facts.links.slice(0, 3).join(", ")}` : undefined;
  return (
    <div className={`jcard${waits ? " asks" : ""}${f.private ? " private" : ""}`} role="group" aria-label={`${waits ? "Needs your answer" : "Added by itself"}: ${f.title}`}>
      {f.private && <div className="jc-band"><Lock />Private · encrypted</div>}
      <div className="jc-row">
        <time className="jc-when" dateTime={f.occurred}><b>{when.day}</b><span>{when.at}</span></time>
        <div className="jc-main">
          <div className="jc-kind">{[kindOf(f.facts.type), f.from, f.confidence !== undefined && `${f.confidence}% sure`].filter(Boolean).join(" · ")}</div>
          <div className="jc-title">{f.title}</div>
          {(f.excerpt || links) && <div className="jc-detail">{[f.excerpt, links].filter(Boolean).join(" · ")}</div>}
          {waits && <div className="jc-ask">{f.question}</div>}
          {f.held && <div className="jc-detail">Asked because it's {f.held}.</div>}
        </div>
        <div className="jc-acts">
          {waits && <button type="button" className="jc-yes" disabled={busy} aria-label={`Yes, keep ${f.title}`} onClick={onKeep}>Yes, keep</button>}
          <button type="button" aria-label={`Edit ${f.title}`} onClick={onEdit}>Edit</button>
          <button type="button" disabled={busy} aria-label={`${waits ? "No, reject" : "Don't journal"} ${f.title}`} title="Takes it out of the journal, and teaches research (you can undo it)" onClick={onReject}>{waits ? "No, reject" : "Don't journal"}</button>
        </div>
      </div>
    </div>
  );
}

/** Taken out: Undo, and a reason if the user wants to give one. */
function Out({ f, busy, onUndo }: { f: ResearchFinding; busy: boolean; onUndo(): void }) {
  const [reason, setReason] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState("");
  function tell(e: FormEvent) {
    e.preventDefault();
    if (!reason.trim()) return;
    setError("");
    api.research.why(f.id, reason.trim()).then(() => setSaid(reason.trim()), (err: Error) => setError(err.message));
  }
  return (
    <div className="jcard out" role="group" aria-label={`Not in the journal: ${f.title}`}>
      <div className="jc-row">
        <div className="jc-main">
          <s>{f.title}</s>
          {said ? <div className="jc-detail" role="status">Research will remember: {said}</div>
            : f.private ? <div className="jc-detail">Not in the journal</div>
            : (
              <form className="res-reason" onSubmit={tell}>
                <input aria-label={`Why not ${f.title}? (optional)`} placeholder="Why not? Research remembers (optional)" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
                {reason.trim() && <button type="submit" className="linkbtn">Save</button>}
              </form>
            )}
        </div>
        <div className="jc-acts"><button type="button" disabled={busy} aria-label={`Undo: ${f.title}`} onClick={onUndo}>Undo</button></div>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** A long path's end: "…\\Pictures\\2019". */
function shortPath(p: string): string {
  const sep = p.includes("\\") ? "\\" : "/", parts = p.split(sep);
  return p.length > 32 && parts.length > 3 ? ["…", ...parts.slice(-2)].join(sep) : p;
}

function Source({ s, apiOnly }: { s: ResearchSource; apiOnly: boolean }) {
  const cant = s.connector && apiOnly ? "Connect Google in Settings to read it with an API key"
    : s.on && s.account?.state === "expired" ? "Google sign-in has expired: reconnect in Settings"
    : s.on && s.account?.state === "denied" ? "Not allowed: reconnect in Settings"
    : s.problem;
  const where = s.accounts?.length ? ["GitHub", s.folders.length > 0 && things(s.folders.length, "folder")].filter(Boolean).join(" · ")
    : s.folders.length > 1 ? things(s.folders.length, "folder") : s.folders[0] && shortPath(s.folders[0]);
  const back = s.finished ? "all of it reviewed" : s.reached ? `reviewed back to ${new Date(`${s.reached}T12:00`).toLocaleDateString([], { month: "short", year: "numeric" })}` : undefined;
  const detail = cant && (s.on || s.connector) ? cant : s.on ? [where, back ?? (s.reviewed ? `${s.reviewed.toLocaleString()} reviewed` : "not read yet")].filter(Boolean).join(" · ") : where ? `${where} · turned off` : s.account ? "Turned off" : NOT_SET_UP[s.id];
  return (
    <li>
      <i className={`res-dot${s.on ? (cant ? " bad" : " on") : ""}`} aria-hidden="true" />
      <div><b>{SOURCE_NAMES[s.id]}</b><p title={s.folders.join("\n") || undefined}>{detail}</p></div>
      <span>{s.scanning ? "Scanning" : cant && s.on ? (s.partly ? "Partly read" : "Skipped") : !s.on ? (where || s.account ? "Off" : "Not set up") : s.last ? dayOf(s.last) : "On"}</span>
    </li>
  );
}
