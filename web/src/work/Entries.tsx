// Entries and drafts as the Work log shows them. An entry reads as Markdown; ✎ or a double-click
// edits it in place, saving as you type (the vault keeps the earlier text), and 🗑 (where the view
// allows it) deletes it to the vault's trash, after a second click to be sure. ⚑ (on Today) shows
// llacer flagged it with questions or suggestions, and starts a talk about them. While llacer
// reviews it in the background (Today), the card says so; editing stops that, and saving a change
// starts it over. A draft is always
// being written until it's appended (or, on Today, reviewed with llacer first: see Review.tsx).
// Both can move to the side panel (⤢) or full width. A draft's "Template ▾" copies a template into
// its text, after anything already written. In the editor, ◌ keeps selected words private, and
// the list under it makes a part public again (one marked private by mistake). While locked, an
// entry with private parts says how many are hidden, and unlocking shows them. An entry's project
// reads as text until ✎: while it's edited (not in View) the project can be picked, or filled in
// by typing [[Project]] or #project. A draft's project can always be picked. While an entry is
// edited, its Start and End can be changed (the server refuses an end before the start and keeps
// the earlier times in history); a draft's "Started HH:MM" changes when it began.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, Conflict, type TemplateInfo, type VaultRef, type WorkDraft, type WorkEntry, type WorkProject } from "../api.ts";
import { dayLabel as fullDay } from "../days.ts";
import { Lock } from "../JournalCard.tsx";
import { Markdown } from "../Markdown.tsx";
import { MdEditor, SaveBadge, unwrapPart, useAutosave, type EditMode } from "./Editor.tsx";
import { parseParts } from "../../../src/shared/private-parts.ts";
import { newMention, projectMentions } from "../../../src/shared/project-mentions.ts";
import { VaultDot } from "../Vaults.tsx";
import { DraftReview, reviewMessage } from "./Review.tsx";
import { fillTemplate, TemplatePick, withTemplate } from "./Templates.tsx";

export const hm = (iso?: string) => (iso && iso.length > 10 ? iso.slice(11, 16) : "");
/** A day as the notices name it ("Fri, Dec 18" in the reader's locale). */
export const dayLabel = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

// Times as the date/time inputs show and send them: the stored wall clock, without seconds or
// offset (the server adds its own offset, as it does for new entries).
const pad2 = (n: number) => String(n).padStart(2, "0");
const asInput = (iso: string | undefined, dateOnly: boolean) => (!iso ? "" : dateOnly ? iso.slice(0, 10) : iso.slice(0, 16));
const wallMs = (v: string) => { const [y, mo, d, h = 0, mi = 0] = v.split(/[-T:]/).map(Number); return new Date(y, mo - 1, d, h, mi).getTime(); };
const toWall = (ms: number, dateOnly: boolean) => {
  const t = new Date(ms);
  const day = `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
  return dateOnly ? day : `${day}T${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
};

type TimesPatch = { occurred?: string; end?: string };
type TimesResult = "ok" | "invalid" | "conflict";

/**
 * An entry's Start and End while it's edited. A change saves on blur or Enter. A new start moves
 * the end by as much, so the entry keeps its length; a refused value goes back to the stored one.
 */
function TimesRow({ entry, onSave, moves }: { entry: WorkEntry; onSave(patch: TimesPatch): Promise<TimesResult>; moves?: string }) {
  const startDate = entry.occurred.length === 10;
  const endDate = entry.end ? entry.end.length === 10 : startDate;
  const storedStart = asInput(entry.occurred, startDate);
  const storedEnd = asInput(entry.end, endDate);
  const [start, setStart] = useState(storedStart);
  const [end, setEnd] = useState(storedEnd);
  const [invalid, setInvalid] = useState<"start" | "end" | null>(null);
  useEffect(() => setStart(storedStart), [storedStart]);
  useEffect(() => setEnd(storedEnd), [storedEnd]);

  async function commitStart() {
    if (!start || start === storedStart) { setStart(storedStart); return; } // a start can't be cleared
    const patch: TimesPatch = { occurred: start };
    if (entry.end) patch.end = toWall(wallMs(storedEnd) + wallMs(start) - wallMs(storedStart), endDate);
    const r = await onSave(patch);
    if (r !== "ok") setStart(storedStart);
    setInvalid(r === "invalid" ? "start" : null);
  }
  async function commitEnd() {
    if (end === storedEnd) return;
    const r = await onSave({ end }); // "" clears the end
    if (r !== "ok") setEnd(storedEnd);
    setInvalid(r === "invalid" ? "end" : null);
  }
  const keys = (reset: () => void) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
    if (e.key === "Escape") { e.stopPropagation(); reset(); }
  };
  return (
    <div className="btimes">
      <label className="fine">Start
        <input type={startDate ? "date" : "datetime-local"} value={start} aria-label={`Start of ${entry.title}`} aria-invalid={invalid === "start" || undefined}
          onChange={(e) => { setStart(e.target.value); setInvalid(null); }} onBlur={() => void commitStart()} onKeyDown={keys(() => setStart(storedStart))} />
      </label>
      <label className="fine">End
        <input type={endDate ? "date" : "datetime-local"} value={end} min={endDate ? start.slice(0, 10) : start.length > 10 ? start : undefined} aria-label={`End of ${entry.title}`} aria-invalid={invalid === "end" || undefined}
          onChange={(e) => { setEnd(e.target.value); setInvalid(null); }} onBlur={() => void commitEnd()} onKeyDown={keys(() => setEnd(storedEnd))} />
      </label>
      {moves && <span className="fine">{moves}</span>}
    </div>
  );
}
export const TYPES = ["meeting", "1:1", "standup", "decision", "idea", "learning", "reflection"];

