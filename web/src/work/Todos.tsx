// To-dos in the Projects view: today's panel (reminders with a NOW line, and the work to-dos that
// matter today) and a project's full list. Click a to-do to open it: change its title, notes, due
// date and time, priority or project, mark it done, delete it, or move it. Click a priority to
// pick another from its menu; drag ⋮⋮ or press Alt ↑/↓ to set your own order. Where the view
// offers it (Today), clicking a to-do starts a journal entry about it and ✎ opens it instead.
// A new to-do is looked over by llacer once, in the background: it fills in the due date, project
// and priority its words give and tidies the title, and a red ⚑ says it has questions, which are
// in the to-do's notes. Open it, fix what you can and Save, and the ⚑ goes. Opening it while
// llacer is still looking stops that.
import { Fragment, useEffect, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import { api, PRIORITIES, type Priority, type Reminder, type WorkProject, type WorkTodo } from "../api.ts";
import { VaultDot } from "../Vaults.tsx";

// The priority menu's choices, in order.
const PRIO_CHOICES: { p: Priority | "none"; label: string }[] = [
  { p: "P0", label: "Do today" }, { p: "P1", label: "High" }, { p: "P2", label: "Medium" }, { p: "P3", label: "Low" }, { p: "none", label: "No priority" },
];
/** How a priority reads: P0 is "!!!" (do today). */
export const prioLabel = (p?: Priority) => (p === "P0" ? "!!!" : p ?? "–");
export const dueLabel = (due?: string) => {
  if (!due) return "";
  const d = due.slice(0, 10), today = new Date().toISOString().slice(0, 10);
  const t = due.length > 10 ? ` ${due.slice(11, 16)}` : "";
  return d < today ? `overdue · ${d}` : d === today ? `today${t}` : `${d.slice(5)}${t}`;
};

type Drag = { onDragStart(e: DragEvent): void; onDragOver(e: DragEvent): void; onDrop(e: DragEvent): void; onDragEnd(): void; onKey(e: KeyboardEvent): void };
type Patch = Parameters<typeof api.work.patchTodo>[1];

export function TodoRow({ t, projects, onChange, drag, gutter, onMove, onJournal, onReviewed, showProject = true }: {
  t: WorkTodo; projects: WorkProject[]; onChange(next: WorkTodo | null): void; showProject?: boolean;
  drag?: Drag;
  /** Without `drag`, keeps the grip's space (so it lines up with rows that have one). */
  gutter?: boolean;
  /** Clicking the to-do starts a journal entry about it; ✎ opens it instead. */
  onJournal?(t: WorkTodo): void;
  /** Moves it up (-1) or down (1) in the list; absent when the list can't be reordered. */
  onMove?(dir: -1 | 1): void;
  /** llacer finished looking it over (its due date or project may have changed, so the list may want reloading). */
  onReviewed?(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  // While llacer looks a new to-do over, check back now and then, and show what it changed once it's done.
  const reviewing = !!t.review?.going;
  useEffect(() => {
    if (!reviewing) return;
    const timer = setInterval(() => {
      api.work.todo(t.id).then((next) => {
        if (next.review?.going) return;
        clearInterval(timer);
        onChange(next.status === "open" ? next : null);
        onReviewed?.();
      }, () => {});
    }, 3_000);
    return () => clearInterval(timer);
  }, [reviewing, t.id]);
  async function patch(p: Patch) {
    setBusy(true);
    try {
      const next = await api.work.patchTodo(t.id, p);
      onChange(next.status === "open" ? next : null);
    } finally {
      setBusy(false);
    }
  }
  const project = showProject && t.project ? projects.find((p) => p.slug === t.project)?.title ?? t.project : "";
  const toggle = () => setOpen((o) => !o);
  const label = <>
    <span><VaultDot id={t.vault} />{t.title}</span>
    {(project || t.due) && <span className="src">{[project, dueLabel(t.due)].filter(Boolean).join(" · ")}</span>}
    {reviewing && <span className="src reviewing" role="status" title="llacer is filling in its due date, project and priority from what it says, and tidying the title. Opening it stops that.">llacer is looking it over…</span>}
    {t.review?.error && <span className="src warn" title={t.review.error}>llacer couldn't look it over</span>}
  </>;
  const flags = t.flags ?? [];
  return (
    <div className={`todo-wrap${open ? " open" : ""}`}>
      <div className={`todo${t.todo_type === "question" ? " q" : ""}${drag || gutter ? " has-grip" : ""}`} draggable={!!drag && !open} onDragStart={drag?.onDragStart} onDragOver={drag?.onDragOver} onDrop={drag?.onDrop} onDragEnd={drag?.onDragEnd}>
        {drag && <button type="button" className="grip" aria-label={`Move "${t.title}" (Alt ↑ / ↓)`} title="Drag, or Alt ↑ / ↓" onKeyDown={drag.onKey}>⋮⋮</button>}
        {!drag && gutter && <span aria-hidden="true" />}
        {t.todo_type === "question"
          ? <span className="qmark" title="A question llacer has for you" aria-hidden="true">?</span>
          : <input type="checkbox" aria-label={`Done: ${t.title}`} disabled={busy} onChange={() => void patch({ status: "done" })} />}
        {onJournal
          ? <button type="button" className="todo-main" title="Write a journal entry about this" onClick={() => onJournal(t)}>{label}</button>
          : <button type="button" className="todo-main" aria-expanded={open} title={open ? "Close" : "Open this to-do"} onClick={toggle}>{label}</button>}
        <span className="todo-acts">
          {flags.length > 0 && (
            <button type="button" className="bicon tflag" aria-expanded={open} aria-label={`llacer has ${flags.length === 1 ? "a question" : `${flags.length} questions`} about "${t.title}"; open it to fix`}
              title={`llacer has ${flags.length === 1 ? "a question" : `${flags.length} questions`} (they're in its notes). Open it, fix what you can and Save:\n${flags.map((f) => `• ${f}`).join("\n")}`}
              onClick={() => setOpen(true)}>⚑</button>
          )}
          {onJournal && <button type="button" className="bicon jot" aria-expanded={open} title={open ? "Close" : "Edit this to-do"} aria-label={`Edit "${t.title}"`} onClick={toggle}>✎</button>}
          <PrioMenu value={t.priority} disabled={busy} onPick={(priority) => void patch({ priority })} />
        </span>
      </div>
      {open && <TodoEditor t={t} projects={projects} onMove={onMove} onClose={() => setOpen(false)}
        onChange={(next) => onChange(next && next.status === "open" ? next : null)} />}
    </div>
  );
}

/** A to-do's priority chip; clicking it opens a menu of the priorities to pick from. */
function PrioMenu({ value, disabled, onPick }: { value?: Priority; disabled: boolean; onPick(p: Priority | "none"): void }) {
  const [open, setOpen] = useState<false | "down" | "up">(false);
  const wrap = useRef<HTMLSpanElement>(null);
  // Opens upward when the list it's in (or the window) hasn't room for it below.
  function toggle() {
    if (open) return setOpen(false);
    let bottom = window.innerHeight;
    for (let el = wrap.current?.parentElement; el; el = el.parentElement) {
      if (/(auto|scroll|hidden)/.test(getComputedStyle(el).overflowY)) { bottom = Math.min(bottom, el.getBoundingClientRect().bottom); break; }
    }
    setOpen((wrap.current?.getBoundingClientRect().bottom ?? 0) + 200 > bottom ? "up" : "down");
  }
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const current = value ?? "none";
  return (
    <span className="prio-wrap" ref={wrap}>
      <button type="button" className={`prio ${current}`} disabled={disabled} aria-haspopup="menu" aria-expanded={!!open}
        title={value === "P0" ? "Do today. Click to change the priority" : "Priority: click to change"} aria-label={`Priority ${value === "P0" ? "do today" : value ?? "none"}; change`}
        onClick={toggle}>{prioLabel(value)}</button>
      {open && (
        <span className={`menu prio-menu ${open}`} role="menu">
          {PRIO_CHOICES.map((c) => (
            <button key={c.p} type="button" role="menuitemradio" aria-checked={c.p === current} className={`mi${c.p === current ? " on" : ""}`}
              onClick={() => { setOpen(false); if (c.p !== current) onPick(c.p); }}>
              <span className={`prio ${c.p}`}>{prioLabel(c.p === "none" ? undefined : c.p)}</span>{c.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** A to-do's fields as the editor shows them. */
function fields(t: WorkTodo) {
  const date = /^\d{4}-\d{2}-\d{2}/.test(t.due ?? "") ? t.due!.slice(0, 10) : "";
  return { title: t.title, notes: t.notes ?? "", date, time: date && (t.due?.length ?? 0) > 10 ? t.due!.slice(11, 16) : "", priority: (t.priority ?? "") as Priority | "", project: t.project ?? "" };
}

/** One to-do, opened: everything about it you can change. */
function TodoEditor({ t, projects, onChange, onClose, onMove }: {
  t: WorkTodo; projects: WorkProject[]; onChange(next: WorkTodo | null): void; onClose(): void; onMove?(dir: -1 | 1): void;
}) {
  // The to-do as saved, fetched when it opens: Save sends only what you changed from it.
  const [base, setBase] = useState(t);
  const { date: dueDate, time: dueTime } = fields(base);
  const [form, setForm] = useState(() => fields(t));
  const [notes, setNotes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Opening it stops llacer's look over a new one (so that won't write over your changes); what it changed already shows here.
    const stopped = t.review?.going ? api.work.stopReview(t.id).catch(() => undefined) : Promise.resolve();
    void stopped.then(() => api.work.todo(t.id)).then((full) => {
      const was = fields(t), now = fields(full);
      setBase(full);
      setNotes(full.notes ?? "");
      // What you haven't changed yet shows as it's saved now.
      setForm((f) => {
        const keep = <K extends keyof typeof f>(k: K) => (f[k] === was[k] ? now[k] : f[k]);
        return { title: keep("title"), notes: keep("notes"), date: keep("date"), time: keep("time"), priority: keep("priority"), project: keep("project") };
      });
    }, (e) => setError(e.message));
    first.current?.focus();
  }, [t.id]);

  const due = form.date ? `${form.date}${form.time ? `T${form.time}` : ""}` : "";
  const changes = (): Patch => {
    const p: Patch = {};
    if (form.title.trim() && form.title.trim() !== base.title) p.title = form.title.trim();
    if (notes !== null && form.notes !== notes) p.notes = form.notes;
    // A due date the date picker can't show (just a month, say) stays as it is unless you set one.
    if ((dueDate || !base.due) && due !== (dueDate ? `${dueDate}${dueTime ? `T${dueTime}` : ""}` : "")) p.due = due || null;
    if (!dueDate && base.due && due) p.due = due;
    if (form.priority !== (base.priority ?? "")) p.priority = form.priority || "none";
    if (form.project !== (base.project ?? "")) p.project = form.project;
    // Saving it is dealing with llacer's questions: the ⚑ goes.
    if (base.flags?.length) p.flags = [];
    return p;
  };
  const flags = base.flags ?? [];
  async function run(p: Patch) {
    setBusy(true);
    setError("");
    try {
      const next = await api.work.patchTodo(t.id, p);
      onClose();
      onChange(next);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  function save(e?: FormEvent) {
    e?.preventDefault();
    const p = changes();
    if (Object.keys(p).length) void run(p);
    else onClose();
  }
  async function remove() {
    setBusy(true);
    try {
      await api.work.deleteTodo(t.id);
      onClose();
      onChange(null);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save();
  };

  return (
    <form className="todo-ed" onSubmit={save} onKeyDown={key} aria-label={`Edit "${t.title}"`}>
      <input ref={first} className="fin" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} aria-label="Title" required />
      {flags.length > 0 && (
        <p className="te-flags" role="note"><span aria-hidden="true">⚑</span> llacer has {flags.length === 1 ? "a question" : `${flags.length} questions`} about this, in the notes.
          Fix what you can and Save; that clears the flag.</p>
      )}
      <textarea className="fin" rows={flags.length ? 6 : 3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })}
        placeholder={notes === null ? "Loading notes…" : "Notes (Markdown)"} aria-label="Notes" disabled={notes === null} />
      <div className="te-row">
        <label className="fl">Due<input className="fin" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value, time: e.target.value ? form.time : "" })} /></label>
        <label className="fl">Time<input className="fin" type="time" value={form.time} disabled={!form.date} onChange={(e) => setForm({ ...form, time: e.target.value })} /></label>
      </div>
      {!dueDate && base.due && !form.date && <p className="fine">Due {base.due}. Pick a date to change it.</p>}
      {form.date && <button type="button" className="linkbtn te-clear" onClick={() => setForm({ ...form, date: "", time: "" })}>No due date</button>}
      <div className="te-row">
        <label className="fl">Priority
          <select className="fin" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as Priority | "" })}>
            <option value="">None</option>
            {PRIORITIES.map((p) => <option key={p} value={p}>{p === "P0" ? "!!! Do today" : p}</option>)}
          </select>
        </label>
        <label className="fl">Project
          <select className="fin" value={form.project} onChange={(e) => setForm({ ...form, project: e.target.value })}>
            <option value="">None (general work)</option>
            {projects.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}
          </select>
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="te-bar">
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run({ ...changes(), status: "done" })}>✓ {t.todo_type === "question" ? "Answered" : "Done"}</button>
        {confirmDelete
          ? <span className="te-confirm">Delete? <button type="button" className="btn-ghost danger" disabled={busy} onClick={() => void remove()}>Delete</button><button type="button" className="linkbtn" onClick={() => setConfirmDelete(false)}>Keep</button></span>
          : <button type="button" className="btn-ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>Delete</button>}
        {onMove && <>
          <button type="button" className="bicon" aria-label="Move up" title="Move up" onClick={() => onMove(-1)}>↑</button>
          <button type="button" className="bicon" aria-label="Move down" title="Move down" onClick={() => onMove(1)}>↓</button>
        </>}
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={busy}>Save</button>
      </div>
    </form>
  );
}

/** "!!!" (P0) first, then P1, no priority last. */
export const PRIORITY_RANK = (p?: Priority) => (p ? PRIORITIES.indexOf(p) : PRIORITIES.length);

/** Which of Today's to-dos can trade places: the same due day (or none), priority and vault; every "!!!" one together, whatever its date. */
export const sameDayAndPriority = (t: WorkTodo) => t.priority === "P0" ? `${t.vault ?? ""}|P0` : `${t.vault ?? ""}|${t.due?.slice(0, 10) ?? ""}|${t.priority ?? ""}`;

/**
 * To-dos you can put in your own order: drag ⋮⋮, Alt ↑/↓ on it, or ↑/↓ in an opened one.
 * `keep` says whether a changed item still belongs here (not if it moved to another project).
 * With `group`, a to-do only trades places with others in its group (the rest of your order stays put):
 * while one is dragged, the rest of the list dims and only its group takes it. `heading` puts a
 * heading above a to-do whose heading differs from the one before it; click a heading to collapse
 * its to-dos (it then says how many it hides), and again to show them. With `collapseKey`, which
 * headings are collapsed is remembered in this browser.
 */
export function TodoItems({ items, setItems, projects, showProject = true, reorder = true, group, heading, collapseKey, keep, onError, onJournal, onReviewed }: {
  items: WorkTodo[]; setItems(next: (cur: WorkTodo[]) => WorkTodo[]): void; projects: WorkProject[];
  showProject?: boolean; reorder?: boolean; group?(t: WorkTodo): string; heading?(t: WorkTodo): string; keep?(t: WorkTodo): boolean; onError(message: string): void;
  /** Where (in localStorage) to remember the collapsed headings. */
  collapseKey?: string;
  onJournal?(t: WorkTodo): void;
  /** llacer finished looking a new one over: reload, to put it where its due date or project now says. */
  onReviewed?(): void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    if (!collapseKey) return new Set();
    try { return new Set(JSON.parse(localStorage.getItem(collapseKey) ?? "[]") as string[]); } catch { return new Set(); }
  });
  function fold(h: string) {
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (!next.delete(h)) next.add(h);
      if (collapseKey) try { localStorage.setItem(collapseKey, JSON.stringify([...next])); } catch { /* not remembered */ }
      return next;
    });
  }
  const counts = new Map<string, number>();
  if (heading) for (const t of items) counts.set(heading(t), (counts.get(heading(t)) ?? 0) + 1);
  const groupOf = (id: string) => { const t = items.find((x) => x.id === id); return t && group ? group(t) : ""; };
  const sizes = new Map<string, number>();
  if (group) for (const t of items) sizes.set(group(t), (sizes.get(group(t)) ?? 0) + 1);
  async function order(ids: string[], moved: string) {
    setItems((cur) => ids.flatMap((id) => cur.filter((t) => t.id === id)));
    // In groups, only that group's new order is saved, in place.
    const g = groupOf(moved);
    const save = group ? ids.filter((id) => groupOf(id) === g) : ids;
    await api.work.orderTodos(save, !!group).catch((e) => onError(e.message));
  }
  function move(id: string, dir: -1 | 1) {
    const ids = items.map((t) => t.id);
    const i = ids.indexOf(id), j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length || groupOf(ids[j]) !== groupOf(id)) return Promise.resolve();
    [ids[i], ids[j]] = [ids[j], ids[i]];
    return order(ids, id);
  }
  function drop(target: string) {
    const from = dragging;
    setDragging(null);
    setOver(null);
    if (!from || from === target || groupOf(from) !== groupOf(target)) return;
    const ids = items.map((t) => t.id);
    const down = ids.indexOf(from) < ids.indexOf(target);
    ids.splice(ids.indexOf(from), 1);
    ids.splice(ids.indexOf(target) + (down ? 1 : 0), 0, from);
    void order(ids, from);
  }
  function key(id: string, e: KeyboardEvent) {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    void move(id, e.key === "ArrowUp" ? -1 : 1).then(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-todo="${id}"] .grip`)?.focus()));
  }
  return (
    <>
      {items.map((t, i) => {
        const can = reorder && (!group || (sizes.get(group(t)) ?? 0) > 1);
        const h = heading?.(t);
        const shut = !!h && collapsed.has(h);
        const off = !!dragging && !!group && groupOf(dragging) !== groupOf(t.id);
        const cls = [dragging === t.id && "dragging", off && "off", over === t.id && dragging !== t.id && "over"].filter(Boolean).join(" ");
        return (
          <Fragment key={t.id}>
          {h && (i === 0 || h !== heading!(items[i - 1])) && (
            <button type="button" className={`todo-h${shut ? " shut" : ""}`} aria-expanded={!shut} title={shut ? "Show these" : "Collapse these"} onClick={() => fold(h)}>
              <span className="todo-h-caret" aria-hidden="true">{shut ? "▸" : "▾"}</span>{h}
              {shut && <span className="todo-h-n">{counts.get(h)} hidden</span>}
            </button>
          )}
          {!shut && <div data-todo={t.id} className={cls}>
            <TodoRow t={t} projects={projects} showProject={showProject} onJournal={onJournal} onReviewed={onReviewed} gutter={reorder}
              onChange={(next) => setItems((cur) => (next && (!keep || keep(next)) ? cur.map((x) => (x.id === t.id ? next : x)) : cur.filter((x) => x.id !== t.id)))}
              onMove={can ? (dir) => void move(t.id, dir) : undefined}
              drag={can ? {
                onDragStart: (e) => { setDragging(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); },
                // Only a place in its own group takes it.
                onDragOver: (e) => {
                  if (dragging && groupOf(dragging) !== groupOf(t.id)) { e.dataTransfer.dropEffect = "none"; return; }
                  e.preventDefault();
                  if (over !== t.id) setOver(t.id);
                },
                onDrop: (e) => { e.preventDefault(); drop(t.id); },
                onDragEnd: () => { setDragging(null); setOver(null); },
                onKey: (e) => key(t.id, e),
              } : undefined} />
          </div>}
          </Fragment>
        );
      })}
    </>
  );
}

/** A project's to-dos: your order (drag or Alt ↑/↓), or sorted by priority or due date. */
export function TodoList({ project, projects, reloadKey }: { project: string; projects: WorkProject[]; reloadKey: string }) {
  const [items, setItems] = useState<WorkTodo[] | null>(null);
  const [sort, setSort] = useState<"order" | "priority" | "due">("order");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const load = () => api.work.todos({ project, sort }).then((r) => setItems(r.items), (e) => setError(e.message));
  useEffect(() => { void load(); }, [project, sort, reloadKey]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      await api.work.addTodo({ title, project });
      setTitle("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="todo-list">
      <div className="list-tools">
        <label className="fine">Sort <select value={sort} onChange={(e) => setSort(e.target.value as any)}>
          <option value="order">Your order</option><option value="priority">Priority</option><option value="due">Due date</option>
        </select></label>
        <span className="fine">{items ? `${items.length} open` : ""}</span>
      </div>
      {error && <p className="error">{error}</p>}
      {items?.length === 0 && <p className="muted">Nothing open for this project.</p>}
      {items && <TodoItems items={items} setItems={(f) => setItems((cur) => cur && f(cur))} projects={projects} showProject={false}
        reorder={sort === "order"} keep={(t) => t.project === project} onError={setError} onReviewed={() => void load()} />}
      <form onSubmit={add}><input className="quickadd" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a to-do to this project" aria-label="New to-do" /></form>
    </div>
  );
}

/** A calendar event, not a to-do (kind absent: a to-do, from an older llacer). */
export const isEvent = (r: Reminder) => r.kind === "event";
/** A reminder's React key: its id, or (from an older llacer) its to-do's. */
export const reminderKey = (r: Reminder) => r.id ?? `todo:${r.todo}`;

/** Reminders today, with a NOW line between what's past and what's coming. */
const shortDay = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, opts);

/**
 * Reminders for `date` (the day shown): overdue ones first, then that day's (all day, then by
 * time around a NOW line), then the ones coming up.
 */
export function Reminders({ items, now, date }: { items: Reminder[]; now: string; date: string }) {
  if (!items.length) return <p className="muted small">No reminders today.</p>;
  const overdue = items.filter((r) => r.due < date), on = items.filter((r) => r.due === date), later = items.filter((r) => r.due > date);
  const timed = on.filter((r) => r.time), allDay = on.filter((r) => !r.time);
  const past = timed.filter((r) => r.time! <= now), next = timed.filter((r) => r.time! > now);
  // A calendar event: 📅, its time span and location; no vault (it's the server's calendar's).
  const row = (r: Reminder, when: string, cls = "") => isEvent(r)
    ? <div key={reminderKey(r)} className={`rem event ${cls}`}><time>{r.end && r.due === date && when === r.time ? `${r.time}–${r.end}` : when}</time><span>📅 {r.title}{r.location && <small className="muted"> · {r.location}</small>}</span></div>
    : <div key={reminderKey(r)} className={`rem ${cls}`}><time>{when}</time><span><VaultDot id={r.vault} />{r.title}</span></div>;
  return (
    <div>
      {overdue.length > 0 && <div className="rem-h overdue">Overdue</div>}
      {overdue.map((r) => row(r, shortDay(r.due, { month: "short", day: "numeric" }), "overdue"))}
      {allDay.map((r) => row(r, "today"))}
      {past.map((r) => row(r, r.time!, "past"))}
      <div className="nowline">NOW {now}</div>
      {next.map((r) => row(r, r.time!))}
      {later.length > 0 && <div className="rem-h">Coming up</div>}
      {later.map((r) => row(r, `${shortDay(r.due, { weekday: "short" })}${r.time ? ` ${r.time}` : ""}`))}
    </div>
  );
}

/**
 * Today's one reminder: the next to-do or calendar event coming up (later today, then today's
 * all-day ones, then the days ahead). The to-do list below has the rest. Clicking it starts a
 * journal entry about it (an event's too, titled after it).
 */
export function NextReminder({ items, now, date, onJournal }: { items: Reminder[]; now: string; date: string; onJournal?(r: Reminder): void }) {
  const on = items.filter((r) => r.due === date);
  const next = on.find((r) => r.time && r.time > now) ?? on.find((r) => !r.time) ?? items.find((r) => r.due > date);
  if (!next) return <p className="muted small">Nothing coming up.</p>;
  const when = next.due === date ? next.time ?? "today" : `${shortDay(next.due, { weekday: "short" })}${next.time ? ` ${next.time}` : ""}`;
  const label = isEvent(next) ? <>📅 {next.title}</> : <><VaultDot id={next.vault} />{next.title}</>;
  return (
    <div className={`rem next${isEvent(next) ? " event" : ""}`}>
      <time>{when}</time>
      {onJournal
        ? <button type="button" className="todo-main" title="Write a journal entry about this" onClick={() => onJournal(next)}><span>{label}</span></button>
        : <span>{label}</span>}
    </div>
  );
}
