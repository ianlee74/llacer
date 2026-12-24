// Today: the day's journal and what's on your plate. The journal in the middle is every entry
// about that day, work or not, and every one you wrote that day about another (it says which).
// A new entry is made by telling llacer: "Now · What happened, or what's on your mind?" at its end,
// or N, goes to the Assistant's composer, and what a chat saves shows here at once, marked "new"
// until you leave the day (journal.ts). ✎ or a double-click edits an entry in place, and ⤢ moves one into
// the side panel (or full width). An entry whose start is changed to another day stays while it's
// edited and leaves on Done, with a notice that goes there. A draft still open (they're started in
// Projects) can be reviewed with llacer before it's saved, or appended as written: then llacer links
// the people, places and topics it mentions in the background, flagging (⚑) the
// entry when it has questions or suggestions; ⚑ talks them through in the side panel. While locked,
// one row says when the day has private entries, and nothing else about them. On the
// right: the next reminder, the day's plan (meals, vitamins, medications and workouts from Health ›
// Plan, checked off as they're had or done), then every open to-do, personal ones too (llacer's questions only when
// they're pressing): "!!!" (do today) first whatever the date, then by due date (undated last)
// (under headings for overdue, today, this week, next week and eventually), then priority, and within those in your own order (drag ⋮⋮ or Alt ↑/↓;
// a to-do only moves among the ones with its due day and priority). Click one to tell llacer about it, or ✎ to change it. The list scrolls,
// loading more as it nears the end, while "Add a to-do" stays at the panel's foot. "Check in" (or the journal nudge) starts the daily journal conversation with llacer in the side panel,
// beside the journal it writes into. In a narrow column the two are tabs; on a phone they're two pages (`phone`).
// With several vaults read, everything comes from all of them, each item with its vault's dot.
// The ask box sits at the foot of the journal's column, so the right panel runs the full height.
// "By when it happened" shows the day as what happened on it instead of the entries written on it:
// each entry is picked apart into moments (its `moments`, which llacer fills in when it reviews
// one), and the day gathers the moments dated to it whenever they were written ("last night we had
// brats" in the next day's entry is a moment the night before). An entry not picked apart yet
// stands in whole (and with its events dated that day) until llacer picks it apart, on request.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Markdown } from "./Markdown.tsx";
import { api, type DayMoment, type Opening, type Reminder, type TemplateInfo, type TodayResponse, type WorkDraft, type WorkEntry, type WorkProject, type WorkTodo } from "./api.ts";
import { useJournal } from "./journal.ts";
import { Lock } from "./JournalCard.tsx";
import type { Route } from "./router.ts";
import { BackIcon, NextIcon } from "./phone/icons.tsx";
import { PhoneTop } from "./phone/PhoneShell.tsx";
import { PlanToday } from "./PlanToday.tsx";
import { CheckIn, type OpenCheckIn } from "./work/CheckIn.tsx";
import { DraftCard, EntryCard, capturedNotice, dayLabel, type ReviewOptions } from "./work/Entries.tsx";
import { TemplateManager } from "./work/Templates.tsx";
import { NextReminder, PRIORITY_RANK, isEvent, reminderKey, sameDayAndPriority, TodoItems } from "./work/Todos.tsx";

/** The heading a to-do goes under in Today's list: "!!!", overdue, today, this week, next week
 *  (weeks start on Monday), then everything later or undated. */
function dueHeading(t: WorkTodo, today: string): string {
  if (t.priority === "P0") return "!!! Do today";
  const d = t.due?.slice(0, 10);
  if (!d) return "Eventually";
  if (d < today) return "Overdue";
  if (d === today) return "Today";
  const nextMonday = shift(today, 7 - ((new Date(`${today}T12:00:00`).getDay() + 6) % 7));
  if (d < nextMonday) return "This week";
  if (d < shift(nextMonday, 7)) return "Next week";
  return "Eventually";
}
import { discussOpening } from "./work/Review.tsx";