/** The project pill: which project an entry or draft belongs to. */
export function ProjectPill({ value, projects, onChange, disabled, readOnly }: {
  value?: string; projects: WorkProject[]; onChange(slug: string): void; disabled?: boolean;
  /** A plain label (not focusable) instead of the selector: an entry that isn't being edited. */ readOnly?: boolean;
}) {
  const known = projects.some((p) => p.slug === value);
  if (readOnly) {
    const label = value ? (projects.find((p) => p.slug === value)?.title ?? value) : "No project";
    return (
      <span className={`pp ro${value ? "" : " none"}`}>
        <span className="pp-label" title={`Project: ${label}`}>{label}</span>
      </span>
    );
  }
  return (
    <span className={`pp${value ? "" : " none"}`}>
      <select className="ppick" value={value ?? ""} disabled={disabled} aria-label="Project" onChange={(e) => onChange(e.target.value)}>
        <option value="">No project</option>
        {!known && value && <option value={value}>{value}</option>}
        {projects.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}
      </select>
    </span>
  );
}

export function TypePick({ value, onChange }: { value?: string; onChange(t: string): void }) {
  return (
    <select className="btype" value={value ?? ""} aria-label="Entry type" onChange={(e) => onChange(e.target.value)}>
      <option value="">note</option>
      {[...new Set([...TYPES, ...(value ? [value] : [])])].map((t) => <option key={t} value={t}>{t}</option>)}
    </select>
  );
}

const parts = (n: number) => `${n} private part${n === 1 ? "" : "s"}`;
const firstWords = (t: string) => { const w = t.replace(/\s+/g, " ").trim(); return w.length > 48 ? `${w.slice(0, 48).replace(/\s+\S*$/, "")}…` : w; };

/** Under the editor: the text's private parts, each of which can be made public again; locked ones counted. */
function PartsNote({ text, onChange, onUnlock }: { text: string; onChange(t: string): void; onUnlock?: () => void }) {
  const all = parseParts(text);
  if (!all.length) return null;
  const shown = all.filter((p) => p.text !== undefined && p.text.trim());
  const locked = all.length - shown.length;
  return (
    <div className="parts-note" role="group" aria-label="Private parts">
      {shown.map((p) => (
        <div key={p.start}>
          <span className="priv-tag">◌</span> “{firstWords(p.text!)}” <button type="button" className="linkbtn" onClick={() => onChange(unwrapPart(text, p.start))}
            title="Its words stay in the entry, public, no longer encrypted">Make public</button>
        </div>
      ))}
      {locked > 0 && (
        <div>
          <span className="priv-tag">◌</span> {parts(locked)} locked: {locked === 1 ? "its placeholder" : "their placeholders"} (&lt;private id=…/&gt;) {locked === 1 ? "keeps" : "keep"} {locked === 1 ? "it" : "them"}; deleting one deletes the part.
          {onUnlock && <> <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button> to read or make {locked === 1 ? "it" : "them"} public.</>}
        </div>
      )}
    </div>
  );
}

