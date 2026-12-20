// A project hub: Overview, History and To-dos, then the project's own pages (Goals, a Mermaid
// diagram, a decision log…). Pages are edited in place (Edit, Split, View), can be renamed,
// moved and deleted, and keep their earlier text.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api, type ProjectHub, type ProjectPageDoc, type WorkEntry, type WorkProject } from "../api.ts";
import { Chip, Markdown } from "../Markdown.tsx";
import type { WorkTab } from "../router.ts";
import { MdEditor, SaveBadge, useAutosave, type EditMode } from "./Editor.tsx";
import { EntryCard, capturedNotice } from "./Entries.tsx";
import { TodoList, dueLabel, prioLabel } from "./Todos.tsx";
import { VaultNames, useVaults } from "../Vaults.tsx";

const day = (iso?: string) => (iso ? iso.slice(0, 10) : "");
const initials = (t: string) => t.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const PAGE_KINDS = [
  { title: "Goals", body: "## Goals\n\n- \n\n## Not doing\n\n- \n" },
  { title: "Diagram", body: "```mermaid\nflowchart LR\n  A[Start] --> B[Next step]\n```\n" },
  { title: "Decision log", body: "| Date | Decision | Why |\n|---|---|---|\n| | | |\n" },
  { title: "Risks", body: "| Risk | Likelihood | Plan |\n|---|---|---|\n| | | |\n" },
  { title: "Links", body: "- \n" },
  { title: "Blank page", body: "" },
];

