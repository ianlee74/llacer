// Work: a workday cockpit. Projects on the left (each opens its hub), today's running log in the
// middle, reminders and to-dos on the right. You write in the log itself: "+ Write an entry" (or
// N) starts a draft at the end, ✎ or a double-click edits an earlier entry in place, and ⤢ moves
// one into the side panel (or full width) for a long meeting. On a phone the three columns are
// tabs, and the side panel is full screen. The To do panel shows work to-dos only (about a
// project, tagged work, or about a work entry); click one to change it. With several brains read,
// everything comes from all of them, each item with its brain's dot, and new things go to their
// project's brain (a new project to the brain picked for it).
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { api, type TemplateInfo, type TodayResponse, type WorkDraft, type WorkEntry, type WorkProject } from "../api.ts";
import { BrainDot, useBrains } from "../Brains.tsx";
import type { Route, WorkTab } from "../router.ts";
import { DraftCard, EntryCard, hm } from "./Entries.tsx";
import { Hub } from "./Hub.tsx";
import { TemplateManager, TemplateMenu } from "./Templates.tsx";
import { Reminders, TodoItems } from "./Todos.tsx";

type Pane = "projects" | "log" | "todos";
const local = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString();
const dayTitle = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
const shift = (date: string, days: number) => { const d = new Date(`${date}T12:00:00`); d.setDate(d.getDate() + days); return local(d).slice(0, 10); };

