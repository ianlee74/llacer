// A project's Overview: its goal, what it's about, decisions, recent entries, people and to-dos. The
// hub (Hub.tsx) shows it, and a phone's read view (phone/Projects.tsx).
import type { ProjectHub, WorkEntry } from "../api.ts";
import { Chip, Markdown } from "../Markdown.tsx";
import type { WorkTab } from "../router.ts";
import { dueLabel, prioLabel } from "./Todos.tsx";

export const day = (iso?: string) => (iso ? iso.slice(0, 10) : "");
export const initials = (t: string) => t.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

export function Overview({ hub, go, history = true }: {
  hub: ProjectHub; go(tab: WorkTab): void;
  /** There's a History to go to (not on a phone). */
  history?: boolean;
}) {
  const line = (e: WorkEntry) => (
    <li key={e.id}><time>{day(e.occurred).slice(5)}</time><span><Chip target={{ kind: "entry", id: e.id }} label={e.title} />{e.excerpt && <span className="fine"> {e.excerpt}</span>}</span></li>
  );
  const goal = hub.goal;
  return (
    <div className="hubsec ov-grid">
      {goal && (
        <section className="ov-sec wide">
          <h4 className="section-label">Goal</h4>
          <Markdown text={goal.text} />
          {goal.source === "page" && goal.page && (
            <button type="button" className="linkbtn" onClick={() => go({ page: goal.page! })}>{goal.truncated ? "Read the rest" : "Open Goals"}</button>
          )}
        </section>
      )}
      <section className="ov-sec wide">
        <h4 className="section-label">About</h4>
        {hub.summary.trim() ? <Markdown text={hub.summary} /> : <p className="muted">No summary yet. Ask llacer to write one, or add a Goals page.</p>}
      </section>
      <section className="ov-sec">
        <h4 className="section-label">Decisions</h4>
        {hub.decisions.length ? <ul className="declist">{hub.decisions.map(line)}</ul> : <p className="muted">No decision entries yet (type: decision).</p>}
      </section>
      <section className="ov-sec">
        <h4 className="section-label">Recent</h4>
        {hub.recent.length ? <ul className="declist">{hub.recent.map(line)}</ul> : <p className="muted">Nothing filed under this project yet.</p>}
        {history && hub.entries > hub.recent.length && <button type="button" className="linkbtn" onClick={() => go("history")}>All {hub.entries} entries</button>}
      </section>
      <section className="ov-sec">
        <h4 className="section-label">People</h4>
        {hub.people.length ? <div className="chips">{hub.people.map((p) => <Chip key={p.slug} target={{ kind: "topic", id: p.slug }} label={<>{p.title} <span className="cnt">{p.count}</span></>} />)}</div> : <p className="muted">No one yet.</p>}
      </section>
      <section className="ov-sec">
        <h4 className="section-label">Related</h4>
        {hub.related.length ? <div className="chips">{hub.related.map((r) => <Chip key={r.slug} target={{ kind: "topic", id: r.slug }} label={r.title} />)}</div> : <p className="muted">Nothing yet.</p>}
      </section>
      <section className="ov-sec">
        <h4 className="section-label">To-dos</h4>
        {!hub.todos
          // An older llacer (another vault) sends only the count.
          ? <p className="ov-line">{hub.open_todos} open · <button type="button" className="linkbtn" onClick={() => go("todos")}>Open the list</button></p>
          : <>
            {hub.todos.length
              ? <ul className="ov-todos">{hub.todos.map((t) => (
                <li key={t.id}>
                  <button type="button" className="ov-todo" onClick={() => go("todos")}>
                    {t.todo_type === "question"
                      ? <span className="qmark" title="A question llacer has for you">?</span>
                      : <span className={`prio ro ${t.priority ?? "none"}`} title={t.priority === "P0" ? "Do today" : t.priority ? `Priority ${t.priority}` : "No priority"}>{prioLabel(t.priority)}</span>}
                    <span className="ov-todo-t">{t.title}</span>
                    {t.due && <span className="fine ov-todo-due">{dueLabel(t.due)}</span>}
                  </button>
                </li>
              ))}</ul>
              : <p className="muted">No open to-dos.</p>}
            <button type="button" className="linkbtn" onClick={() => go("todos")}>{hub.open_todos > hub.todos.length ? `All ${hub.open_todos} open to-dos` : "Open the list"}</button>
          </>}
      </section>
      {hub.locked && <p className="fine ov-sec wide">◌ Private entries aren't included while locked.</p>}
    </div>
  );
}