/** A moment's sort key: its wall-clock time, or for a day alone, its part of the day. */
const PART: Record<string, string> = { morning: "08:00", midday: "12:00", noon: "12:00", afternoon: "15:00", evening: "19:00", night: "22:00" };
const momentAt = (m: DayMoment) => (m.at.length > 10 ? m.at.slice(0, 16) : `${m.at}T${PART[m.time_of_day ?? ""] ?? "00:00"}`);
const shortDay = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** One thing that happened, at its time (~ when that's a guess), and the entry that tells of it. */
function MomentRow({ m, date, isNew, onOpen, onUnlock }: { m: DayMoment; date: string; isNew: boolean; onOpen(): void; onUnlock(): void }) {
  const time = m.at.length > 10 ? `${m.approx ? "~" : ""}${m.at.slice(11, 16)}` : m.time_of_day ? m.time_of_day[0].toUpperCase() + m.time_of_day.slice(1) : "—";
  const at = m.entry.created ?? m.entry.occurred;
  const written = at.slice(0, 10) === date ? at.slice(11, 16) : `${shortDay(at)}, ${at.slice(11, 16)}`;
  return (
    <div className={`blk moment${m.from === "entry" ? " whole" : ""}${m.entry.private ? " priv" : ""}`}>
      <time>{time}{m.end && m.end.length > 10 && <small>–{m.end.slice(11, 16)}</small>}</time>
      <div className="body">
        <Markdown text={m.summary} />
        {isNew && <span className="newtag">new</span>}
        <button type="button" className="linkbtn mfrom" onClick={onOpen}>
          {m.from === "entry" ? "The whole entry, not picked apart yet: " : "From "}“{m.entry.title}” · written {written}
        </button>
        {!!m.entry.hidden_parts && (
          <button type="button" className="linkbtn bmeta hidden-parts" onClick={onUnlock} title="Parts of the entry this comes from are private and hidden while locked. Click to unlock.">
            ◌ {m.entry.hidden_parts} private part{m.entry.hidden_parts === 1 ? "" : "s"} · unlock
          </button>
        )}
      </div>
    </div>
  );
}

/** The day has private entries, while locked: that there are some, and nothing about them (not how many, or when). */
function PrivateHere({ onUnlock }: { onUnlock(): void }) {
  return (
    <button type="button" className="priv-here" onClick={onUnlock}>
      <Lock size={15} /><span>Private entries here. <u>Unlock</u> to see them.</span>
    </button>
  );
}

type Pane = "log" | "todos";
/** How the journal shows the day: the entries written on it, or what happened on it. */
type By = "entry" | "happened";
const BY_KEY = "llacer.today.by";
const savedBy = (): By => { try { return localStorage.getItem(BY_KEY) === "happened" ? "happened" : "entry"; } catch { return "entry"; } };
export const localNow = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString();
/** The day in a few words: "Five things so far", "One moment", "Nothing yet". */
const NUMBERS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
const daySoFar = (n: number, what: string, today: boolean, hidden: boolean) =>
  !n && hidden ? "Nothing to show" : n ? `${NUMBERS[n] ?? n} ${what}${n === 1 ? "" : "s"}${today ? " so far" : ""}` : today ? "Nothing yet" : "Nothing here";
const phoneTitle = (date: string) => { const d = new Date(`${date}T12:00:00`); return `${d.toLocaleDateString(undefined, { weekday: "long" })} · ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`; };
const dayTitle = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
/** To-dos fetched at a time: the first page, and each one loaded as the list nears its end. */
const PAGE = 30;
const shift = (date: string, days: number) => { const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + days); return localNow(d).slice(0, 10); };