export function Hub({ slug, tab, week, projects, reloadKey, go, onChanged }: {
  slug: string; tab?: WorkTab; projects: WorkProject[]; reloadKey: string;
  /** History's week (its Monday), picked on the sparkline. */
  week?: string;
  go(tab: WorkTab, week?: string): void; onChanged(): void;
}) {
  const [hub, setHub] = useState<ProjectHub | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState(false);
  // Dragging a page tab: which one, and where it would land.
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ slug: string; side: "before" | "after" } | null>(null);
  const dragged = useRef(false);
  const { mixed } = useVaults();
  const load = () => api.work.hub(slug).then((h) => { setHub(h); setError(""); }, (e) => setError(e.message));
  useEffect(() => { setHub(null); setNotice(""); void load(); }, [slug, reloadKey]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 8000);
    return () => clearTimeout(t);
  }, [notice]);
  // On a narrow screen the tabs scroll: keep the open one in view.
  const tabKey = typeof tab === "object" ? tab.page : tab;
  useEffect(() => {
    document.querySelector(".hubtabs [aria-selected='true']")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tabKey, hub?.pages.length]);

  if (error) return <p className="error hubsec">{error}</p>;
  if (!hub) return <div className="hubsec"><div className="skel" /></div>;
  const current = tab ?? "overview";
  const pageSlug = typeof current === "object" ? current.page : null;
  const max = Math.max(1, ...hub.weeks.map((w) => w.count));

  async function addPage(kind: (typeof PAGE_KINDS)[number]) {
    setMenu(false);
    const title = kind.title === "Blank page" ? "Untitled" : kind.title;
    const p = await api.work.newPage(slug, title, kind.body);
    await load();
    go({ page: p.slug });
  }

  /** Saves a new page order: the tabs move at once, and go back (with a notice) if it fails. */
  async function orderPages(order: string[], focus?: string) {
    if (!hub) return;
    const before = hub.pages;
    if (order.join("/") === before.map((p) => p.slug).join("/")) return;
    const bySlug = new Map(before.map((p) => [p.slug, p]));
    const refocus = () => focus && requestAnimationFrame(() => document.querySelector<HTMLElement>(`.hubtabs [data-page="${CSS.escape(focus)}"]`)?.focus());
    setHub({ ...hub, pages: order.map((s) => bySlug.get(s)!) });
    setNotice("");
    refocus();
    try {
      await api.work.orderPages(slug, order);
      void load();
    } catch (err) {
      setHub((h) => h && { ...h, pages: before });
      setNotice(`Couldn't save the page order: ${(err as Error).message}`);
      refocus();
    }
  }

  const pageSlugs = hub.pages.map((p) => p.slug);
  function endDrag() {
    setDragging(null);
    setDrop(null);
    setTimeout(() => { dragged.current = false; }, 50); // the click that may follow a drag isn't a click
  }
  function dropOn(target: string, side: "before" | "after") {
    if (!dragging || dragging === target) return;
    const order = pageSlugs.filter((s) => s !== dragging);
    order.splice(order.indexOf(target) + (side === "after" ? 1 : 0), 0, dragging);
    void orderPages(order);
  }
  function moveKey(e: KeyboardEvent, page: string) {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const i = pageSlugs.indexOf(page), j = i + (e.key === "ArrowLeft" ? -1 : 1);
    if (j < 0 || j >= pageSlugs.length) return;
    const order = [...pageSlugs];
    [order[i], order[j]] = [order[j], order[i]];
    void orderPages(order, page);
  }

  return (
    <div className="hub" data-tab={typeof current === "string" ? current : "page"}>
      <div className="hub-head">
        <div className="ph-top">
          <span className="mono-badge" aria-hidden="true">{initials(hub.title)}</span>
          <div className="ph-title">
            <h3>{hub.title}</h3>
            <div className="ph-meta">{[hub.status, hub.started && `started ${day(hub.started)}`, hub.last && `last entry ${day(hub.last)}`].filter(Boolean).join(" · ")}
              {mixed && hub.vault && <> · In <VaultNames ids={[hub.vault]} /></>}</div>
          </div>
        </div>
        <div className="ph-stats">
          <span><b>{hub.entries}</b> entries</span><span><b>{hub.decisions.length}</b> decisions</span>
          <span><b>{hub.open_todos}</b> open to-dos</span><span><b>{hub.pages.length}</b> pages</span>
        </div>
        {current === "overview" && (
          <div className="spark" role="group" aria-label="Entries per week, the last 26 weeks. Pick a week to see its entries.">
            <div className="spark-bars">
              {hub.weeks.map((w) => {
                const h = w.count ? 10 + (w.count / max) * 85 : 4; // % of the column
                const name = w.count ? `Week of ${w.week}: ${w.count} entr${w.count === 1 ? "y" : "ies"}. Show them in History` : `Week of ${w.week}: no entries`;
                return (
                  <button key={w.week} type="button" className={`spark-bar${w.count ? " on" : ""}`} disabled={!w.count} aria-label={name} title={name}
                    onClick={() => go("history", w.week)}><span style={{ height: `${h}%` }} /></button>
                );
              })}
            </div>
            <div className="spark-axis"><span>{hub.weeks[0]?.week}</span><span>this week</span></div>
          </div>
        )}
      </div>
      <div className="hubtabs-wrap">
        <div className="hubtabs" role="tablist" aria-label="Project sections">
          {(["overview", "history", "todos"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={current === t} onClick={() => go(t)}>
              {t === "overview" ? "Overview" : t === "history" ? "History" : <>To-dos <span className="mono">{hub.open_todos}</span></>}
            </button>
          ))}
          {hub.pages.map((p) => (
            <button key={p.slug} type="button" role="tab" aria-selected={pageSlug === p.slug} data-page={p.slug} title="Drag, or Alt ← / → to move" draggable
              className={[dragging === p.slug && "dragging", drop?.slug === p.slug && `drop-${drop.side}`].filter(Boolean).join(" ") || undefined}
              onClick={() => { if (!dragged.current) go({ page: p.slug }); }}
              onKeyDown={(e) => moveKey(e, p.slug)}
              onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", p.slug); dragged.current = true; setDragging(p.slug); }}
              onDragOver={(e) => {
                if (!dragging || dragging === p.slug) { if (drop) setDrop(null); return; }
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const r = e.currentTarget.getBoundingClientRect();
                const side = e.clientX < r.left + r.width / 2 ? "before" : "after";
                if (drop?.slug !== p.slug || drop.side !== side) setDrop({ slug: p.slug, side });
              }}
              onDragLeave={() => { if (drop?.slug === p.slug) setDrop(null); }}
              onDrop={(e) => {
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                dropOn(p.slug, e.clientX < r.left + r.width / 2 ? "before" : "after");
                endDrag();
              }}
              onDragEnd={endDrag}>{p.title}</button>
          ))}
        </div>
        <div className="addpage-wrap">
          <button type="button" className="addpage" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>+ Page</button>
          {menu && (
            <div className="menu" role="menu">
              {PAGE_KINDS.map((k) => <button key={k.title} type="button" role="menuitem" className="mi" onClick={() => void addPage(k)}>{k.title}</button>)}
            </div>
          )}
        </div>
      </div>
      <div className="hub-body">
        {notice && <p className="error hub-notice" role="alert">{notice}</p>}
        {current === "overview" && <Overview hub={hub} go={go} />}
        {current === "history" && <History slug={slug} week={week} projects={projects} onChanged={onChanged} onNotice={setNotice} onClearWeek={() => go("history")} />}
        {current === "todos" && <div className="hubsec"><TodoList project={slug} projects={projects} reloadKey={reloadKey} /></div>}
        {pageSlug && <PageView key={pageSlug} project={slug} page={pageSlug} pages={hub.pages.map((p) => p.slug)}
          onChanged={() => void load()} onDeleted={() => { void load(); go("overview"); }} />}
      </div>
    </div>
  );
}