/**
 * What Done or Append made: "Saved. 2 to-dos added from its checklist, 1 reminder.", "Appended. 1
 * reminder added.", or "" when nothing.
 */
export function capturedNotice(verb: "Saved" | "Appended", todos: number, reminders: number): string {
  const t = `${todos} to-do${todos === 1 ? "" : "s"} added from its checklist`;
  const r = `${reminders} reminder${reminders === 1 ? "" : "s"}`;
  if (todos && reminders) return `${verb}. ${t}, ${r}.`;
  if (todos) return `${verb}. ${t}.`;
  if (reminders) return `${verb}. ${r} added.`;
  return "";
}

/** A logged entry: read it, or edit it in place. */
export function EntryCard({ entry, projects, onChanged, onCaptured, onClosed, onDeleted, onDiscuss, tagging, onFocus, focused, dim, startEditing, onUnlock, on, isNew }: {
  entry: WorkEntry; projects: WorkProject[]; onChanged(e: WorkEntry): void;
  /** The day it's listed under (Today): one written that day about another says which, and shows when it was written. */
  on?: string;
  /** A chat just added it (Today). */
  isNew?: boolean;
  /** Done made to-dos from new `- [ ]` items or /remind lines: the view says so and reloads its lists. */
  onCaptured?: (todos: number, reminders: number) => void;
  /**
   * The editor closed (Done). Today drops an entry whose start moved to another day here, not
   * while it's open; with it, the times row says where the entry will go.
   */
  onClosed?: (e: WorkEntry) => void;
  /** Offers to unlock when its private parts are hidden. */ onUnlock?: () => void;
  /** Offers 🗑; called once it's in the trash. */ onDeleted?: () => void;
  /** Offers ⚑ when llacer flagged the entry: talks its flags through. */ onDiscuss?: () => void;
  /**
   * llacer's background review (Today): editing stops it, and closing the editor after saving a
   * change starts it over. Its progress shows on the card.
   */
  tagging?: { start(): Promise<void>; stop(): Promise<void> };
  onFocus?: (mode: "panel" | "full") => void; focused?: boolean; dim?: boolean; startEditing?: boolean;
}) {
  const [editing, setEditing] = useState(!!startEditing);
  const [mode, setMode] = useState<EditMode>("edit");
  const [text, setText] = useState(entry.body ?? "");
  const [notice, setNotice] = useState("");
  const [sure, setSure] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const rev = useRef(entry.rev);
  /** A change was saved since the editor opened (the background review starts over on Done). */
  const changed = useRef(false);
  useEffect(() => { if (!editing) { setText(entry.body ?? ""); rev.current = entry.rev; } }, [entry.body, entry.rev, editing]);
  // Editing stops llacer's review, so it doesn't write to the entry while it changes; its last
  // write may have come first, so the text is saved against the entry as it is now.
  useEffect(() => {
    if (!editing || !tagging || !entry.tagging?.going) return;
    void tagging.stop().then(() => api.work.entry(entry.id)).then((fresh) => {
      rev.current = fresh.rev;
      onChanged(fresh);
    }, () => {});
  }, [editing]);

  const auto = useAutosave(text, async (body) => {
    const next = await api.work.editEntry(entry.id, { body, expected_rev: rev.current });
    rev.current = next.rev;
    changed.current = true;
    onChanged(next);
  }, { enabled: editing && entry.body !== undefined });

  // Typing [[Project]] or #project while editing fills in the project. Only mentions typed since
  // the editor opened count (the text then is the baseline), and the newest one wins.
  const baseline = useRef(text);
  const latest = useRef({ projects, project: entry.project });
  latest.current = { projects, project: entry.project };
  useEffect(() => { if (editing) baseline.current = text; }, [editing]);
  /** The project a newly typed mention names, if it isn't the entry's already (the baseline moves on). */
  function mentioned(): string | undefined {
    if (!editing || entry.body === undefined) return undefined;
    const { projects: known, project } = latest.current;
    const s = newMention(projectMentions(baseline.current, known), projectMentions(text, known));
    baseline.current = text;
    return s && s !== project ? s : undefined;
  }
  useEffect(() => {
    if (!editing || entry.body === undefined) return;
    const t = setTimeout(() => { const s = mentioned(); if (s) void meta({ project: s }); }, 900);
    return () => clearTimeout(t);
  }, [text, editing, entry.body !== undefined]);

  async function meta(patch: { project?: string; type?: string }) {
    // The text is saved first, so the patch's new rev doesn't make the next autosave a conflict.
    if (editing && entry.body !== undefined && !(await auto.flush())) return;
    try {
      const next = await api.work.editEntry(entry.id, patch);
      rev.current = next.rev;
      onChanged(next);
    } catch (err) {
      setNotice((err as Error).message);
    }
  }
  // A start or end change: the text is saved first, so the new rev doesn't make the next autosave a
  // conflict (or this a stale write). The server checks end ≥ start and keeps the earlier version.
  const [timeConflict, setTimeConflict] = useState(false);
  const lastTimes = useRef<TimesPatch | null>(null);
  /** A time save under way: leaving a field by clicking Done starts it, and Done waits for it. */
  const pendingTimes = useRef<Promise<TimesResult> | null>(null);
  /** The entry as the last time save returned it (what Done reports, rather than the props then). */
  const timesSaved = useRef<WorkEntry | null>(null);
  function onTimes(patch: TimesPatch): Promise<TimesResult> {
    const p = saveTimes(patch);
    pendingTimes.current = p;
    void p.finally(() => { if (pendingTimes.current === p) pendingTimes.current = null; });
    return p;
  }
  async function saveTimes(patch: TimesPatch): Promise<TimesResult> {
    if (entry.body !== undefined && !(await auto.flush())) return "conflict";
    try {
      const next = await api.work.editEntry(entry.id, { ...patch, expected_rev: rev.current });
      rev.current = next.rev;
      changed.current = true;
      setNotice("");
      setTimeConflict(false);
      timesSaved.current = next;
      onChanged(next);
      return "ok";
    } catch (err) {
      if (err instanceof Conflict) {
        lastTimes.current = patch;
        setTimeConflict(true);
        return "conflict";
      }
      setNotice((err as Error).message);
      return "invalid";
    }
  }
  /** The day the entry was on when the editor opened: a start on another day moves it on Done. */
  const openedOn = useRef(entry.occurred.slice(0, 10));
  useEffect(() => { if (editing) { openedOn.current = entry.occurred.slice(0, 10); timesSaved.current = null; } }, [editing]);
  const about = on && entry.occurred.slice(0, 10) !== on ? entry.occurred : undefined;
  /** Written on the day it's listed under: it stays there whatever day it's about. */
  const stays = !!on && entry.created?.slice(0, 10) === on;
  const moves = onClosed && !stays && entry.occurred.slice(0, 10) !== openedOn.current ? `Moves to ${dayLabel(entry.occurred)} when you're done.` : undefined;

  async function reload() {
    const fresh = await api.work.entry(entry.id);
    rev.current = fresh.rev;
    setText(fresh.body ?? "");
    baseline.current = fresh.body ?? "";
    auto.reset(fresh.body ?? "");
    setTimeConflict(false);
    onChanged(fresh);
  }
  async function close() {
    if (pendingTimes.current) await pendingTimes.current;
    const s = mentioned();
    if (s) await meta({ project: s });
    if (!(await auto.flush())) return;
    // Done, not autosave, turns new "- [ ]" items and /remind lines into to-dos (a /remind line
    // comes back rewritten into its note, so the entry is taken back from the server).
    if (entry.body !== undefined) {
      try {
        const r = await api.work.captureEntry(entry.id);
        if (r) {
          const next = { ...r.entry, vault: r.entry.vault ?? r.vault ?? entry.vault, tagging: entry.tagging };
          rev.current = next.rev;
          // A /remind rewrite is the text now saved: reopening the editor mustn't save it again.
          auto.reset(next.body ?? "");
          onChanged(next);
          if (r.warnings.length) setNotice(r.warnings.join(" "));
          if (r.todos_created.length || r.reminders_created.length) onCaptured?.(r.todos_created.length, r.reminders_created.length);
        }
      } catch (err) {
        setNotice((err as Error).message);
      }
    }
    setEditing(false);
    setMode("edit");
    if (changed.current && tagging) {
      changed.current = false;
      await tagging.start().catch((err) => setNotice((err as Error).message));
    }
    // The start as last saved: the props may not have caught up with a save Done waited for.
    const saved = timesSaved.current;
    onClosed?.(saved ? { ...entry, occurred: saved.occurred, end: saved.end } : entry);
  }
  async function remove() {
    if (!sure) { setSure(true); return; }
    setDeleting(true);
    try {
      await api.work.deleteEntry(entry.id);
      onDeleted?.();
    } catch (err) {
      setNotice((err as Error).message);
      setDeleting(false);
      setSure(false);
    }
  }

  return (
    <div className={`blk${editing ? " editing" : ""}${dim ? " dim" : ""}${entry.private ? " priv" : ""}`} id={`entry-${entry.id}`}>
      <time dateTime={entry.occurred}>{about ? hm(entry.created) : hm(entry.occurred)}{!about && entry.end && hm(entry.end) !== hm(entry.occurred) && <small>{hm(entry.end)}</small>}</time>
      <div className="body">
        <div className="bhead entry-head">
          <div className="bh-main">
            <VaultDot id={entry.vault} />
            <b className="btitle">{entry.title}</b>
            {isNew && <span className="newtag">new</span>}
            <ProjectPill value={entry.project} projects={projects} onChange={(p) => void meta({ project: p })} readOnly={!(editing && mode !== "view")} />
            <TypePick value={entry.type} onChange={(t) => void meta({ type: t })} />
            {entry.private && <span className="priv-band"><Lock size={11} />Private</span>}
            {!!entry.hidden_parts && !editing && (onUnlock
              ? <button type="button" className="linkbtn bmeta hidden-parts" onClick={onUnlock} title="Parts of this entry are private and hidden while locked. Click to unlock and read them.">◌ {parts(entry.hidden_parts)} · unlock</button>
              : <span className="bmeta hidden-parts priv-tag" title="Parts of this entry are private and hidden while locked">◌ {parts(entry.hidden_parts)} hidden</span>)}
            {entry.tagging?.going && <span className="bmeta tagging" role="status" title="llacer is reviewing it the way it reviews a draft: linking the people, places and topics it mentions (adding new ones), and closing to-dos it says are done. Editing the entry stops it; saving a change starts it over.">llacer is reviewing…</span>}
            {entry.tagging?.error && tagging && (
              <button type="button" className="linkbtn bmeta warn" title={`llacer couldn't review it: ${entry.tagging.error}. Click to try again.`}
                onClick={() => void tagging.start().catch((err) => setNotice((err as Error).message))}>Review didn't run · retry</button>
            )}
            {entry.edited && <span className="bmeta">edited {hm(entry.edited)}</span>}
          </div>
          <div className="bacts">
            {onDiscuss && !!entry.flags?.length && (
              <button type="button" className="bicon bflag" aria-label={`Talk through llacer's ${entry.flags.length === 1 ? "flag" : `${entry.flags.length} flags`} on ${entry.title}`}
                title={`llacer has ${entry.flags.length === 1 ? "a question or suggestion" : `${entry.flags.length} questions or suggestions`}; click to talk them through:\n${entry.flags.map((f) => `• ${f}`).join("\n")}`}
                onClick={onDiscuss}>⚑</button>
            )}
            {editing ? <SaveBadge s={auto.state} /> : (
              <button type="button" className="bicon" title="Edit (or double-click)" aria-label={`Edit ${entry.title}`} onClick={() => setEditing(true)}>✎</button>
            )}
            {onFocus && !focused && <button type="button" className="bicon" title="Open in the side panel" aria-label="Open in the side panel" onClick={() => onFocus("panel")}>⤢</button>}
            {onDeleted && (sure
              ? <button type="button" className="btn-ghost warn bdel" autoFocus disabled={deleting} onClick={() => void remove()} onBlur={() => setSure(false)}
                  onKeyDown={(e) => { if (e.key === "Escape") setSure(false); }}>Delete it?</button>
              : <button type="button" className="bicon" title="Delete (to the trash)" aria-label={`Delete ${entry.title}`} onClick={() => void remove()}>{"\u{1F5D1}︎"}</button>)}
          </div>
        </div>
        {about && <p className="babout" title="Written this day, about another">about {about.length >= 10 ? fullDay(about.slice(0, 10)) : about}</p>}
        {notice && <p className="error">{notice}</p>}
        {(auto.state.state === "conflict" || timeConflict) && (
          <div className="banner err">This entry changed somewhere else. <button type="button" className="linkbtn" onClick={() => void reload()}>Load theirs</button> or <button type="button" className="linkbtn" onClick={() => {
            void api.work.entry(entry.id).then((f) => {
              rev.current = f.rev;
              if (auto.state.state === "conflict") auto.retry();
              if (timeConflict) {
                setTimeConflict(false);
                if (lastTimes.current) void saveTimes(lastTimes.current);
              }
            });
          }}>keep mine</button></div>
        )}
        {editing
          ? <>
              {entry.occurred.length >= 10 && <TimesRow entry={entry} onSave={onTimes} moves={moves} />}
              <MdEditor value={text} onChange={setText} mode={mode} onMode={setMode} label={`Text of ${entry.title}`} autoFocus privateParts={!entry.private}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); void close(); } }} />
              {!entry.private && <PartsNote text={text} onChange={setText} onUnlock={onUnlock} />}
              <div className="bfoot"><span className="fine">Saves as you type. The earlier text and times are kept.</span><span className="spacer" /><button type="button" className="btn-ghost" onClick={() => void close()}>Done</button></div>
            </>
          : <div className="md-wrap" onDoubleClick={() => setEditing(true)}>
              {(entry.body ?? entry.excerpt ?? "").trim() ? <Markdown text={entry.body ?? entry.excerpt ?? ""} /> : <p className="muted">Nothing written.</p>}
            </div>}
      </div>
    </div>
  );
}

