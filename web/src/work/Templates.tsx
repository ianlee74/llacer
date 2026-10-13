// Templates: the "Template ▾" picker in a draft's editor copies one into the text (after what's
// already written); "Templates…" there edits them. A template sets the entry type, a default
// project and its Markdown ({{date}}, {{time}}, {{project}}), filled in as it's copied. They're
// Markdown files in the vault's templates/ folder; the built-ins need no file until you change one.
import { useEffect, useState, type FormEvent } from "react";
import { api, type TemplateInfo, type WorkProject } from "../api.ts";
import { TYPES } from "./Entries.tsx";

/** {{date}}, {{time}} and {{project}} (the project's title), as the vault fills them. */
export function fillTemplate(body: string, project: string | undefined, projects: WorkProject[]): string {
  const d = new Date(), now = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString();
  const title = project ? projects.find((p) => p.slug === project)?.title ?? project : "";
  return body.replace(/\{\{\s*(date|time|project)\s*\}\}/g, (_, k: string) => (k === "date" ? now.slice(0, 10) : k === "time" ? now.slice(11, 16) : title));
}

/** The text with a template added: the whole text when it's empty, else after it. */
export const withTemplate = (text: string, filled: string) => (text.trim() ? `${text.trimEnd()}\n\n${filled}` : filled);

const MANAGE = "/manage"; // not a template slug

/** "Template ▾" in a draft's editor: picking one copies it in; "Templates…" edits them. */
export function TemplatePick({ templates, onPick, onManage }: { templates: TemplateInfo[]; onPick(t: TemplateInfo): void; onManage?: () => void }) {
  return (
    <select className="btype tpick" value="" aria-label="Copy a template into the draft" title="Copy a template into the draft"
      onChange={(e) => {
        const v = e.target.value;
        if (v === MANAGE) onManage?.();
        else { const t = templates.find((x) => x.slug === v); if (t) onPick(t); }
      }}>
      <option value="">Template ▾</option>
      {templates.map((t) => <option key={t.slug} value={t.slug}>{t.name}</option>)}
      {onManage && <option value={MANAGE}>Templates…</option>}
    </select>
  );
}

const BLANK = { slug: "", name: "", type: "", project: "", body: "" };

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

  const pick = (t: TemplateInfo) => setForm({ slug: t.slug, name: t.name, type: t.type ?? "", project: t.project ?? "", body: t.body, builtin: t.builtin });
  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const t = await api.work.saveTemplate({ slug: form.slug || undefined, name: form.name, type: form.type || undefined, project: form.project || undefined, body: form.body });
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
