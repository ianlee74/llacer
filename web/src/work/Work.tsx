// Projects: a workday cockpit. Projects on the left (each opens its hub in the middle; /projects opens the
// last one), today's reminders and work to-dos on the right. "+ Write an entry" (or N) starts a
// draft about the open project in the side panel (or full width) for a long meeting ("Template ▾"
// in it copies a template in); the day's
// journal itself is on the Today view. On a phone the three columns are tabs, and the side panel
// is full screen. The To do panel shows work to-dos only (about a project, tagged work, or about
// a work entry); click one to change it. With several vaults read, everything comes from all of
// them, each item with its vault's dot, and new things go to their project's vault (a new project
// to the vault picked for it).
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type TemplateInfo, type TodayResponse, type WorkDraft, type WorkEntry, type WorkProject } from "../api.ts";
import { VaultDot, useVaults } from "../Vaults.tsx";
import type { Route, WorkTab } from "../router.ts";
import { localNow as local } from "../Today.tsx";
import { DraftCard, capturedNotice } from "./Entries.tsx";
import { Hub } from "./Hub.tsx";
import { TemplateManager } from "./Templates.tsx";
import { Reminders, TodoItems } from "./Todos.tsx";

type Pane = "projects" | "log" | "todos";
const LAST = "llacer.work.project";
const remembered = () => { try { return localStorage.getItem(LAST) ?? undefined; } catch { return undefined; } };

