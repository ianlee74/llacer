// Brains: separate vaults (personal, work, demo…) read together. The masthead's picker chooses
// which this tab reads (kept for the tab only; "enabled" brains are the default) and which one new
// entries go to; badges say which brain something is from when more than one is read.
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { api, getBrainSelection, setBrainSelection, type BrainStatus, type ContextResponse } from "./api.ts";

/** Colors for brains that don't choose one: distinct in light and dark themes. */
const PALETTE = ["#4c6ef5", "#e8590c", "#2f9e44", "#ae3ec9", "#1098ad", "#d6336c"];

export const brainColor = (b: BrainStatus | undefined, i = 0) => b?.color || PALETTE[i % PALETTE.length];

interface BrainsInfo {
  list: BrainStatus[];
  /** More than one brain is being read: show which brain things are from. */
  mixed: boolean;
}

const BrainsContext = createContext<BrainsInfo>({ list: [], mixed: false });

export function BrainsProvider({ ctx, children }: { ctx: ContextResponse | null; children: ReactNode }) {
  const list = ctx?.brains ?? [];
  return <BrainsContext.Provider value={{ list, mixed: (ctx?.selection?.length ?? 1) > 1 }}>{children}</BrainsContext.Provider>;
}

export const useBrains = () => useContext(BrainsContext);

/** A colored dot for a brain, named in its tooltip. Nothing when only one brain is read. */
export function BrainDot({ id, always }: { id?: string; always?: boolean }) {
  const { list, mixed } = useBrains();
  if (!id || (!mixed && !always)) return null;
  const i = list.findIndex((b) => b.id === id);
  const b = list[i];
  return <span className="brain-dot" style={{ "--c": brainColor(b, Math.max(0, i)) } as CSSProperties} title={b?.name ?? id} aria-label={`${b?.name ?? id} brain`} role="img" />;
}

/** "Personal · Work": the brains something is in, each with its dot. */
export function BrainNames({ ids }: { ids?: string[] }) {
  const { list } = useBrains();
  if (!ids?.length) return null;
  return (
    <span className="brain-names">
      {ids.map((id, n) => (
        <span key={id}>{n > 0 && " · "}<BrainDot id={id} always />{" "}{list.find((b) => b.id === id)?.name ?? id}</span>
      ))}
    </span>
  );
}

/**
 * The masthead's brain picker: which brains this tab reads (checkboxes), and the default brain
 * new entries go to (the star; this PC only). Hidden with a single brain.
 */