/** A draft: written here (or in the side panel) until it's appended to the log. */
/** A draft's first line of text, without Markdown's marks (what it's called when it has no title). */
const firstLine = (body: string) => body.split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean);

/** Reviewing a draft with llacer before it's saved (Today), instead of appending it as written. */
export interface ReviewOptions {
  unlockedNow: boolean; onUnlock(): void; onSignedOut?: () => void;
  /** llacer saved the reviewed entry; the draft is gone. */
  onSaved(entry: VaultRef): void;
}

export function DraftCard({ draft, projects, onChanged, onAppended, onDiscarded, onFocus, panel, fresh, review, templates, onManageTemplates, children }: {
  draft: WorkDraft; projects: WorkProject[]; onChanged(d: WorkDraft): void; onDiscarded(): void;
  /** Appended: the new entry, the to-dos and reminders made from it, and why a /remind line wasn't read. */
  onAppended(e: WorkEntry, todos: number, reminders: number, warnings: string[]): void;
  /** Just started: put the cursor in it. */ fresh?: boolean;
  onFocus?: (mode: "panel" | "full" | "inline") => void; panel?: "panel" | "full";
  /** "Review with llacer" becomes the way to save it ("Append as written" stays, and is tagged in the background). */
  review?: ReviewOptions;
  /** Offers "Template ▾", which copies one into the text. */
  templates?: TemplateInfo[]; onManageTemplates?: () => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState(draft.body);
  const [title, setTitle] = useState(draft.title);
  const [mode, setMode] = useState<EditMode>("edit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  /** The review's first message, when it was started here (not read back from the server). */
  const [seed, setSeed] = useState<string>();
  const rev = useRef(draft.rev);
  const doc = JSON.stringify([title, text]);
  const auto = useAutosave(doc, async () => {
    const next = await api.work.saveDraft(draft.id, { body: text, title, expected_rev: rev.current });
    rev.current = next.rev;
    onChanged(next);
  });

  async function details(patch: { project?: string; type?: string; view?: WorkDraft["view"] }) {
    await auto.flush();
    const next = await api.work.saveDraft(draft.id, { ...patch, expected_rev: rev.current });
    rev.current = next.rev;
    onChanged(next);
  }
  /** Copies a template in (after what's written); its type and project fill in if the draft has none. */
  function addTemplate(t: TemplateInfo) {
    const project = draft.project || t.project;
    setText((cur) => withTemplate(cur, fillTemplate(t.body, project, projects)));
    if (!title.trim() && !text.trim()) setTitle(t.name);
    const patch = { ...(!draft.type && t.type ? { type: t.type } : {}), ...(!draft.project && t.project ? { project: t.project } : {}) };
    if (Object.keys(patch).length) void details(patch).catch((e) => setError((e as Error).message));
  }
  // "Started HH:MM" changes when writing began (the entry's start once appended).
  const [editStart, setEditStart] = useState(false);
  const [startVal, setStartVal] = useState("");
  /** Escape: the start stays as it was (the input's blur doesn't save). */
  const skipStart = useRef(false);
  /** The start being saved (leaving the input by clicking Append starts it; Append waits for it). */
  const pendingStart = useRef<Promise<void> | null>(null);
  const startSaved = () => pendingStart.current ?? Promise.resolve();
  function openStart() {
    skipStart.current = false;
    setStartVal(draft.started.slice(0, 16));
    setEditStart(true);
  }
  async function commitStart() {
    setEditStart(false);
    if (skipStart.current) { skipStart.current = false; return; }
    if (!startVal || startVal === draft.started.slice(0, 16)) return;
    try {
      if (!(await auto.flush())) throw new Error("Save the draft first.");
      const next = await api.work.saveDraft(draft.id, { started: startVal, expected_rev: rev.current });
      rev.current = next.rev;
      setError("");
      onChanged(next);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function append() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await startSaved();
      if (!(await auto.flush())) throw new Error("Save the draft first.");
      const r = await api.work.appendDraft(draft.id);
      onAppended(r.entry, r.todos_created.length, r.reminders_created?.length ?? 0, r.capture_warnings ?? []);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  async function discard() {
    if (!confirm) { setConfirm(true); return; }
    await startSaved();
    if (draft.conversation) await api.archiveConversation(draft.conversation, true).catch(() => {});
    await api.work.discardDraft(draft.id).catch(() => {});
    onDiscarded();
  }
  /** Starts the review: the draft remembers its conversation, and the notes go to llacer. */
  async function startReview() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await startSaved();
      if (!(await auto.flush())) throw new Error("Save the draft first.");
      if (!text.trim() && !title.trim()) throw new Error("Write something first.");
      const conversation = globalThis.crypto?.randomUUID?.() ?? `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      const next = await api.work.saveDraft(draft.id, { conversation, expected_rev: rev.current });
      rev.current = next.rev;
      setSeed(reviewMessage(next, projects));
      onChanged(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** Back to writing: the review's conversation is archived (still in the Assistant's history). */
  async function stopReview() {
    const was = draft.conversation;
    try {
      const next = await api.work.saveDraft(draft.id, { conversation: "" });
      rev.current = next.rev;
      setSeed(undefined);
      onChanged(next);
      if (was) await api.archiveConversation(was, true).catch(() => {});
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const submit = () => void (review ? startReview() : append());

  if (review && draft.conversation) {
    return (
      <div className={`blk draft reviewing${panel ? " in-panel" : ""}`} id={`draft-${draft.id}`}>
        {!panel && <time dateTime={draft.started}>{hm(draft.started)}<small>review</small></time>}
        <div className="body">
          <div className="bhead">
            <VaultDot id={draft.vault} />
            <span className="draftbadge">Reviewing with llacer</span>
            <span className="rv-title">{draft.title || firstLine(draft.body) || "Untitled"}</span>
            <span className="spacer" />
            {onFocus && (panel
              ? <>
                  <button type="button" className="bicon" title={panel === "full" ? "Side panel" : "Full width"} aria-label={panel === "full" ? "Side panel" : "Full width"} onClick={() => onFocus(panel === "full" ? "panel" : "full")}>{panel === "full" ? "⇥" : "⇤"}</button>
                  <button type="button" className="bicon" title="Back into the log" aria-label="Back into the log" onClick={() => onFocus("inline")}>✕</button>
                </>
              : <button type="button" className="bicon" title="Open in the side panel" aria-label="Open in the side panel" onClick={() => onFocus("panel")}>⤢</button>)}
          </div>
          <DraftReview key={draft.conversation} draft={{ ...draft, conversation: draft.conversation }} seed={seed}
            unlockedNow={review.unlockedNow} onUnlock={review.onUnlock} onSignedOut={review.onSignedOut}
            onSaved={review.onSaved} onBack={() => void stopReview()} />
          {error && <p className="error">{error}</p>}
          <div className="bfoot">
            <span className="fine">llacer saves the entry once you approve its draft</span>
            <span className="spacer" />
            <button type="button" className={`btn-ghost${confirm ? " warn" : ""}`} onClick={() => void discard()} onBlur={() => setConfirm(false)}>{confirm ? "Discard for good?" : "Discard"}</button>
            <button type="button" className="btn-ghost" onClick={() => void stopReview()}>Back to editing</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`blk draft${panel ? " in-panel" : ""}`} id={`draft-${draft.id}`}>
      {!panel && <time dateTime={draft.started}>{hm(draft.started)}<small>draft</small></time>}
      <div className="body">
        <div className="bhead">
          <VaultDot id={draft.vault} />
          <span className="draftbadge">Draft</span>
          <ProjectPill value={draft.project} projects={projects} onChange={(p) => void details({ project: p })} />
          <TypePick value={draft.type} onChange={(t) => void details({ type: t })} />
          {templates && templates.length > 0 && <TemplatePick templates={templates} onPick={addTemplate} onManage={onManageTemplates} />}
          <span className="spacer" />
          <SaveBadge s={auto.state} />
          {onFocus && (panel
            ? <>
                <button type="button" className="bicon" title={panel === "full" ? "Side panel" : "Full width"} aria-label={panel === "full" ? "Side panel" : "Full width"} onClick={() => onFocus(panel === "full" ? "panel" : "full")}>{panel === "full" ? "⇥" : "⇤"}</button>
                <button type="button" className="bicon" title="Back into the log" aria-label="Back into the log" onClick={() => onFocus("inline")}>✕</button>
              </>
            : <button type="button" className="bicon" title="Open in the side panel" aria-label="Open in the side panel" onClick={() => onFocus("panel")}>⤢</button>)}
        </div>
        {children}
        <input className="draft-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (or the first line)" aria-label="Draft title" />
        {auto.state.state === "conflict" && (
          <div className="banner err">This draft changed in another tab. <button type="button" className="linkbtn" onClick={() => { void api.work.drafts().then((r) => { const d = r.items.find((x) => x.id === draft.id); if (d) { rev.current = d.rev; setText(d.body); setTitle(d.title); auto.reset(JSON.stringify([d.title, d.body])); onChanged(d); } }); }}>Load theirs</button></div>
        )}
        <MdEditor value={text} onChange={setText} mode={mode} onMode={setMode} label="Draft text" autoFocus={fresh || !!panel} fill={!!panel} minHeight={150} privateParts
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); submit(); } }} />
        <PartsNote text={text} onChange={setText} />
        {error && <p className="error">{error}</p>}
        <div className="bfoot">
          <span className="fine">
            {editStart
              ? <label className="bstart">Start <input type="datetime-local" value={startVal} autoFocus aria-label="Start" onChange={(e) => setStartVal(e.target.value)}
                  onBlur={() => { const p = commitStart(); pendingStart.current = p; void p.finally(() => { if (pendingStart.current === p) pendingStart.current = null; }); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
                    if (e.key === "Escape") { e.preventDefault(); skipStart.current = true; e.currentTarget.blur(); }
                  }} /></label>
              : <button type="button" className="linkbtn" title="Change when this started" aria-label="Change the start time" onClick={openStart}>Started {hm(draft.started)}</button>}
            {" "}· autosaves · Ctrl Enter {review ? "reviews" : "appends"}
          </span>
          <span className="spacer" />
          <button type="button" className={`btn-ghost${confirm ? " warn" : ""}`} onClick={() => void discard()} onBlur={() => setConfirm(false)}>{confirm ? "Discard for good?" : "Discard"}</button>
          {review
            ? <>
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => void append()} title="Save it to the journal now, exactly as written; llacer then reviews it in the background, the way it reviews a draft, flagging (⚑) what it would have asked">Append as written</button>
                <button type="button" className="btn-primary" disabled={busy} onClick={() => void startReview()} title="llacer asks about anything unclear, then drafts the entry for you to approve">{busy ? "Starting…" : "Review with llacer"}</button>
              </>
            : <button type="button" className="btn-primary" disabled={busy} onClick={() => void append()}>{busy ? "Appending…" : "Append to log"}</button>}
        </div>
      </div>
    </div>
  );
}
