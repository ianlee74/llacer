// A project hub: Overview, History and To-dos, then the project's own pages (Goals, a Mermaid
// diagram, a decision log…). Pages are edited in place (Edit, Split, View), can be renamed,
// moved and deleted, and keep their earlier text.
import { useEffect, useRef, useState } from "react";
import { api, type ProjectHub, type ProjectPageDoc, type WorkEntry, type WorkProject } from "../api.ts";
import { Chip, Markdown } from "../Markdown.tsx";
import type { WorkTab } from "../router.ts";
import { MdEditor, SaveBadge, useAutosave, type EditMode } from "./Editor.tsx";
import { EntryCard } from "./Entries.tsx";
import { TodoList } from "./Todos.tsx";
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

export function Hub({ slug, tab, projects, reloadKey, go, onChanged }: {
  slug: string; tab?: WorkTab; projects: WorkProject[]; reloadKey: string;
  go(tab: WorkTab): void; onChanged(): void;
}) {
  const [hub, setHub] = useState<ProjectHub | null>(null);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState(false);
  const { mixed } = useVaults();
  const load = () => api.work.hub(slug).then((h) => { setHub(h); setError(""); }, (e) => setError(e.message));
  useEffect(() => { setHub(null); void load(); }, [slug, reloadKey]);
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
          <div className="spark" aria-label={`Entries per week, the last 26 weeks: ${hub.weeks.map((w) => w.count).join(", ")}`} role="img">
            <svg viewBox="0 0 260 40" preserveAspectRatio="none">
              {hub.weeks.map((w, i) => {
                const h = w.count ? 4 + (w.count / max) * 34 : 1.5;
                return <rect key={w.week} x={i * 10 + 1} width={8} y={40 - h} height={h} rx={2} className={w.count ? "on" : ""}><title>{`Week of ${w.week}: ${w.count}`}</title></rect>;
              })}
            </svg>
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
            <button key={p.slug} type="button" role="tab" aria-selected={pageSlug === p.slug} onClick={() => go({ page: p.slug })}>{p.title}</button>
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
        {current === "overview" && <Overview hub={hub} go={go} />}
        {current === "history" && <History slug={slug} projects={projects} onChanged={onChanged} />}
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
  return (
    <div className="hubsec ov-grid">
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
        <p className="ov-line">{hub.open_todos} open · <button type="button" className="linkbtn" onClick={() => go("todos")}>Open the list</button></p>
      </section>
      {hub.locked && <p className="fine ov-sec wide">◌ Private entries aren't included while locked.</p>}
    </div>
  );
}

function History({ slug, projects, onChanged }: { slug: string; projects: WorkProject[]; onChanged(): void }) {
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [data, setData] = useState<{ items: WorkEntry[]; total: number; types: string[]; locked: boolean } | null>(null);
  const [open, setOpen] = useState<WorkEntry | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => api.work.history(slug, { q, type }).then((d) => live && setData(d), () => {}), q ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [slug, q, type]);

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
      {data && <p className="fine">{data.total} entr{data.total === 1 ? "y" : "ies"}{data.locked ? " · private entries aren't included while locked" : ""}</p>}
      {data?.items.map((e) => (
        <div key={e.id} className={`hitem${open?.id === e.id ? " open" : ""}`}>
          <button type="button" className="hrow" aria-expanded={open?.id === e.id} onClick={() => void expand(e)}>
            <time>{day(e.occurred)}</time>{e.type ? <span className="btype ro">{e.type}</span> : <span />}
            <span className="htitle">{e.title}</span><span className="fine hex">{e.excerpt}</span>
          </button>
          {open?.id === e.id && <div className="log nested"><EntryCard entry={open} projects={projects} onChanged={(n) => { setOpen(n); onChanged(); }} /></div>}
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
