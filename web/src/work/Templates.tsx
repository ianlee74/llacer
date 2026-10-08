// Templates: "From template ▾" starts a draft from one; "Templates…" edits them. A template
// sets the entry type, a default project, its Markdown ({{date}}, {{time}}, {{project}}) and
// whether it opens straight into the side panel. They're Markdown files in the vault's
// templates/ folder; the built-ins need no file until you change one.
import { useEffect, useState, type FormEvent } from "react";
import { api, type TemplateInfo, type WorkProject } from "../api.ts";
import { TYPES } from "./Entries.tsx";

export function TemplateMenu({ templates, onPick, onManage }: { templates: TemplateInfo[]; onPick(t: TemplateInfo): void; onManage(): void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!(e.target as Element).closest?.(".tmenu")) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <span className="tmenu">
      <button type="button" className="ghost-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>From template ▾</button>
      {open && (
        <div className="menu" role="menu">
          {templates.map((t) => (
            <button key={t.slug} type="button" role="menuitem" className="mi" onClick={() => { setOpen(false); onPick(t); }}>
              {t.name}<small>{[t.type, t.panel ? "opens in the side panel" : null].filter(Boolean).join(" · ") || "note"}</small>
            </button>
          ))}
          <hr />
          <button type="button" role="menuitem" className="mi" onClick={() => { setOpen(false); onManage(); }}>Templates…<small>change them, or make your own</small></button>
        </div>
      )}
    </span>
  );
}

const BLANK = { slug: "", name: "", type: "", project: "", panel: false, body: "" };

export function TemplateManager({ projects, onClose, onSaved }: { projects: WorkProject[]; onClose(): void; onSaved(): void }) {
  const [list, setList] = useState<TemplateInfo[]>([]);
  const [form, setForm] = useState<typeof BLANK & { builtin?: boolean }>(BLANK);
  const [error, setError] = useState("");
  const load = () => api.work.templates().then((r) => setList(r.items));
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);

  const pick = (t: TemplateInfo) => setForm({ slug: t.slug, name: t.name, type: t.type ?? "", project: t.project ?? "", panel: !!t.panel, body: t.body, builtin: t.builtin });
  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const t = await api.work.saveTemplate({ slug: form.slug || undefined, name: form.name, type: form.type || undefined, project: form.project || undefined, panel: form.panel, body: form.body });
      await load();
      pick(t);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function remove() {
    try {
      await api.work.deleteTemplate(form.slug);
      await load();
      setForm(BLANK);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet tmanager" role="dialog" aria-modal="true" aria-label="Templates">
        <h2>Templates</h2>
        <div className="tm-grid">
          <ul className="tm-list">
            {list.map((t) => <li key={t.slug}><button type="button" className={`linkbtn${form.slug === t.slug ? " on" : ""}`} onClick={() => pick(t)}>{t.name}</button>{t.builtin && <span className="fine"> built in</span>}</li>)}
            <li><button type="button" className="linkbtn" onClick={() => setForm(BLANK)}>+ New template</button></li>
          </ul>
          <form className="tform" onSubmit={save}>
            <div className="frow">
              <label className="fl">Name<input className="fin" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
              <label className="fl">Entry type<input className="fin" list="tm-types" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} /></label>
              <datalist id="tm-types">{TYPES.map((t) => <option key={t} value={t} />)}</datalist>
              <label className="fl">Default project
                <select className="fin" value={form.project} onChange={(e) => setForm({ ...form, project: e.target.value })}>
                  <option value="">None (the selected one)</option>
                  {projects.map((p) => <option key={p.slug} value={p.slug}>{p.title}</option>)}
                </select>
              </label>
            </div>
            <label className="fcheck"><input type="checkbox" checked={form.panel} onChange={(e) => setForm({ ...form, panel: e.target.checked })} /> Open in the side panel (long meetings)</label>
            <label className="fl">Text (Markdown; {"{{date}}"}, {"{{time}}"} and {"{{project}}"} are filled in)
              <textarea className="fin mdedit" rows={10} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
            </label>
            {error && <p className="error">{error}</p>}
            <div className="row">
              {form.slug && <button type="button" className="btn-ghost" onClick={() => void remove()} disabled={form.builtin}>{form.builtin ? "Built in" : list.find((t) => t.slug === form.slug && !t.builtin) && ["meeting", "one-on-one", "standup", "decision-record"].includes(form.slug) ? "Restore original" : "Delete"}</button>}
              <span className="spacer" />
              <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
              <button className="btn-primary">{form.slug ? "Save" : "Create"}</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