export function Work({ project, tab, week, go, reloadKey }: {
  project?: string; tab?: WorkTab; week?: string; go(r: Route, opts?: { replace?: boolean }): void; reloadKey: string;
}) {
  const [day, setDay] = useState<TodayResponse | null>(null);
  const [projects, setProjects] = useState<WorkProject[]>([]);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [manage, setManage] = useState(false);
  const [pane, setPane] = useState<Pane>("log");
  const [loaded, setLoaded] = useState(false);
  const [lastProject, setLastProject] = useState<string | undefined>(() => project ?? remembered());
  const [quick, setQuick] = useState("");
  const [newProject, setNewProject] = useState<string | null>(null);
  const vaults = useVaults();
  const readable = vaults.list.filter((b) => b.selected);
  const [projectVault, setProjectVault] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(() => local().slice(11, 16));

  const loadDay = useCallback(() => api.work.today().then(setDay, (e) => setNotice(e.message)), []);
  const loadProjects = useCallback(() => api.work.projects().then((r) => { setProjects(r.items); setLoaded(true); }, () => setLoaded(true)), []);
  const loadTemplates = useCallback(() => api.work.templates().then((r) => setTemplates(r.items), () => {}), []);
  useEffect(() => { void loadDay(); }, [loadDay, reloadKey]);
  useEffect(() => { void loadProjects(); void loadTemplates(); }, [loadProjects, loadTemplates, reloadKey]);
  useEffect(() => {
    if (!project) return;
    setLastProject(project);
    setPane("log");
    try { localStorage.setItem(LAST, project); } catch { /* not remembered */ }
  }, [project]);
  // /projects opens the last project (or the first, active ones first), once the list is in.
  useEffect(() => {
    if (project || !loaded || !projects.length) return;
    const next = projects.find((p) => p.slug === lastProject) ?? projects[0];
    go({ view: "projects", project: next.slug }, { replace: true });
  }, [project, loaded, projects, lastProject, go]);
  useEffect(() => {
    const t = setInterval(() => setNow(local().slice(11, 16)), 30_000);
    return () => clearInterval(t);
  }, []);

  const newDraft = useCallback(async () => {
    try {
      // Written in the side panel, beside the project; appended, it joins the day's journal (Today).
      const d = await api.work.newDraft({ project: project ?? lastProject, view: "panel" });
      setDay((cur) => cur && { ...cur, drafts: [...cur.drafts, d] });
    } catch (err) {
      setNotice((err as Error).message);
    }
  }, [project, lastProject]);

  // N starts a new entry (when you're not typing somewhere).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key.toLowerCase() !== "n" || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return;
      if (document.querySelector(".scrim")) return;
      e.preventDefault();
      void newDraft();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [newDraft]);

  // A draft given a project in another vault moved there, with a new id (`moved_from`: its old one).
  const setDraft = (d: WorkDraft) => setDay((cur) => cur && { ...cur, drafts: cur.drafts.map((x) => (x.id === d.id || x.id === d.moved_from ? d : x)) });
  const dropDraft = (id: string) => setDay((cur) => cur && { ...cur, drafts: cur.drafts.filter((x) => x.id !== id) });
  const appended = (draftId: string) => (_e: WorkEntry, todos: number, reminders: number, warnings: string[]) => {
    dropDraft(draftId);
    const made = capturedNotice("Appended", todos, reminders);
    setNotice([made || (warnings.length ? "Appended." : ""), ...warnings].filter(Boolean).join(" "));
    void loadDay();
    void loadProjects();
  };
  async function viewDraft(d: WorkDraft, view: "inline" | "panel" | "full") {
    const next = await api.work.saveDraft(d.id, { view }).catch(() => null);
    if (next) setDraft(next);
    if (next && view === "inline") go({ view: "today" }); // written inline in the day's journal
  }

  // The side panel: a draft that asked for it.
  const panelDraft = day?.drafts.find((d) => d.view === "panel" || d.view === "full");
  const focusMode = panelDraft ? (panelDraft.view as "panel" | "full") : undefined;
  const nextReminder = day?.reminders.find((r) => r.time && r.time > now);

  async function addQuick(e: FormEvent) {
    e.preventDefault();
    if (!quick.trim()) return;
    try {
      await api.work.addTodo({ title: quick, project: project ?? lastProject });
      setQuick("");
      void loadDay();
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  async function createProject(e: FormEvent) {
    e.preventDefault();
    if (!newProject?.trim()) return setNewProject(null);
    try {
      const p = await api.work.newProject(newProject.trim(), vaults.mixed ? projectVault || undefined : undefined);
      setNewProject(null);
      await loadProjects();
      go({ view: "projects", project: p.slug });
      setPane("log");
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  const goTab = (t: WorkTab, w?: string) => project && go({ view: "projects", project, tab: t, week: w });
  const center = project
    ? <Hub slug={project} tab={tab} week={week} projects={projects} reloadKey={reloadKey} go={goTab} onChanged={() => { void loadProjects(); void loadDay(); }} />
    : loaded && !projects.length
      ? <p className="muted hubsec">No projects yet. <button type="button" className="linkbtn" onClick={() => { setNewProject(""); setPane("projects"); }}>Start one</button>, or ask llacer, e.g. “Start a project called Q4 offsite”.</p>
      : <div className="hubsec"><div className="skel" /></div>;

  return (
    <div className="work-view">
      <header className="whead">
        <div className="newrow whead-new">
          <button type="button" className="ghost" onClick={() => void newDraft()}><span>+ Write an entry</span><span className="kbd">N</span></button>
        </div>
        <button type="button" className="pill-btn" onClick={() => go({ view: "today" })}>Today's journal →</button>
      </header>
      {notice && <div className="banner err w-notice" role="status">{notice} <button type="button" className="linkbtn" onClick={() => setNotice("")}>Dismiss</button></div>}
      <div className="wtabs" role="tablist" aria-label="Projects view">
        {(["projects", "log", "todos"] as const).map((p) => (
          <button key={p} type="button" role="tab" aria-selected={pane === p} onClick={() => setPane(p)}>{p === "projects" ? "Projects" : p === "log" ? "Project" : "To-dos"}</button>
        ))}
      </div>
      <div className="wgrid" data-pane={pane} data-focus={focusMode}>
        <nav className="wrail" aria-label="Projects">
          <div className="rail-h">
            <span className="section-label">Projects</span>
            <button type="button" className="linkbtn rail-add" title="Start a new project" onClick={() => setNewProject((v) => (v === null ? "" : null))} aria-expanded={newProject !== null}>+ New</button>
          </div>
          {newProject !== null && (
            <form className="newproj" onSubmit={createProject}>
              <input className="fin" autoFocus value={newProject} placeholder="Project name" aria-label="New project name"
                onChange={(e) => setNewProject(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setNewProject(null); }} />
              {vaults.mixed && (
                <select className="fin" aria-label="Vault for the new project" value={projectVault || readable.find((b) => b.default)?.id || readable[0]?.id}
                  onChange={(e) => setProjectVault(e.target.value)}>
                  {readable.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              )}
              <button className="btn-primary" disabled={!newProject.trim()}>Create</button>
            </form>
          )}
          {projects.map((p) => (
            <button key={`${p.vault ?? ""}:${p.slug}`} type="button" className="proj" aria-pressed={project === p.slug} onClick={() => { go({ view: "projects", project: p.slug }); setPane("log"); }}>
              <span className="mono-badge" aria-hidden="true">{p.title.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()}</span>
              <span className="nm"><VaultDot id={p.vault} />{p.title}</span><span className="ct">{p.open_todos || ""}</span>
              <span className="meta">{[p.status, `${p.entries} entr${p.entries === 1 ? "y" : "ies"}`].filter(Boolean).join(" · ")}</span>
            </button>
          ))}
          {projects.length === 0 && newProject === null && <p className="fine rail-empty">No projects yet. <button type="button" className="linkbtn" onClick={() => setNewProject("")}>Start one</button>, or ask llacer, e.g. “Start a project called Q4 offsite”.</p>}
        </nav>

        <div className="wcenter">
          {center}
        </div>

        <aside className="wtoday" aria-label="Today's work">
          <section className="tsec">
            <div className="tsec-h"><span className="section-label">Reminders</span><span className="fine">today</span></div>
            {day && <Reminders items={day.reminders} now={now} date={day.date} />}
          </section>
          <section className="tsec">
            <div className="tsec-h"><span className="section-label">To do</span><span className="fine">{day?.todos.length ?? ""}</span></div>
            {day && <TodoItems items={day.todos} setItems={(f) => setDay((cur) => cur && { ...cur, todos: f(cur.todos) })} projects={projects} onError={setNotice} onReviewed={() => void loadDay()} />}
            {day && day.todos.length === 0 && <p className="muted small">Nothing urgent today.</p>}
            {day?.more.map((m) => (
              <button key={`${m.vault ?? ""}:${m.project ?? "none"}`} type="button" className="linkbtn more" disabled={!m.project}
                onClick={() => m.project && go({ view: "projects", project: m.project, tab: "todos" })}>
                +{m.count} more{m.title ? ` in ${m.title}` : " (no project)"}
              </button>
            ))}
            <form onSubmit={addQuick}>
              <input className="quickadd" value={quick} onChange={(e) => setQuick(e.target.value)} aria-label="Add a to-do"
                placeholder={`Add a to-do${project || lastProject ? ` to ${projects.find((p) => p.slug === (project ?? lastProject))?.title ?? "this project"}` : ""}`} />
            </form>
          </section>
        </aside>

        {focusMode && (
          <section className="wfocus" aria-label="Side panel">
            {day && <div className="fnext">Next: {nextReminder ? <b>{nextReminder.time} {nextReminder.title}</b> : "no more reminders today"}</div>}
            {panelDraft && (
              <DraftCard key={panelDraft.id} draft={panelDraft} projects={projects} panel={panelDraft.view as "panel" | "full"} onChanged={setDraft}
                templates={templates} onManageTemplates={() => setManage(true)}
                onAppended={appended(panelDraft.id)} onDiscarded={() => dropDraft(panelDraft.id)} onFocus={(v) => void viewDraft(panelDraft, v)} />
            )}
          </section>
        )}
      </div>
      {manage && <TemplateManager projects={projects} onClose={() => setManage(false)} onSaved={() => void loadTemplates()} />}
    </div>
  );
}