export function BrainPicker({ ctx, onChange, onManage }: { ctx: ContextResponse | null; onChange(): void; onManage?: () => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const brains = ctx?.brains ?? [];
  if (brains.length < 2 && !onManage) return null;
  const selected = new Set(ctx?.selection ?? []);
  const custom = getBrainSelection() !== null;
  const names = brains.filter((b) => selected.has(b.id)).map((b) => b.name);
  const local = ctx?.access.where === "local";

  function toggle(id: string) {
    const next = brains.filter((b) => (b.id === id ? !selected.has(id) : selected.has(b.id))).map((b) => b.id);
    if (!next.length) return; // always read at least one
    const enabled = brains.filter((b) => b.enabled).map((b) => b.id);
    setBrainSelection(next.join() === enabled.join() ? null : next);
    onChange();
  }
  async function makeDefault(id: string) {
    setError("");
    try {
      await api.brains.setDefault(id);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="brain-picker" ref={box}>
      <button type="button" className={`lockchip brain-btn${custom ? " custom" : ""}`} aria-expanded={open} aria-haspopup="true"
        onClick={() => setOpen(!open)} title={`Reading: ${names.join(", ")}${custom ? " (this tab)" : ""}`}>
        <span className="brain-dots" aria-hidden="true">
          {brains.map((b, i) => selected.has(b.id) && <span key={b.id} className="brain-dot" style={{ "--c": brainColor(b, i) } as CSSProperties} />)}
        </span>
        <span className="wide-only">{names.length > 2 ? `${names.length} brains` : names.join(" + ")}</span> ▾
      </button>
      {open && (
        <div className="brain-menu" role="menu">
          <p className="section-label">Read from</p>
          {brains.map((b, i) => (
            <div key={b.id} className="brain-row">
              <label>
                <input type="checkbox" checked={selected.has(b.id)} onChange={() => toggle(b.id)} disabled={!b.exists} aria-label={`Read ${b.name}`} />
                <span className="brain-dot" style={{ "--c": brainColor(b, i) } as CSSProperties} aria-hidden="true" />
                <span>{b.name}</span>
                {b.private_tier === "locked" && b.open && <span className="fine" title="Its private data is locked"> ◌</span>}
                {!b.exists && <span className="fine"> (folder missing)</span>}
              </label>
              <button type="button" className={`star${b.default ? " on" : ""}`} disabled={b.default || !local}
                onClick={() => makeDefault(b.id)}
                title={b.default ? "New entries, to-dos and topics go here (the default brain)" : local ? `Make ${b.name} the default brain` : "Change the default brain on the PC"}
                aria-label={b.default ? `${b.name} is the default brain` : `Make ${b.name} the default brain`}>
                {b.default ? "★" : "☆"}
              </button>
            </div>
          ))}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="brain-foot">
            {custom && <button type="button" className="linkbtn" onClick={() => { setBrainSelection(null); onChange(); }}>Read the enabled brains</button>}
            {onManage && <button type="button" className="linkbtn" onClick={() => { setOpen(false); onManage(); }}>Manage brains…</button>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Register, rename, enable, disable and unregister brains (this PC only). */
export function ManageBrains({ onChanged }: { onChanged(): void }) {
  const [list, setList] = useState<BrainStatus[] | null>(null);
  const [pinned, setPinned] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [create, setCreate] = useState(false);

  const load = () => api.brains.list().then((r) => { setList(r.brains); setPinned(r.pinned); }, (err) => setError(err.message));
  useEffect(() => { void load(); }, []);

  async function run(f: () => Promise<{ brains: BrainStatus[] }>) {
    setBusy(true);
    setError("");
    try {
      setList((await f()).brains);
      onChanged();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api.brains.add({ path: folder.trim(), name: name.trim() || undefined, create }))) {
      setFolder("");
      setName("");
      setCreate(false);
    }
  }

  if (!list) return error ? <p className="error">{error}</p> : <p className="fine">Loading…</p>;
  if (pinned) return <p>llacer was started with <code>--vault</code>, so it uses that one folder. Start it without to manage brains.</p>;
  return (
    <div className="manage-brains">
      <ul className="plain">
        {list.map((b, i) => (
          <li key={b.id} className="brain-row">
            <span className="brain-dot" style={{ "--c": brainColor(b, i) } as CSSProperties} aria-hidden="true" />
            <input aria-label={`${b.name}: name`} defaultValue={b.name} disabled={busy}
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== b.name && run(() => api.brains.update(b.id, { name: e.target.value.trim() }))} />
            <label className="fine" title="Read it unless a tab chooses otherwise">
              <input type="checkbox" checked={b.enabled} disabled={busy || b.default} onChange={() => run(() => api.brains.update(b.id, { enabled: !b.enabled }))} aria-label={`${b.name}: enabled`} /> enabled
            </label>
            {b.default ? <span className="fine">★ default</span> : (
              <button type="button" className="linkbtn" disabled={busy} onClick={() => run(() => api.brains.setDefault(b.id))}>Make default</button>
            )}
            {!b.default && (
              <button type="button" className="linkbtn danger" disabled={busy} title="Unregister it; its files stay where they are"
                onClick={() => confirm(`Stop using "${b.name}"? Its files stay in ${b.path}.`) && run(() => api.brains.remove(b.id))}>Remove</button>
            )}
            <small className="fine mono brain-path">{b.path}{b.exists ? "" : " — no vault here"}</small>
          </li>
        ))}
      </ul>
      <form className="add-brain" onSubmit={add}>
        <h4 className="section-label">Add a brain</h4>
        <label className="field"><span>Folder (full path)</span>
          <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="D:\Work\llacer" required /></label>
        <label className="field"><span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Work" /></label>
        <label className="fine"><input type="checkbox" checked={create} onChange={(e) => setCreate(e.target.checked)} /> Create a new, empty vault there (add a private tier later with <code>brain init</code>)</label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row"><button className="btn-primary" disabled={busy || !folder.trim()}>Add</button></div>
      </form>
    </div>
  );
}