function Overview({ hub, go }: { hub: ProjectHub; go(tab: WorkTab): void }) {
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
        {hub.entries > hub.recent.length && <button type="button" className="linkbtn" onClick={() => go("history")}>All {hub.entries} entries</button>}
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

function History({ slug, week, projects, onChanged, onNotice, onClearWeek }: {
  slug: string; week?: string; projects: WorkProject[]; onChanged(): void; onClearWeek(): void;
  /** Done on an entry made to-dos: the hub's notice says so. */ onNotice(text: string): void;
}) {
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  // `asked`: the week the list was asked for (an older llacer leaves `week` out of its reply).
  const [data, setData] = useState<{ items: WorkEntry[]; total: number; types: string[]; week?: string; asked?: string; locked: boolean } | null>(null);
  const [open, setOpen] = useState<WorkEntry | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => api.work.history(slug, { q, type, week }).then((d) => live && setData({ ...d, asked: week }), () => {}), q ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [slug, q, type, week]);

  async function expand(e: WorkEntry) {
    setOpen(open?.id === e.id ? null : await api.work.entry(e.id));
  }
  return (
    <div className="hubsec">
      <div className="hist-controls">
        <input className="fin" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search this project's entries" aria-label="Search entries" />
        <div className="chips" role="group" aria-label="Type">
          <button type="button" className="chip" aria-pressed={!type} onClick={() => setType("")}>All</button>
          {data?.types.map((t) => <button key={t} type="button" className="chip" aria-pressed={type === t} onClick={() => setType(type === t ? "" : t)}>{t}</button>)}
        </div>
      </div>
      {week && (
        <div className="chips hist-week">
          <button type="button" className="chip" aria-pressed="true" aria-label="Show all weeks" onClick={onClearWeek}>
            Week of {(data?.asked === week && data.week) || week} · Show all <span aria-hidden="true">✕</span>
          </button>
        </div>
      )}
      {week && data?.asked === week && !data.week && <p className="fine">This vault's llacer is too old to filter by week.</p>}
      {data && <p className="fine">{data.total} entr{data.total === 1 ? "y" : "ies"}{data.locked ? " · private entries aren't included while locked" : ""}</p>}
      {data?.items.map((e) => (
        <div key={e.id} className={`hitem${open?.id === e.id ? " open" : ""}`}>
          <button type="button" className="hrow" aria-expanded={open?.id === e.id} onClick={() => void expand(e)}>
            <time>{day(e.occurred)}</time>{e.type ? <span className="btype ro">{e.type}</span> : <span />}
            <span className="htitle">{e.title}</span><span className="fine hex">{e.excerpt}</span>
          </button>
          {open?.id === e.id && <div className="log nested"><EntryCard entry={open} projects={projects} onChanged={(n) => { setOpen(n); onChanged(); }}
            onCaptured={(todos, reminders) => { onNotice(capturedNotice("Saved", todos, reminders)); onChanged(); }} /></div>}
        </div>
      ))}
    </div>
  );
}

function PageView({ project, page, pages, onChanged, onDeleted }: { project: string; page: string; pages: string[]; onChanged(): void; onDeleted(): void }) {
  const [doc, setDoc] = useState<ProjectPageDoc | null>(null);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<EditMode>("view");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const rev = useRef<string | undefined>(undefined);
  useEffect(() => {
    api.work.page(project, page).then((d) => { setDoc(d); setText(d.body); setTitle(d.title); rev.current = d.rev; auto.reset(JSON.stringify([d.title, d.body])); }, (e) => setError(e.message));
  }, [project, page]);
  const auto = useAutosave(JSON.stringify([title, text]), async () => {
    const next = await api.work.savePage(project, page, { title, body: text, expected_rev: rev.current });
    rev.current = next.rev;
    if (next.title !== doc?.title) onChanged();
    setDoc(next);
  }, { enabled: !!doc });

  async function move(dir: -1 | 1) {
    const i = pages.indexOf(page), j = i + dir;
    if (j < 0 || j >= pages.length) return;
    const next = [...pages];
    [next[i], next[j]] = [next[j], next[i]];
    await api.work.orderPages(project, next);
    onChanged();
  }
  async function remove() {
    if (!confirm) { setConfirm(true); return; }
    await api.work.deletePage(project, page);
    onDeleted();
  }

  if (error) return <p className="error hubsec">{error}</p>;
  if (!doc) return <div className="hubsec"><div className="skel" /></div>;
  const editing = mode !== "view";
  return (
    <div className="notes">
      <div className="page-bar">
        {editing
          ? <input className="page-title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Page title" />
          : <h4 className="page-title ro">{title}</h4>}
        <SaveBadge s={auto.state} />
        <span className="spacer" />
        {editing && (
          <span className="page-acts">
            <button type="button" className="bicon" title="Move page left" aria-label="Move page left" disabled={pages.indexOf(page) === 0} onClick={() => void move(-1)}>←</button>
            <button type="button" className="bicon" title="Move page right" aria-label="Move page right" disabled={pages.indexOf(page) === pages.length - 1} onClick={() => void move(1)}>→</button>
            <button type="button" className={`btn-ghost${confirm ? " warn" : ""}`} onBlur={() => setConfirm(false)} onClick={() => void remove()}>{confirm ? "Delete for good?" : "Delete page"}</button>
          </span>
        )}
      </div>
      {auto.state.state === "conflict" && <div className="banner err">This page changed somewhere else. <button type="button" className="linkbtn" onClick={() => location.reload()}>Reload</button></div>}
      <MdEditor value={text} onChange={setText} mode={mode} onMode={setMode} label={`${title} text`} fill />
    </div>
  );
}
