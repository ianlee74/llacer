// Projects on a phone, to look things up: the list, then a project's overview, its pages to read, and
// its to-dos. Pages are written, and History browsed, on the desktop app. "+ Write an entry" tells the
// Assistant about the project, which files the entry under it.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type ProjectHub, type ProjectPageDoc, type WorkProject } from "../api.ts";
import { Markdown } from "../Markdown.tsx";
import type { Route, WorkTab } from "../router.ts";
import { plural } from "../trace.ts";
import { useVaults, VaultDot } from "../Vaults.tsx";
import { day, initials, Overview } from "../work/Overview.tsx";
import { TodoList } from "../work/Todos.tsx";
import { PhoneTop } from "./PhoneShell.tsx";

export function PhoneProjects({ project, tab, go, reloadKey, onWrite }: {
  project?: string; tab?: WorkTab; go(r: Route, opts?: { replace?: boolean }): void; reloadKey: string;
  /** A new entry about a project, told to the Assistant. */
  onWrite(p: { slug: string; title: string }): void;
}) {
  const [projects, setProjects] = useState<WorkProject[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api.work.projects().then((r) => { setProjects(r.items); setError(""); }, (e) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load, reloadKey]);
  if (project) return <Project key={project} slug={project} tab={tab} projects={projects ?? []} go={go} reloadKey={reloadKey} onWrite={onWrite} />;
  return (
    <>
      <PhoneTop label={projects ? `${projects.length} project${projects.length === 1 ? "" : "s"}` : undefined} title="Projects" back={{ view: "more" }} />
      <div className="phone-tile">
        {error && <p className="error">{error}</p>}
        {!projects && !error && <div className="skel" />}
        <div className="phone-list">
          {projects?.map((p) => (
            <button key={`${p.vault ?? ""}:${p.slug}`} type="button" onClick={() => go({ view: "projects", project: p.slug })}>
              <span className="mono-badge" aria-hidden="true">{initials(p.title)}</span>
              <span className="pl-main"><b><VaultDot id={p.vault} />{p.title}</b><small>{[p.status, plural(p.entries, "entry", "entries"), p.open_todos && `${p.open_todos} to do`].filter(Boolean).join(" · ")}</small></span>
            </button>
          ))}
        </div>
        {projects?.length === 0 && <p className="muted">No projects yet. Start one here, or ask llacer, e.g. “Start a project called Q4 offsite”.</p>}
        {projects && <NewProject onError={setError} onMade={(slug) => { void load(); go({ view: "projects", project: slug }); }} />}
      </div>
    </>
  );
}

function NewProject({ onMade, onError }: { onMade(slug: string): void; onError(e: string): void }) {
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const vaults = useVaults();
  const readable = vaults.list.filter((b) => b.selected);
  const [vault, setVault] = useState("");
  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name?.trim()) return;
    setBusy(true);
    try {
      onMade((await api.work.newProject(name.trim(), vaults.mixed ? vault || undefined : undefined)).slug);
    } catch (err) {
      onError((err as Error).message);
      setBusy(false);
    }
  }
  if (name === null) return <button type="button" className="pill-btn phone-add" onClick={() => setName("")}>+ New project</button>;
  return (
    <form className="newproj" onSubmit={create}>
      <input className="fin" autoFocus value={name} placeholder="Project name" aria-label="New project name" onChange={(e) => setName(e.target.value)} />
      {vaults.mixed && (
        <select className="fin" aria-label="Vault for the new project" value={vault || readable.find((b) => b.default)?.id || readable[0]?.id} onChange={(e) => setVault(e.target.value)}>
          {readable.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      )}
      <button className="btn-primary" disabled={busy || !name.trim()}>Create</button>
      <button type="button" className="btn-ghost" onClick={() => setName(null)}>Cancel</button>
    </form>
  );
}

function Project({ slug, tab, projects, go, reloadKey, onWrite }: {
  slug: string; tab?: WorkTab; projects: WorkProject[]; go(r: Route, opts?: { replace?: boolean }): void; reloadKey: string; onWrite(p: { slug: string; title: string }): void;
}) {
  const [hub, setHub] = useState<ProjectHub | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api.work.hub(slug).then((h) => { if (live) { setHub(h); setError(""); } }, (e) => live && setError(e.message));
    return () => { live = false; };
  }, [slug, reloadKey, tab]);
  const page = typeof tab === "object" ? tab.page : null;
  const at = page ?? tab ?? "overview";
  // The tabs scroll sideways: keep the open one in sight. Going between them isn't a step to go back through.
  useEffect(() => { document.querySelector(".phone-tabs [aria-selected='true']")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [at, hub?.pages.length]);
  const most = Math.max(1, ...(hub?.weeks ?? []).map((w) => w.count));
  const goTab = (t: WorkTab) => go({ view: "projects", project: slug, tab: t }, { replace: true });
  const one = (id: string, t: WorkTab, label: string) => <button key={id} type="button" role="tab" aria-selected={at === id} onClick={() => goTab(t)}>{label}</button>;
  return (
    <>
      <PhoneTop label={hub ? [hub.status, hub.last && `last entry ${day(hub.last)}`].filter(Boolean).join(" · ") || "Project" : "Project"} title={hub?.title ?? "Project"} back={{ view: "projects" }} />
      {error && <p className="error phone-pad">{error}</p>}
      {hub && (
        <>
          <div className="phone-tabs" role="tablist" aria-label="Project sections">
            {one("overview", "overview", "Overview")}
            {one("todos", "todos", `To-dos ${hub.open_todos}`)}
            {hub.pages.map((p) => one(p.slug, { page: p.slug }, p.title))}
          </div>
          <div className="phone-tile phone-project">
            {at === "overview" && (
              <>
                <p className="fine">{[plural(hub.entries, "entry", "entries"), plural(hub.decisions.length, "decision"), plural(hub.pages.length, "page")].join(" · ")}</p>
                <div className="spark" role="img" aria-label={`Entries per week, the last ${hub.weeks.length} weeks`}>
                  <div className="spark-bars">{hub.weeks.map((w) => <span key={w.week} className={`spark-bar${w.count ? " on" : ""}`}><span style={{ height: `${w.count ? 10 + (w.count / most) * 85 : 4}%` }} /></span>)}</div>
                </div>
                <Overview hub={hub} go={goTab} history={false} />
              </>
            )}
            {at === "todos" && <TodoList project={slug} projects={projects} reloadKey={reloadKey} />}
            {page && <Page key={page} project={slug} page={page} />}
          </div>
          {at === "overview" && <button type="button" className="phone-strip" onClick={() => onWrite({ slug, title: hub.title })}><span>+ Write an entry</span><span className="fine">tell llacer</span></button>}
        </>
      )}
      {!hub && !error && <div className="phone-tile"><div className="skel" /></div>}
    </>
  );
}

function Page({ project, page }: { project: string; page: string }) {
  const [doc, setDoc] = useState<ProjectPageDoc | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api.work.page(project, page).then((d) => live && setDoc(d), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [project, page]);
  if (error) return <p className="error">{error}</p>;
  if (!doc) return <div className="skel" />;
  return (
    <article className="phone-page">
      {doc.body.trim() ? <Markdown text={doc.body} /> : <p className="muted">Nothing written yet.</p>}
      <p className="fine">Pages are written on the desktop app, or by telling llacer what to change.</p>
    </article>
  );
}