export function Work({ project, tab, go, reloadKey, onUnlock }: {
  project?: string; tab?: WorkTab; go(r: Route): void; reloadKey: string; onUnlock(): void;
}) {
  const [date, setDate] = useState(() => local().slice(0, 10));
  const [day, setDay] = useState<TodayResponse | null>(null);
  const [projects, setProjects] = useState<WorkProject[]>([]);
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [manage, setManage] = useState(false);
  const [pane, setPane] = useState<Pane>("log");
  const [focusEntry, setFocusEntry] = useState<{ id: string; mode: "panel" | "full" } | null>(null);
  const [lastProject, setLastProject] = useState<string | undefined>(project);
  const [quick, setQuick] = useState("");
  const [newProject, setNewProject] = useState<string | null>(null);
  const brains = useBrains();
  const readable = brains.list.filter((b) => b.selected);
  const [projectBrain, setProjectBrain] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(() => local().slice(11, 16));
  const isToday = date === local().slice(0, 10);

  const loadDay = useCallback(() => api.work.today(date).then(setDay, (e) => setNotice(e.message)), [date]);
  const loadProjects = useCallback(() => api.work.projects().then((r) => setProjects(r.items), () => {}), []);
  const loadTemplates = useCallback(() => api.work.templates().then((r) => setTemplates(r.items), () => {}), []);
  useEffect(() => { void loadDay(); }, [loadDay, reloadKey]);
  useEffect(() => { void loadProjects(); void loadTemplates(); }, [loadProjects, loadTemplates, reloadKey]);
  useEffect(() => { if (project) { setLastProject(project); setPane("log"); } }, [project]);
  useEffect(() => {
    const t = setInterval(() => setNow(local().slice(11, 16)), 30_000);
    return () => clearInterval(t);
  }, []);

  const newDraft = useCallback(async (t?: TemplateInfo) => {
    try {
      const d = await api.work.newDraft({ template: t?.slug, project: t?.project ?? project ?? lastProject });
      setDay((cur) => cur && { ...cur, drafts: [...cur.drafts, d] });
      setFresh(d.id);
      if (project) go({ view: "work" }); // the log is where it's written
      setPane("log");
      requestAnimationFrame(() => document.getElementById(`draft-${d.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    } catch (err) {
      setNotice((err as Error).message);
    }
  }, [project, lastProject, go]);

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

  const setEntry = (e: WorkEntry) => setDay((cur) => cur && { ...cur, entries: cur.entries.map((x) => (x.id === e.id ? e : x)) });
  // A draft given a project in another brain moved there, with a new id (`moved_from`: its old one).
  const setDraft = (d: WorkDraft) => setDay((cur) => cur && { ...cur, drafts: cur.drafts.map((x) => (x.id === d.id || x.id === d.moved_from ? d : x)) });
  const dropDraft = (id: string) => setDay((cur) => cur && { ...cur, drafts: cur.drafts.filter((x) => x.id !== id) });
  const appended = (draftId: string) => (e: WorkEntry, todos: number) => {
    dropDraft(draftId);
    setDay((cur) => cur && { ...cur, entries: [...cur.entries, e].sort((a, b) => a.occurred.localeCompare(b.occurred)) });
    setNotice(todos ? `Appended. ${todos} to-do${todos === 1 ? "" : "s"} added from its checklist.` : "");
    void loadDay();
    void loadProjects();
  };
  async function viewDraft(d: WorkDraft, view: "inline" | "panel" | "full") {
    const next = await api.work.saveDraft(d.id, { view }).catch(() => null);
    if (next) setDraft(next);
  }

  // The side panel: a draft that asked for it, or an entry moved there.
  const panelDraft = day?.drafts.find((d) => d.view === "panel" || d.view === "full");
  const panelEntry = !panelDraft && focusEntry ? day?.entries.find((e) => e.id === focusEntry.id) : undefined;
  const focusMode = panelDraft ? (panelDraft.view as "panel" | "full") : panelEntry ? focusEntry!.mode : undefined;

  // The log: entries, drafts written inline, and reminders that have fired (dashed markers).
  const log = useMemo(() => {
    if (!day) return [];
    const items: { at: string; node: ReactNode }[] = [];
    for (const e of day.entries) {
      items.push({
        at: e.occurred.slice(11, 16), node: (
          <EntryCard key={e.id} entry={e} projects={projects} onChanged={setEntry} dim={!!project && e.project !== project}
            focused={panelEntry?.id === e.id} onFocus={(mode) => setFocusEntry({ id: e.id, mode })} />
        ),
      });
    }
    if (isToday) {
      for (const r of day.reminders.filter((r) => r.time && r.time <= now)) {
        items.push({ at: r.time!, node: <div key={`rem-${r.todo}`} className="blk rem"><time>{r.time}</time><div className="body">⏰ {r.title}</div></div> });
      }
    }
    items.sort((a, b) => a.at.localeCompare(b.at));
    for (const d of day.drafts.filter((d) => d !== panelDraft)) {
      items.push({
        at: "~", node: <DraftCard key={d.id} draft={d} projects={projects} fresh={fresh === d.id} onChanged={setDraft} onAppended={appended(d.id)} onDiscarded={() => dropDraft(d.id)} onFocus={(v) => void viewDraft(d, v)} />,
      });
    }
    return items;
  }, [day, projects, project, now, isToday, panelDraft, panelEntry?.id, fresh]);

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
      const p = await api.work.newProject(newProject.trim(), brains.mixed ? projectBrain || undefined : undefined);
      setNewProject(null);
      await loadProjects();
      go({ view: "work", project: p.slug });
      setPane("log");
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  const goTab = (t: WorkTab) => project && go({ view: "work", project, tab: t });
  const remindersLeft = day?.reminders.filter((r) => !r.time || r.time > now).length ?? 0;
  const center = project
    ? <Hub slug={project} tab={tab} projects={projects} reloadKey={reloadKey} go={goTab} onChanged={() => { void loadProjects(); void loadDay(); }} />
    : (
      <div className="logwrap">
        <div className="log" aria-live="polite">
          {!day && <div className="skel" />}
          {day?.locked && <div className="banner lock">◌ Private entries aren't shown while locked. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>}
          {day && log.length === 0 && <p className="muted log-empty">{isToday ? "Nothing logged yet today." : "Nothing logged that day."}</p>}
          {log.map((i) => i.node)}
          <div className="newrow">
            <button type="button" className="ghost" onClick={() => void newDraft()}><span>+ Write an entry</span><span className="kbd">N</span></button>
            <TemplateMenu templates={templates} onPick={(t) => void newDraft(t)} onManage={() => setManage(true)} />
          </div>
        </div>
      </div>
    );

  return (
    <div className="work-view">
      <header className="whead">
        <div className="date">
          <button type="button" className="iconbtn" aria-label="Previous day" onClick={() => setDate(shift(date, -1))}>‹</button>
          <span>{dayTitle(date)}<small>{day ? `${day.entries.length} log entr${day.entries.length === 1 ? "y" : "ies"}${isToday ? ` · ${remindersLeft} reminder${remindersLeft === 1 ? "" : "s"} left` : ""}` : " "}</small></span>
          <button type="button" className="iconbtn" aria-label="Next day" onClick={() => setDate(shift(date, 1))} disabled={isToday}>›</button>
          {!isToday && <button type="button" className="pill-btn" onClick={() => setDate(local().slice(0, 10))}>Today</button>}
        </div>
      </header>
      {notice && <div className="banner err w-notice" role="status">{notice} <button type="button" className="linkbtn" onClick={() => setNotice("")}>Dismiss</button></div>}
      <div className="wtabs" role="tablist" aria-label="Work">
        {(["projects", "log", "todos"] as const).map((p) => (
          <button key={p} type="button" role="tab" aria-selected={pane === p} onClick={() => setPane(p)}>{p === "projects" ? "Projects" : p === "log" ? (project ? "Project" : "Log") : "To-dos"}</button>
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
              {brains.mixed && (
                <select className="fin" aria-label="Brain for the new project" value={projectBrain || readable.find((b) => b.default)?.id || readable[0]?.id}
                  onChange={(e) => setProjectBrain(e.target.value)}>
                  {readable.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              )}
              <button className="btn-primary" disabled={!newProject.trim()}>Create</button>
            </form>
          )}
          <button type="button" className="proj today-btn" aria-pressed={!project} onClick={() => { go({ view: "work" }); setPane("log"); }}>
            <span className="mono-badge" aria-hidden="true">◷</span><span className="nm">Today</span><span className="ct" />
          </button>
          {projects.map((p) => (
            <button key={`${p.brain ?? ""}:${p.slug}`} type="button" className="proj" aria-pressed={project === p.slug} onClick={() => { go({ view: "work", project: p.slug }); setPane("log"); }}>
              <span className="mono-badge" aria-hidden="true">{p.title.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()}</span>
              <span className="nm"><BrainDot id={p.brain} />{p.title}</span><span className="ct">{p.open_todos || ""}</span>
              <span className="meta">{[p.status, `${p.entries} entr${p.entries === 1 ? "y" : "ies"}`].filter(Boolean).join(" · ")}</span>
            </button>
          ))}
          {projects.length === 0 && newProject === null && <p className="fine rail-empty">No projects yet. <button type="button" className="linkbtn" onClick={() => setNewProject("")}>Start one</button>, or ask llacer, e.g. “Start a project called Q4 offsite”.</p>}
        </nav>

        <div className="wcenter">
          <div className="ctabs" role="tablist">
            <button type="button" role="tab" aria-selected={!project} onClick={() => go({ view: "work" })}>Today</button>
            {(project || lastProject) && (
              <button type="button" role="tab" aria-selected={!!project} onClick={() => go({ view: "work", project: project ?? lastProject })}>
                {projects.find((p) => p.slug === (project ?? lastProject))?.title ?? "Project"}
              </button>
            )}
          </div>
          {center}
        </div>

        <aside className="wtoday" aria-label="Today">
          <section className="tsec">
            <div className="tsec-h"><span className="section-label">Reminders</span><span className="fine">today</span></div>
            {day && <Reminders items={day.reminders} now={now} />}
          </section>
          <section className="tsec">
            <div className="tsec-h"><span className="section-label">To do</span><span className="fine">{day?.todos.length ?? ""}</span></div>
            {day && <TodoItems items={day.todos} setItems={(f) => setDay((cur) => cur && { ...cur, todos: f(cur.todos) })} projects={projects} onError={setNotice} />}
            {day && day.todos.length === 0 && <p className="muted small">Nothing urgent today.</p>}
            {day?.more.map((m) => (
              <button key={`${m.brain ?? ""}:${m.project ?? "none"}`} type="button" className="linkbtn more" disabled={!m.project}
                onClick={() => m.project && go({ view: "work", project: m.project, tab: "todos" })}>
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
            {isToday && day && (
              <div className="fnext">Next: {day.reminders.find((r) => r.time && r.time > now) ? <b>{day.reminders.find((r) => r.time && r.time > now)!.time} {day.reminders.find((r) => r.time && r.time > now)!.title}</b> : "no more reminders today"}</div>
            )}
            {panelDraft && (
              <DraftCard key={panelDraft.id} draft={panelDraft} projects={projects} panel={panelDraft.view as "panel" | "full"} onChanged={setDraft}
                onAppended={appended(panelDraft.id)} onDiscarded={() => dropDraft(panelDraft.id)} onFocus={(v) => void viewDraft(panelDraft, v)} />
            )}
            {panelEntry && (
              <div className="focus-entry">
                <div className="fhead">
                  <span className="ttl">{panelEntry.title}</span>
                  <button type="button" className="bicon" aria-label={focusEntry!.mode === "full" ? "Side panel" : "Full width"} onClick={() => setFocusEntry({ id: panelEntry.id, mode: focusEntry!.mode === "full" ? "panel" : "full" })}>{focusEntry!.mode === "full" ? "⇥" : "⇤"}</button>
                  <button type="button" className="bicon" aria-label="Close the side panel" onClick={() => setFocusEntry(null)}>✕</button>
                </div>
                <div className="log nested"><EntryCard key={panelEntry.id} entry={panelEntry} projects={projects} onChanged={setEntry} startEditing focused /></div>
              </div>
            )}
          </section>
        )}
      </div>
      {manage && <TemplateManager projects={projects} onClose={() => setManage(false)} onSaved={() => void loadTemplates()} />}
    </div>
  );
}
