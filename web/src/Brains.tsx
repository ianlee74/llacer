// Brains: separate vaults (personal, work, demo…) read together. The masthead's picker chooses
// which this tab reads (kept for the tab only; "enabled" brains are the default) and which one new
// entries go to; badges say which brain something is from when more than one is read. A brain is a
// folder on this computer or one another computer's llacer serves (connected by a code).
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { api, getBrainSelection, setBrainSelection, type BrainStatus, type BrainsResponse, type ContextResponse, type LinkCreated, type LinksResponse } from "./api.ts";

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

/** "2 min ago", "3 h ago", "5 d ago". */
function since(iso?: string): string {
  if (!iso) return "never";
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return min < 1 ? "just now" : min < 90 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} d ago`;
}

/** How a brain on another computer is doing: "connected", "can't reach it (lists as of 2 h ago)". Empty for a folder. */
export function remoteState(b: BrainStatus): string {
  const r = b.remote;
  if (!r) return "";
  if (r.state === "connected") return "connected";
  if (r.state === "connecting") return "connecting…";
  const lists = b.exists ? ` (lists as of ${since(r.as_of)}; texts and changes need it)` : " (nothing fetched from it yet)";
  return r.state === "offline" ? `can't reach it${lists}` : `refused: ${r.error ?? "the server said no"}${lists}`;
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
                {b.remote && b.remote.state !== "connected" && <span className={`fine${b.remote.state === "offline" || b.remote.state === "refused" ? " warn" : ""}`} title={remoteState(b)}> {b.remote.state === "connecting" ? "…" : "offline"}</span>}
                {!b.exists && !b.remote && <span className="fine"> (folder missing)</span>}
              </label>
              <button type="button" className={`star${b.default ? " on" : ""}`} disabled={b.default || !local || !!b.remote}
                onClick={() => makeDefault(b.id)}
                title={b.default ? "New entries, to-dos and topics go here (the default brain)" : b.remote ? "A brain on another computer can't be the default brain" : local ? `Make ${b.name} the default brain` : "Change the default brain on the PC"}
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