export function Today({ date: asked, go, reloadKey, onUnlock, unlocked, onSignedOut, onCheckIn, onDiscuss, checkIn, onAssistant, onCloseCheckIn, onTurnDone, onWrite, phone }: {
  date?: string; go(r: Route): void; reloadKey: string; onUnlock(): void;
  /** The private tier is unlocked (a review's private data shows). */
  unlocked: boolean; onSignedOut(): void;
  /** Starts the daily check-in (journal-today), here in the side panel. */
  onCheckIn(): void;
  /** Starts a talk about a flagged entry (its ⚑), in the side panel: the first message, and the panel's heading. */
  onDiscuss(opening: Opening, title: string): void;
  /** The check-in (or a talk about a flagged entry, with its heading) showing in the side panel: its conversation, and its first message when it starts now. */
  checkIn?: OpenCheckIn | null;
  /** Carries the check-in on in the Assistant. */
  onAssistant(id: string): void;
  onCloseCheckIn(): void;
  /** A check-in reply finished (the nudge may be gone). */
  onTurnDone(): void;
  /** Goes to the Assistant's composer: a new entry is told to llacer, about something (a to-do's title) or not. */
  onWrite(about?: string): void;
  /**
   * On a phone (docs/decisions/design-d4-phone.md): the day's journal over the ask bar, and what's on your
   * plate as a page of its own (`show`). There's no side panel: talks go to the Assistant, and what's
   * edited is edited in place. `nudge`: the journal nudge, when there's one.
   */
  phone?: { ask: ReactNode; show?: "todos"; nudge?: ReactNode };
}) {
  const todayDate = localNow().slice(0, 10);
  const date = asked && asked < todayDate ? asked : todayDate;
  const isToday = date === todayDate;
  const goDay = (d: string) => go({ view: "today", date: d === todayDate ? undefined : d });
  const [day, setDay] = useState<TodayResponse | null>(null);
  const [projects, setProjects] = useState<WorkProject[]>([]);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [manage, setManage] = useState(false);
  const [pane, setPane] = useState<Pane>("log");
  const [by, setByState] = useState<By>(savedBy);
  const setBy = (b: By) => {
    setByState(b);
    try { localStorage.setItem(BY_KEY, b); } catch { /* private window */ }
  };
  /** An entry to scroll to once its day shows (a moment's "From …" went there). */
  const seek = useRef<string | null>(null);
  const [focusEntry, setFocusEntry] = useState<{ id: string; mode: "panel" | "full" } | null>(null);
  const [quick, setQuick] = useState("");
  /** The to-do list, as far as it's loaded, and how many there are in all. */
  const [todos, setTodos] = useState<{ items: WorkTodo[]; total: number } | null>(null);
  const shownTodos = useRef(0);
  shownTodos.current = todos?.items.length ?? 0;
  const loadingMore = useRef(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  /** An entry went to another day (its start was changed, or a draft's): the notice offers to go there. */
  const [movedTo, setMovedTo] = useState<{ date: string; text: string } | null>(null);
  useEffect(() => setMovedTo(null), [date]);
  const [now, setNow] = useState(() => localNow().slice(11, 16));

  // A reload keeps as many to-dos as were loaded, so the list doesn't jump back while scrolled.
  const loadTodos = useCallback(() => api.work.todos({ scope: "today", sort: "due", limit: Math.max(PAGE, shownTodos.current) })
    .then((r) => setTodos({ items: r.items, total: r.total }), (e) => setNotice(e.message)), []);
  const loadDay = useCallback(() => Promise.all([
    api.work.today(date, "all").then(setDay, (e) => setNotice(e.message)),
    loadTodos(),
  ]), [date, loadTodos]);
  useEffect(() => { setDay(null); void loadDay(); }, [loadDay, reloadKey]);
  // A chat put something in the journal (or took it out): the day loads again, in place.
  const journal = useJournal();
  const seenVersion = useRef(journal.version);
  useEffect(() => {
    if (seenVersion.current === journal.version) return;
    seenVersion.current = journal.version;
    const t = setTimeout(() => void loadDay(), 150);
    return () => clearTimeout(t);
  }, [journal.version, loadDay]);
  const loadMore = useCallback(async () => {
    if (loadingMore.current || !todos || todos.items.length >= todos.total) return;
    loadingMore.current = true;
    try {
      const r = await api.work.todos({ scope: "today", sort: "due", offset: todos.items.length, limit: PAGE });
      setTodos((cur) => cur && { items: [...cur.items, ...r.items.filter((t) => !cur.items.some((x) => x.id === t.id && x.vault === t.vault))], total: r.total });
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      loadingMore.current = false;
    }
  }, [todos]);
  // The marker at the list's end: in sight (or nearly), the next page loads.
  useEffect(() => {
    const el = moreRef.current;
    if (!el) return;
    const io = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) void loadMore(); }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore, phone?.show]);
  /** A change from the list (an edit, a drag, one done): keeps it in order ("!!!", due day, priority), then as it stands. */
  const setTodoItems = (f: (cur: WorkTodo[]) => WorkTodo[]) => setTodos((cur) => {
    if (!cur) return cur;
    const next = f(cur.items);
    const at = new Map(next.map((t, i) => [t, i]));
    const dueDay = (t: WorkTodo) => t.due?.slice(0, 10) ?? "9999"; // undated last
    const p0 = (t: WorkTodo) => (t.priority === "P0" ? 0 : 1);
    next.sort((a, b) => p0(a) - p0(b) || (a.priority === "P0" && b.priority === "P0" ? 0 : dueDay(a).localeCompare(dueDay(b))) || PRIORITY_RANK(a.priority) - PRIORITY_RANK(b.priority) || at.get(a)! - at.get(b)!);
    return { items: next, total: cur.total + next.length - cur.items.length };
  });
  useEffect(() => {
    void api.work.projects().then((r) => setProjects(r.items), () => {});
    void api.work.templates().then((r) => setTemplates(r.items), () => {});
  }, [reloadKey]);
  useEffect(() => {
    const t = setInterval(() => setNow(localNow().slice(11, 16)), 30_000);
    return () => clearInterval(t);
  }, []);

  // N starts a new entry (when you're not typing somewhere).
  const write = useRef(onWrite);
  write.current = onWrite;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key.toLowerCase() !== "n" || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return;
      if (document.querySelector(".scrim")) return;
      e.preventDefault();
      write.current();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, []);

  const setEntry = (e: WorkEntry) => setDay((cur) => cur && { ...cur, entries: cur.entries.map((x) => (x.id === e.id ? e : x)) });
  // Done on an entry made to-dos from its checklist or /remind lines: say so, and show them.
  const captured = (todos: number, reminders: number) => {
    setNotice(capturedNotice("Saved", todos, reminders));
    void loadDay();
  };
  // Done on an entry whose start is now on another day: it leaves this day (and the side panel),
  // unless it was written this day, which it still was.
  const closedEntry = (e: WorkEntry) => {
    const to = e.occurred.slice(0, 10);
    if (to === date) return;
    if (e.created?.slice(0, 10) === date) { void loadDay(); return; }
    setDay((cur) => cur && { ...cur, entries: cur.entries.filter((x) => x.id !== e.id) });
    setFocusEntry((f) => (f?.id === e.id ? null : f));
    setMovedTo({ date: to, text: `Moved to ${dayLabel(e.occurred)}.` });
  };
  const dropEntry = (id: string) => {
    setDay((cur) => cur && { ...cur, entries: cur.entries.filter((x) => x.id !== id) });
    setNotice("Deleted. It's in the vault's trash (.llacer/trash) if you need it back.");
  };
  // A draft given a project in another vault moved there, with a new id (`moved_from`: its old one).
  const setDraft = (d: WorkDraft) => setDay((cur) => cur && { ...cur, drafts: cur.drafts.map((x) => (x.id === d.id || x.id === d.moved_from ? d : x)) });
  const dropDraft = (id: string) => setDay((cur) => cur && { ...cur, drafts: cur.drafts.filter((x) => x.id !== id) });
  // "Append as written": the entry is saved as it is, then llacer links what it mentions in the background.
  const appended = (draftId: string) => (e: WorkEntry, todos: number, reminders: number, warnings: string[]) => {
    dropDraft(draftId);
    const made = capturedNotice("Appended", todos, reminders);
    const warn = warnings.join(" ");
    const elsewhere = e.occurred.slice(0, 10) !== date; // its start was set to another day
    if (elsewhere) {
      setMovedTo({ date: e.occurred.slice(0, 10), text: `Appended to ${dayLabel(e.occurred)}.` });
      setNotice([made.replace(/^Appended\. /, ""), warn].filter(Boolean).join(" "));
    } else {
      setDay((cur) => cur && { ...cur, entries: [...cur.entries, e].sort((a, b) => a.occurred.localeCompare(b.occurred)) });
      setNotice([made || (warn ? "Appended." : ""), warn].filter(Boolean).join(" "));
    }
    void tagging(e).start().catch((err) => setNotice(`“${e.title}” is saved, but llacer couldn't review it: ${(err as Error).message}`)).finally(() => void loadDay());
  };
  /** llacer's background review of an entry (tagging.ts on the server), for its card. */
  const tagging = (e: WorkEntry) => ({
    start: async () => {
      const r = await api.work.tag(e.id, e.vault);
      setDay((cur) => cur && { ...cur, entries: cur.entries.map((x) => (x.id === e.id ? { ...x, tagging: r.tagging ?? undefined } : x)) });
    },
    stop: async () => {
      await api.work.stopTagging(e.id);
      setDay((cur) => cur && { ...cur, entries: cur.entries.map((x) => (x.id === e.id ? { ...x, tagging: undefined } : x)) });
    },
  });
  // While llacer reviews an entry, the day reloads now and then, to show what it linked and flagged.
  const reviewing = !!day?.entries.some((e) => e.tagging?.going) || !!day?.unsplit?.some((e) => e.tagging?.going);
  useEffect(() => {
    if (!reviewing) return;
    const t = setInterval(() => void loadDay(), 4_000);
    return () => clearInterval(t);
  }, [reviewing, loadDay]);
  // A reviewed draft became an entry: the review leaves, and the day shows what was saved.
  const review = (draftId: string): ReviewOptions => ({
    unlockedNow: unlocked, onUnlock, onSignedOut,
    onSaved: (entry) => {
      dropDraft(draftId);
      setNotice(`Saved “${entry.title ?? "the entry"}” to the journal.`);
      void loadDay();
    },
  });
  async function viewDraft(d: WorkDraft, view: "inline" | "panel" | "full") {
    const next = await api.work.saveDraft(d.id, { view }).catch(() => null);
    if (next) setDraft(next);
  }

  // The side panel: the check-in, a draft that asked for it, or an entry moved there.
  // The check-in is today's; a talk about a flagged entry shows on the entry's day too.
  const showCheckIn = !phone && !!checkIn && (isToday || !!checkIn.title);
  const panelDraft = phone || showCheckIn ? undefined : day?.drafts.find((d) => d.view === "panel" || d.view === "full");
  const panelEntry = !showCheckIn && !panelDraft && focusEntry ? day?.entries.find((e) => e.id === focusEntry.id) : undefined;
  const focusMode = showCheckIn ? "panel" : panelDraft ? (panelDraft.view as "panel" | "full") : panelEntry ? focusEntry!.mode : undefined;
  const about = (t: { title: string }) => onWrite(t.title);
  // Today's own reminders (the list also has overdue ones and ones coming up).
  const dueToday = useMemo(() => day?.reminders.filter((r) => r.due === date) ?? [], [day, date]);
  const nextReminder = dueToday.find((r) => r.time && r.time > now);

  /** A reminder that has fired, or a calendar event that has started: a dashed marker in the log. */
  const firedMarker = (r: Reminder) => (
    <div key={`rem-${reminderKey(r)}`} className={`blk rem${isEvent(r) ? " event" : ""}`}><time>{r.time}</time><div className="body">{isEvent(r) ? "📅" : "⏰"} {r.title}</div></div>
  );
  // The journal: entries, drafts written inline, and reminders that have fired (dashed markers).
  const log = useMemo(() => {
    if (!day) return [];
    const items: { at: string; node: ReactNode }[] = [];
    for (const e of day.entries) {
      items.push({
        at: (e.occurred.slice(0, 10) === date ? e.occurred : e.created ?? e.occurred).slice(11, 16), node: (
          <EntryCard key={e.id} entry={e} on={date} isNew={journal.fresh.has(e.id)} projects={projects} onChanged={setEntry} onCaptured={captured} onClosed={closedEntry} onDeleted={() => dropEntry(e.id)}
            onDiscuss={() => onDiscuss(discussOpening(e), `About “${e.title}”`)} tagging={tagging(e)} focused={panelEntry?.id === e.id} onFocus={phone ? undefined : (mode) => setFocusEntry({ id: e.id, mode })} onUnlock={onUnlock} />
        ),
      });
    }
    if (isToday) {
      for (const r of dueToday.filter((r) => r.time && r.time <= now)) {
        items.push({ at: r.time!, node: firedMarker(r) });
      }
    }
    items.sort((a, b) => a.at.localeCompare(b.at));
    // Drafts are being written now, so they go at the end of today's journal (not an earlier day's).
    if (isToday) {
      for (const d of day.drafts.filter((d) => d !== panelDraft)) {
        items.push({
          at: "~", node: <DraftCard key={d.id} draft={d} projects={projects} review={review(d.id)} onChanged={setDraft}
            templates={phone ? undefined : templates} onManageTemplates={() => setManage(true)} onAppended={appended(d.id)} onDiscarded={() => dropDraft(d.id)} onFocus={phone ? undefined : (v) => void viewDraft(d, v)} />,
        });
      }
    }
    return items;
  }, [day, dueToday, projects, templates, now, isToday, panelDraft, panelEntry?.id, unlocked, onUnlock, journal.fresh, !phone]);

  // What happened that day, and the reminders that have fired, in time order.
  const happened = useMemo(() => {
    if (!day) return [];
    const items: { at: string; node: ReactNode }[] = (day.moments ?? []).map((m, i) => ({
      at: momentAt(m), node: <MomentRow key={`m-${i}`} m={m} date={date} isNew={journal.fresh.has(m.entry.id)} onOpen={() => openEntry(m)} onUnlock={onUnlock} />,
    }));
    if (isToday) {
      for (const r of dueToday.filter((r) => r.time && r.time <= now)) {
        items.push({ at: `${date}T${r.time}`, node: firedMarker(r) });
      }
    }
    return items.sort((a, b) => a.at.localeCompare(b.at)); // stable: moments at one time keep their order
  }, [day, dueToday, now, isToday, date, onUnlock, journal.fresh]);
  /** What a chat added that shows here now ("2 new from your chat"). Leaving the day, they're no longer new. */
  const news = new Set(((by === "entry" ? day?.entries.map((e) => e.id) : day?.moments.map((m) => m.entry.id)) ?? []).filter((id) => journal.fresh.has(id)));
  const showed = useRef(new Set<string>());
  for (const id of news) showed.current.add(id);
  const { shown } = journal;
  useEffect(() => () => { shown([...showed.current]); showed.current.clear(); }, [date, shown]);
  /** A moment's entry, among the entries on the day it's about. */
  function openEntry(m: DayMoment) {
    seek.current = m.entry.id;
    setBy("entry");
    goDay(m.entry.occurred.slice(0, 10));
  }
  useEffect(() => {
    if (!day || by !== "entry" || !seek.current) return;
    const el = document.getElementById(`entry-${seek.current}`);
    if (!el) return;
    seek.current = null;
    requestAnimationFrame(() => el.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [day, by]);
  const unsplit = day?.unsplit ?? [];
  const splitting = unsplit.filter((u) => u.tagging?.going).length;
  const toSplit = unsplit.filter((u) => !u.tagging?.going);
  const splitError = toSplit.find((u) => u.tagging?.error)?.tagging?.error;
  /** llacer picks apart the entries that tell of the day into their moments, in the background. */
  async function pickApart() {
    try {
      await Promise.all(toSplit.map((u) => api.work.tag(u.id, u.vault, "moments")));
    } catch (err) {
      setNotice((err as Error).message);
    }
    void loadDay();
  }
  const entries = (n: number) => `${n} entr${n === 1 ? "y" : "ies"}`;
  /** Entries shown with private parts hidden (while locked). */
  const hiddenIn = by === "happened"
    ? new Set((day?.moments ?? []).filter((m) => m.entry.hidden_parts).map((m) => m.entry.id)).size
    : (day?.entries ?? []).filter((e) => e.hidden_parts).length;

  async function addQuick(e: FormEvent) {
    e.preventDefault();
    if (!quick.trim()) return;
    try {
      await api.work.addTodo({ title: quick, tags: [] });
      setQuick("");
      void loadDay();
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  // To-do reminders not past yet, and timed events still ahead.
  const remindersLeft = dueToday.filter((r) => (isEvent(r) ? !!r.time && r.time > now : !r.time || r.time > now)).length;
  const phoneDay = phoneTitle(date);
  const notices = (notice || movedTo) && (
  <div className="banner err w-notice" role="status">
    {movedTo && <>{movedTo.text} <button type="button" className="linkbtn" onClick={() => { const d = movedTo.date; setMovedTo(null); setNotice(""); goDay(d); }}>Go there</button> </>}
    {notice} <button type="button" className="linkbtn" onClick={() => { setNotice(""); setMovedTo(null); }}>Dismiss</button>
  </div>
);
  const ways = (
    <div className="seg" role="group" aria-label="Show the day">
      <button type="button" aria-pressed={by === "entry"} onClick={() => setBy("entry")} title="The entries about this day, and the ones written on it">By entry</button>
      <button type="button" aria-pressed={by === "happened"} onClick={() => setBy("happened")} title="What happened this day, picked out of the entries that tell of it, whenever they were written">By when it happened</button>
    </div>
  );
  const journalRows = (
    <>
      {!day && <div className="skel" />}
      {day?.has_private && <PrivateHere onUnlock={onUnlock} />}
      {day?.locked && hiddenIn > 0 && <div className="banner lock">◌ {entries(hiddenIn)} here {hiddenIn === 1 ? "has" : "have"} private parts hidden. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>}
      {by === "entry" && day && !day.has_private && log.length === 0 && <p className="muted log-empty">{isToday ? "Nothing in the journal yet today." : "Nothing in the journal that day."}</p>}
      {by === "entry" && log.map((i) => i.node)}
      {by === "happened" && day && (splitting > 0 || toSplit.length > 0) && (
        <div className="banner split" role="status">
          {splitting > 0
            ? `◔ llacer is picking apart ${entries(splitting)} into what happened when…`
            : `${entries(toSplit.length)} that may tell of this day ${toSplit.length === 1 ? "isn't" : "aren't"} picked apart yet, so ${toSplit.length === 1 ? "it shows" : "they show"} whole.`}
          {splitError && <span className="fine"> Last try: {splitError}.</span>}
          {toSplit.length > 0 && <button type="button" className="linkbtn" onClick={() => void pickApart()}>{splitting > 0 ? `Pick apart ${toSplit.length} more` : "Pick apart with llacer"}</button>}
        </div>
      )}
      {by === "happened" && day && !day.has_private && happened.length === 0 && <p className="muted log-empty">{isToday ? "Nothing's happened yet today, as far as the journal says." : "Nothing in the journal tells of that day."}</p>}
      {by === "happened" && happened.map((i) => i.node)}
    </>
  );
  const plate = (
    <>
      {isToday && (
        <section className="tsec rems">
          <div className="tsec-h"><span className="section-label">Reminder</span><span className="fine">next</span></div>
          {day && <NextReminder items={day.reminders} now={now} date={day.date} onJournal={about} />}
        </section>
      )}
      <PlanToday date={date} now={now} isToday={isToday} reloadKey={reloadKey} go={phone ? undefined : go} onUnlock={onUnlock} onError={setNotice} />
      <section className="tsec todos">
        <div className="tsec-h"><span className="section-label">To do</span><span className="fine">{todos?.total ?? ""}</span></div>
        <div className="tlist">
          {todos && <TodoItems items={todos.items} setItems={setTodoItems} group={sameDayAndPriority} heading={(t) => dueHeading(t, todayDate)} collapseKey="llacer.today.collapsed" projects={projects} onError={setNotice} onJournal={about} onReviewed={() => void loadDay()} />}
          {todos && todos.total === 0 && <p className="muted small">Nothing to do.</p>}
          {todos && todos.items.length < todos.total && <div ref={moreRef} className="muted small tmore">Loading more…</div>}
        </div>
        <form onSubmit={addQuick}>
          <input className="quickadd" value={quick} onChange={(e) => setQuick(e.target.value)} aria-label="Add a to-do" placeholder="Add a to-do" />
        </form>
      </section>
    </>
  );
  const soFar = day ? daySoFar(by === "happened" ? day.moments.length : day.entries.length, by === "happened" ? "moment" : "thing", isToday, day.has_private) : "\u00a0";

  if (phone?.show === "todos") {
    return (
      <>
        <PhoneTop label={phoneDay} title="Plan and to-dos" back={{ view: "today", date: asked }} />
        {notices}
        <div className="phone-tile phone-plate">{plate}</div>
      </>
    );
  }
  if (phone) {
    const yesterday = date === shift(todayDate, -1);
    const next = nextReminder ?? dueToday.find((r) => !r.time);
    return (
      <>
        <PhoneTop label={phoneDay} title={isToday ? "Today" : yesterday ? "Yesterday" : new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long" })}>
          <button type="button" className="bar-btn" aria-label="Previous day" onClick={() => goDay(shift(date, -1))}><BackIcon /></button>
          <button type="button" className="bar-btn" aria-label="Next day" onClick={() => goDay(shift(date, 1))} disabled={isToday}><NextIcon /></button>
        </PhoneTop>
        {notices}
        <div className="phone-seg">{ways}</div>
        <div className="phone-tile phone-journal">
          <div className="pj-head">
            <span className="fine">{soFar}{news.size > 0 && <span className="from-chat" role="status"> · {news.size} new from your chat</span>}</span>
            {isToday && (phone.nudge || <button type="button" className="linkbtn" onClick={onCheckIn}>✎ Check in</button>)}
          </div>
          <div className="log" aria-live="polite">{journalRows}</div>
        </div>
        <button type="button" className="phone-strip" onClick={() => go({ view: "today", date: asked, show: "todos" })}>
          <span>{isToday && next ? <><b>{next.time ?? "Today"}</b> {next.title}</> : "Plan and to-dos"}</span>
          <span className="fine">{todos ? `${todos.total} to do` : ""}</span><NextIcon />
        </button>
        {phone.ask}
      </>
    );
  }
  return (
    <div className="work-view today-view">
      {notices}
      <div className="wgrid" data-pane={pane} data-focus={focusMode}>
        <header className="whead">
          <div className="date">
            <div className="day-nav">
              <button type="button" className="iconbtn" aria-label="Previous day" onClick={() => goDay(shift(date, -1))}>‹</button>
              <span className="eyeline">{dayTitle(date)}{day && isToday ? ` · ${remindersLeft} reminder${remindersLeft === 1 ? "" : "s"} left` : ""}</span>
              <button type="button" className="iconbtn" aria-label="Next day" onClick={() => goDay(shift(date, 1))} disabled={isToday}>›</button>
              {!isToday && <button type="button" className="pill-btn" onClick={() => goDay(todayDate)}>Today</button>}
            </div>
            <h1>{soFar}</h1>
          </div>
          {ways}
          {news.size > 0 && <p className="from-chat" role="status">{news.size} new from your chat</p>}
          {isToday && (
            <button type="button" className="pill-btn checkin" onClick={onCheckIn} disabled={showCheckIn} title="Talk through your day with llacer; it writes the entry">
              ✎ Check in with llacer
            </button>
          )}
        </header>
        <div className="wtabs" role="tablist" aria-label="Today">
          {(["log", "todos"] as const).map((p) => (
            <button key={p} type="button" role="tab" aria-selected={pane === p} onClick={() => setPane(p)}>{p === "log" ? "Journal" : "To-dos"}</button>
          ))}
        </div>
        <div className="wcenter">
          <div className="logwrap">
            <div className="log" aria-live="polite">
              {journalRows}
              {isToday && (
                <button type="button" className="nowrow" onClick={() => onWrite()}><span className="now">Now</span><span>What happened, or what's on your mind?</span><span className="kbd">N</span></button>
              )}
            </div>
          </div>
        </div>

        <aside className="wtoday" aria-label="Reminder, plan and to-dos">
          {plate}
        </aside>

        {focusMode && (
          <section className="wfocus" aria-label="Side panel">
            {isToday && day && (
              <div className="fnext">Next: {nextReminder ? <b>{nextReminder.time} {nextReminder.title}</b> : "no more reminders today"}</div>
            )}
            {showCheckIn && (
              <CheckIn key={checkIn!.id} id={checkIn!.id} seed={checkIn!.seed} title={checkIn!.title} opening={checkIn!.opening} fresh={checkIn!.fresh} unlockedNow={unlocked} onUnlock={onUnlock} onSignedOut={onSignedOut}
                onTurnDone={() => { onTurnDone(); void loadDay(); }} onAssistant={() => onAssistant(checkIn!.id)} onClose={onCloseCheckIn} />
            )}
            {panelDraft && (
              <DraftCard key={panelDraft.id} draft={panelDraft} projects={projects} panel={panelDraft.view as "panel" | "full"} review={review(panelDraft.id)} onChanged={setDraft}
                templates={templates} onManageTemplates={() => setManage(true)}
                onAppended={appended(panelDraft.id)} onDiscarded={() => dropDraft(panelDraft.id)} onFocus={(v) => void viewDraft(panelDraft, v)} />
            )}
            {panelEntry && (
              <div className="focus-entry">
                <div className="fhead">
                  <span className="ttl">{panelEntry.title}</span>
                  <button type="button" className="bicon" aria-label={focusEntry!.mode === "full" ? "Side panel" : "Full width"} onClick={() => setFocusEntry({ id: panelEntry.id, mode: focusEntry!.mode === "full" ? "panel" : "full" })}>{focusEntry!.mode === "full" ? "⇥" : "⇤"}</button>
                  <button type="button" className="bicon" aria-label="Close the side panel" onClick={() => setFocusEntry(null)}>✕</button>
                </div>
                <div className="log nested"><EntryCard key={panelEntry.id} entry={panelEntry} on={date} projects={projects} onChanged={setEntry} onCaptured={captured} onClosed={closedEntry} onDeleted={() => dropEntry(panelEntry.id)} tagging={tagging(panelEntry)} startEditing focused onUnlock={onUnlock} /></div>
              </div>
            )}
          </section>
        )}
      </div>
      {manage && <TemplateManager projects={projects} onClose={() => setManage(false)} onSaved={() => void api.work.templates().then((r) => setTemplates(r.items), () => {})} />}
    </div>
  );
}
