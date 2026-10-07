// The unlock dialog (the vault passphrase, typed here) and the peek sheet a chip opens.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type Peek } from "./api.ts";
import type { LinkTarget } from "./Markdown.tsx";

function Modal({ label, onClose, children, className = "" }: { label: string; onClose(): void; children: ReactNode; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`sheet ${className}`} role="dialog" aria-modal="true" aria-label={label}>
        <div className="grab" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}

/**
 * Asks for the vault passphrase (not the sign-in code). It goes to llacer on this PC over the
 * local connection; passkeys come with remote access.
 */
export function UnlockDialog({ reason, onClose, onUnlocked }: { reason?: string; onClose(): void; onUnlocked(): void }) {
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!passphrase || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.unlock(passphrase);
      setPassphrase("");
      onUnlocked();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      input.current?.select();
    }
  }

  return (
    <Modal label="Unlock private data" onClose={onClose}>
      <form className="unlock" onSubmit={submit}>
        <h2>Unlock private data</h2>
        {reason && <p className="reason">{reason}</p>}
        <p>Enter your <b>vault passphrase</b>, the one you chose for private entries. It isn't the sign-in code from <code>brain serve</code>.</p>
        <label className="field">
          <span>Vault passphrase</span>
          <input ref={input} type="password" name="passphrase" autoComplete="current-password" value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)} required aria-invalid={!!error} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="fine">It stays on this PC and is never sent to Claude. Private data locks again after a while, or when you lock it.</p>
        <div className="row">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy || !passphrase}>{busy ? "Unlocking…" : "Unlock"}</button>
        </div>
      </form>
    </Modal>
  );
}

const TYPE_NAMES: Record<string, string> = { people: "Person", places: "Place", orgs: "Organization", projects: "Project", pets: "Pet" };

/** A quick look at what a chip points to. Explore (with the full record) comes later. */
export function PeekSheet({ target, label, onClose, onUnlock }: { target: LinkTarget; label: string; onClose(): void; onUnlock(): void }) {
  const [peek, setPeek] = useState<Peek | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api.peek(`${target.kind}/${target.id}`).then((p) => live && setPeek(p), (err) => live && setError(err.message === "Not found." ? "llacer doesn't have this (any more)." : err.message));
    return () => { live = false; };
  }, [target.kind, target.id]);

  const type = peek?.kind === "entry" ? (peek.private ? "private" : "entry") : peek?.type;
  const kind = peek?.kind === "entry" ? (peek.private ? "Private entry" : "Journal entry") : TYPE_NAMES[peek?.type ?? ""] ?? peek?.type;
  const meta = peek ? [kind, peek.meta].filter(Boolean).join(" · ") : error ? "" : "Loading…";
  return (
    <Modal label={peek?.title ?? label} onClose={onClose} className="peek">
      <div className="peek-head">
        <span className={`avatar c-${type ?? "none"}`} aria-hidden="true">{(peek?.title ?? label).slice(0, 1).toUpperCase()}</span>
        <div>
          <h2>{peek?.title ?? label}</h2>
          <span className="meta">{meta}</span>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {peek?.locked && (
        <div className="banner lock">◌ This entry is private. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button> to read it.</div>
      )}
      {peek?.text && <p className="peek-text">{peek.text}</p>}
      {peek && !peek.text && !peek.locked && <p className="muted">Nothing written here yet.</p>}
      <div className="row"><button type="button" className="btn-ghost" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