/** Register, connect, rename, enable, disable and unregister brains (this PC only). */
export function ManageBrains({ onChanged }: { onChanged(): void }) {
  const [list, setList] = useState<BrainStatus[] | null>(null);
  const [pinned, setPinned] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"folder" | "code">("code");
  const [folder, setFolder] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [create, setCreate] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [remember, setRemember] = useState(true);
  /** A vault just created: its generated recovery passphrase, shown once until dismissed. */
  const [recovery, setRecovery] = useState<{ name: string; phrase: string; passkeys: boolean; remembered: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const recoveryBox = useRef<HTMLDivElement>(null);
  // Shown above the list: bring it into view (the form that made it is further down).
  useEffect(() => { if (recovery) recoveryBox.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [recovery]);
  /** The brain whose passphrase is being typed to remember (Manage brains → Remember). */
  const [asking, setAsking] = useState<string | null>(null);

  const load = () => api.brains.list().then((r) => { setList(r.brains); setPinned(r.pinned); }, (err) => setError(err.message));
  useEffect(() => { void load(); }, []);

  async function run(f: () => Promise<BrainsResponse | { brains: BrainStatus[] }>) {
    setBusy(true);
    setError("");
    try {
      const r = await f();
      setList(r.brains);
      if ("recovery_phrase" in r && r.recovery_phrase) {
        setRecovery({ name: name.trim() || folder.trim(), phrase: r.recovery_phrase, passkeys: !!r.passkey_unlock, remembered: !!r.remembered });
        setCopied(false);
      }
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
    const named = name.trim() || undefined;
    if (await run(() => api.brains.add(mode === "code" ? { code: code.trim(), name: named, passphrase: remember && passphrase ? passphrase : undefined } : { path: folder.trim(), name: named, create }))) {
      setFolder("");
      setCode("");
      setName("");
      setCreate(false);
      setPassphrase("");
    }
  }
  async function rememberFor(e: FormEvent) {
    e.preventDefault();
    if (!asking || !passphrase) return;
    const id = asking;
    if (await run(() => api.brains.rememberPassphrase(id, passphrase))) {
      setAsking(null);
      setPassphrase("");
    }
  }
  // A brain on another computer being reached for the first time: look again shortly.
  useEffect(() => {
    if (!list?.some((b) => b.remote && b.remote.state === "connecting")) return;
    const t = setTimeout(() => void load(), 2000);
    return () => clearTimeout(t);
  }, [list]);
  const canRemember = !!list?.some((b) => b.default && !b.remote && b.private_tier !== "not set up");

  if (!list) return error ? <p className="error">{error}</p> : <p className="fine">Loading…</p>;
  if (pinned) return <p>llacer was started with <code>--vault</code>, so it uses that one folder. Start it without to manage brains.</p>;
  return (
    <div className="manage-brains">
      {recovery && (
        <div className="recovery" role="status" ref={recoveryBox}>
          <p><b>Save the recovery passphrase for {recovery.name}.</b> It's shown only now. Keep it in your password manager, or on paper somewhere safe: without it (and without a passkey that unlocks), its private entries can't be read.</p>
          <div className="recovery-phrase">{recovery.phrase}</div>
          <p className="fine">
            {recovery.passkeys ? "Your passkeys (with your PIN) unlock it. " : ""}
            {recovery.remembered ? "Unlocking the default brain unlocks it too. " : ""}
            {!recovery.passkeys && !recovery.remembered ? "Unlock it with this passphrase, then set up a passkey and PIN in the Unlock dialog. " : ""}
          </p>
          <div className="row">
            <button type="button" className="btn-ghost" onClick={() => navigator.clipboard?.writeText(recovery.phrase).then(() => setCopied(true), () => {})}>{copied ? "Copied" : "Copy"}</button>
            <button type="button" className="btn-primary" onClick={() => setRecovery(null)}>I've saved it</button>
          </div>
        </div>
      )}
      <ul className="plain">
        {list.map((b, i) => (
          <li key={b.id} className="brain-row">
            <span className="brain-dot" style={{ "--c": brainColor(b, i) } as CSSProperties} aria-hidden="true" />
            <input aria-label={`${b.name}: name`} defaultValue={b.name} disabled={busy}
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== b.name && run(() => api.brains.update(b.id, { name: e.target.value.trim() }))} />
            <label className="fine" title="Read it unless a tab chooses otherwise">
              <input type="checkbox" checked={b.enabled} disabled={busy || b.default} onChange={() => run(() => api.brains.update(b.id, { enabled: !b.enabled }))} aria-label={`${b.name}: enabled`} /> enabled
            </label>
            {b.default ? <span className="fine">★ default</span> : b.remote ? null : (
              <button type="button" className="linkbtn" disabled={busy} onClick={() => run(() => api.brains.setDefault(b.id))}>Make default</button>
            )}
            {!b.default && (
              <button type="button" className="linkbtn danger" disabled={busy} title={b.remote ? "Stop using it here; its server keeps it" : "Unregister it; its files stay where they are"}
                onClick={() => confirm(b.remote ? `Disconnect "${b.name}"? It stays on ${b.remote.url}.` : `Stop using "${b.name}"? Its files stay in ${b.path}.`) && run(() => api.brains.remove(b.id))}>{b.remote ? "Disconnect" : "Remove"}</button>
            )}
            {b.remote
              ? <small className="fine brain-path">On another computer, <span className="mono">{b.remote.url}</span>: {remoteState(b)}</small>
              : <small className="fine mono brain-path">{b.path}{b.exists ? "" : " — no vault here"}</small>}
            {!b.default && b.private_tier !== "not set up" && canRemember && (
              <small className="fine brain-path">
                {b.remembered
                  ? <>Passphrase remembered · <button type="button" className="linkbtn" disabled={busy} onClick={() => run(() => api.brains.forgetPassphrase(b.id))}>Forget</button></>
                  : asking === b.id
                    ? (
                      <form className="inline-form" onSubmit={rememberFor}>
                        <input type="password" autoFocus autoComplete="off" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder={`Passphrase of ${b.name}`} aria-label={`Passphrase of ${b.name}`} />
                        <button className="linkbtn" disabled={busy || !passphrase}>Remember</button>
                        <button type="button" className="linkbtn" onClick={() => { setAsking(null); setPassphrase(""); }}>Cancel</button>
                      </form>
                    )
                    : <>Passphrase not remembered · <button type="button" className="linkbtn" disabled={busy} onClick={() => { setAsking(b.id); setPassphrase(""); }}>Remember it</button></>}
              </small>
            )}
            {b.problem && b.exists && <small className="error brain-path">{b.problem}</small>}
          </li>
        ))}
      </ul>
      {canRemember && <p className="fine">A remembered passphrase is kept encrypted under the default brain's key: unlocking the default brain unlocks that brain too.</p>}
      <form className="add-brain" onSubmit={add}>
        <h4 className="section-label">Add a brain</h4>
        <div className="seg" role="radiogroup" aria-label="Where the brain is">
          <button type="button" role="radio" aria-checked={mode === "code"} className={mode === "code" ? "on" : ""} onClick={() => setMode("code")}>On another computer</button>
          <button type="button" role="radio" aria-checked={mode === "folder"} className={mode === "folder" ? "on" : ""} onClick={() => setMode("folder")}>A folder on this one</button>
        </div>
        {mode === "code" ? (
          <label className="field"><span>Connection code (from <b>Let another computer connect</b> there, or <code>brain link add</code>)</span>
            <input className="mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder="http://192.168.1.30:4824#llk1.…" required autoComplete="off" spellCheck={false} /></label>
        ) : (
          <label className="field"><span>Folder (full path)</span>
            <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="D:\Work\llacer" required /></label>
        )}
        <label className="field"><span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={mode === "code" ? "Its name there" : "Work"} /></label>
        {mode === "folder" && <label className="fine"><input type="checkbox" checked={create} onChange={(e) => setCreate(e.target.checked)} /> Create a new, empty vault there, with private entries (llacer generates its recovery passphrase)</label>}
        {mode === "code" && canRemember && (
          <>
            <label className="field"><span>Its passphrase (optional)</span>
              <input type="password" autoComplete="off" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} placeholder="Checked on that computer, then kept here encrypted" /></label>
            <label className="fine"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember its passphrase, so unlocking the default brain unlocks it too</label>
          </>
        )}
        {mode === "code" && <p className="fine">Nothing of it is copied here but its index (titles, dates, tags, links). Its texts, searches and changes go to that computer, so they need it on; lists keep working from the index while it's off.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row"><button className="btn-primary" disabled={busy || !(mode === "code" ? code.trim() : folder.trim())}>{mode === "code" ? "Connect" : "Add"}</button></div>
      </form>
      <ShareBrains brains={list.filter((b) => !b.remote)} />
    </div>
  );
}

/** Connection codes: let another computer's llacer use one of this computer's brains. */
function ShareBrains({ brains }: { brains: BrainStatus[] }) {
  const [data, setData] = useState<LinksResponse | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [brain, setBrain] = useState(brains.find((b) => b.default)?.id ?? brains[0]?.id ?? "");
  const [made, setMade] = useState<LinkCreated | null>(null);
  const [copied, setCopied] = useState("");
  useEffect(() => { api.links.list().then(setData, (err) => setError(err.message)); }, []);
  if (!brains.length) return null;

  async function make(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const r = await api.links.create({ name: name.trim(), brain });
      setMade(r);
      setName("");
      setData(await api.links.list());
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(code);
    } catch {
      setError("Couldn't copy here; select the code and copy it.");
    }
  }
  const lanReady = data?.addresses.some((a) => !a.url.startsWith("http://127.0.0.1"));

  return (
    <section className="add-brain share-brains">
      <h4 className="section-label">Let another computer connect</h4>
      <p className="fine">A connection code lets another computer's llacer read and change one brain here. Treat it like a password.</p>
      {data && !lanReady && <p className="fine warn">Only another llacer on this computer can use a code now. For other computers, set <code>LLACER_LINK_LISTEN</code> (a port, like 4824) or remote access, then restart llacer.</p>}
      {!!data?.links.length && (
        <ul className="plain links">
          {data.links.map((l) => (
            <li key={l.id} className="brain-row">
              <span>{l.name}</span>
              <span className="fine">{brains.find((b) => b.id === l.brain)?.name ?? l.brain} · {l.last_used ? `used ${since(l.last_used)}` : "never used"}</span>
              <button type="button" className="linkbtn danger" onClick={async () => {
                if (!confirm(`Cut off "${l.name}"? It won't be able to connect any more.`)) return;
                try { setData(await api.links.remove(l.id)); } catch (err) { setError((err as Error).message); }
              }}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <form className="link-form" onSubmit={make}>
        <label className="field"><span>For</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Home PC" /></label>
        {brains.length > 1 && (
          <label className="field"><span>Brain</span>
            <select value={brain} onChange={(e) => setBrain(e.target.value)}>
              {brains.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></label>
        )}
        <div className="row"><button className="btn-ghost">New connection code</button></div>
      </form>
      {made && (
        <div className="codes" role="status">
          <p className="fine">Paste one of these into Manage brains → <b>On another computer</b> there. It's shown only now.</p>
          {made.codes.map((c) => (
            <div key={c.code} className="code-row">
              <small className="fine">{c.label}</small>
              <div className="code-line">
                <code className="mono">{c.code}</code>
                <button type="button" className="btn-ghost" onClick={() => copy(c.code)}>{copied === c.code ? "Copied" : "Copy"}</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
