// To-dos in the Work view: today's panel (reminders with a NOW line, and what matters today) and
// a project's full list. Click a priority to cycle P1, P2, P3 or none; drag ⋮⋮ or press Alt ↑/↓
// to set your own order.
import { useEffect, useState, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import { api, type Priority, type Reminder, type WorkProject, type WorkTodo } from "../api.ts";

const NEXT: Record<string, Priority | "none"> = { none: "P1", P1: "P2", P2: "P3", P3: "none" };
const dueLabel = (due?: string) => {
  if (!due) return "";
  const d = due.slice(0, 10), today = new Date().toISOString().slice(0, 10);
  const t = due.length > 10 ? ` ${due.slice(11, 16)}` : "";
  return d < today ? `overdue · ${d}` : d === today ? `today${t}` : `${d.slice(5)}${t}`;
};

export function TodoRow({ t, projects, onChange, drag, showProject = true }: {
  t: WorkTodo; projects: WorkProject[]; onChange(next: WorkTodo | null): void; showProject?: boolean;
  drag?: { onDragStart(e: DragEvent): void; onDragOver(e: DragEvent): void; onDrop(e: DragEvent): void; onKey(e: KeyboardEvent): void };
}) {
  const [busy, setBusy] = useState(false);
  async function patch(p: { priority?: string; status?: string; due?: string | null }) {
    setBusy(true);
    try {
      const next = await api.work.patchTodo(t.id, p);
      onChange(next.status === "open" ? next : null);
    } finally {
      setBusy(false);
    }
  }
  const project = showProject && t.project ? projects.find((p) => p.slug === t.project)?.title ?? t.project : "";
  return (
    <div className={`todo${t.todo_type === "question" ? " q" : ""}`} draggable={!!drag} onDragStart={drag?.onDragStart} onDragOver={drag?.onDragOver} onDrop={drag?.onDrop}>
      {drag && <button type="button" className="grip" aria-label={`Move "${t.title}" (Alt ↑ / ↓)`} title="Drag, or Alt ↑ / ↓" onKeyDown={drag.onKey}>⋮⋮</button>}
      {t.todo_type === "question"
        ? <span className="qmark" title="A question llacer has for you" aria-hidden="true">?</span>
        : <input type="checkbox" aria-label={`Done: ${t.title}`} disabled={busy} onChange={() => void patch({ status: "done" })} />}
      <span className="todo-main">
        <span>{t.title}</span>
        {(project || t.due) && <span className="src">{[project, dueLabel(t.due)].filter(Boolean).join(" · ")}</span>}
      </span>
      <button type="button" className={`prio ${t.priority ?? "none"}`} disabled={busy} title="Priority: click to change" aria-label={`Priority ${t.priority ?? "none"}; change`}
        onClick={() => void patch({ priority: NEXT[t.priority ?? "none"] })}>{t.priority ?? "–"}</button>
    </div>
  );
}

/** A project's to-dos: your order (drag or Alt ↑/↓), or sorted by priority or due date. */
export function TodoList({ project, projects, reloadKey }: { project: string; projects: WorkProject[]; reloadKey: string }) {
  const [items, setItems] = useState<WorkTodo[] | null>(null);
  const [sort, setSort] = useState<"order" | "priority" | "due">("order");
  const [dragging, setDragging] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const load = () => api.work.todos({ project, sort }).then((r) => setItems(r.items), (e) => setError(e.message));
  useEffect(() => { void load(); }, [project, sort, reloadKey]);

  async function move(ids: string[]) {
    setItems((cur) => cur && ids.map((id) => cur.find((t) => t.id === id)!));
    await api.work.orderTodos(ids).catch((e) => setError(e.message));
  }
  function drop(target: string) {
    if (!items || !dragging || dragging === target) return;
    const ids = items.map((t) => t.id).filter((id) => id !== dragging);
    ids.splice(ids.indexOf(target), 0, dragging);
    setDragging(null);
    void move(ids);
  }
  function key(id: string, e: KeyboardEvent) {
    if (!items || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const ids = items.map((t) => t.id);
    const i = ids.indexOf(id), j = i + (e.key === "ArrowUp" ? -1 : 1);
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void move(ids).then(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-todo="${id}"] .grip`)?.focus()));
  }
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
      {items?.map((t) => (
        <div key={t.id} data-todo={t.id} className={dragging === t.id ? "dragging" : ""}>
          <TodoRow t={t} projects={projects} showProject={false}
            onChange={(next) => setItems((cur) => cur && (next ? cur.map((x) => (x.id === t.id ? next : x)) : cur.filter((x) => x.id !== t.id)))}
            drag={sort === "order" ? {
              onDragStart: (e) => { setDragging(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); },
              onDragOver: (e) => { e.preventDefault(); },
              onDrop: (e) => { e.preventDefault(); drop(t.id); },
              onKey: (e) => key(t.id, e),
            } : undefined} />
        </div>
      ))}
      <form onSubmit={add}><input className="quickadd" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a to-do to this project" aria-label="New to-do" /></form>
    </div>
  );
}

/** Reminders today, with a NOW line between what's past and what's coming. */
export function Reminders({ items, now }: { items: Reminder[]; now: string }) {
  if (!items.length) return <p className="muted small">No reminders today.</p>;
  const timed = items.filter((r) => r.time), allDay = items.filter((r) => !r.time);
  const past = timed.filter((r) => r.time! <= now), next = timed.filter((r) => r.time! > now);
  const row = (r: Reminder, cls = "") => <div key={r.todo} className={`rem ${cls}`}><time>{r.time ?? "today"}</time><span>{r.title}</span></div>;
  return (
    <div>
      {allDay.map((r) => row(r))}
      {past.map((r) => row(r, "past"))}
      <div className="nowline">NOW {now}</div>
      {next.map((r) => row(r))}
    </div>
  );
}
