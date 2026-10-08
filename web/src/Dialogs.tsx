// The unlock dialog (a passkey check when away from the PC, then the vault passphrase) and the
// peek sheet a chip opens.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, passkeys, PasskeyNeeded, type Access, type Peek } from "./api.ts";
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
 * Asks for the vault passphrase (not the sign-in code). On the PC it goes straight to llacer.
 * From another device, a passkey check comes first (it counts for a minute), and the unlock
 * lasts the shorter remote window.
 */
export function UnlockDialog({ reason, access, onClose, onUnlocked }: { reason?: string; access?: Access; onClose(): void; onUnlocked(): void }) {
  const remote = access?.where === "remote" ? access : null;
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [freshUntil, setFreshUntil] = useState(() => (remote ? Date.now() + remote.passkey_fresh_seconds * 1000 : Infinity));
  const [options, setOptions] = useState<Awaited<ReturnType<typeof passkeys.prepareSignIn>> | null>(null);
  const [now, setNow] = useState(Date.now());
  const input = useRef<HTMLInputElement>(null);
  // Leave a few seconds to type: a check about to run out is asked for again.
  const needPasskey = !!remote && freshUntil - now < 10_000;

  useEffect(() => {
    if (!remote) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [!!remote]);
  useEffect(() => {
    if (!needPasskey) { input.current?.focus(); return; }
    let live = true;
    setOptions(null);
    passkeys.prepareSignIn().then((o) => live && setOptions(o), (err) => live && setError(err.message));
    return () => { live = false; };
  }, [needPasskey]);

  async function confirm() {
    if (!options || busy) return;
    setBusy(true);
    setError("");
    try {
      await passkeys.signIn(options);
      setFreshUntil(Date.now() + 60_000);
      setNow(Date.now());
    } catch (err) {
      setError((err as Error).message);
      passkeys.prepareSignIn().then(setOptions, () => {});
    } finally {
      setBusy(false);
    }
  }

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
      if (err instanceof PasskeyNeeded) setFreshUntil(0);
      setError((err as Error).message);
      setBusy(false);
      input.current?.select();
    }
  }

  const left = Math.max(0, Math.round((freshUntil - now) / 1000));
  return (
    <Modal label="Unlock private data" onClose={onClose}>
      <form className="unlock" onSubmit={submit}>
        <h2>Unlock private data</h2>
        {reason && <p className="reason">{reason}</p>}
        {needPasskey ? (
          <>
            <p><b>Step 1 of 2:</b> confirm it's you with your passkey. You're away from the PC, so llacer checks each time.</p>
            {error && <p className="error" role="alert">{error}</p>}
            <div className="row">
              <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary" onClick={confirm} disabled={busy || !options}>{busy ? "Checking…" : "Confirm with passkey"}</button>
            </div>
          </>
        ) : (
          <>
            {remote && <p className="fine">✓ Passkey confirmed. <b>Step 2 of 2</b>, within {left} s.</p>}
            <p>Enter your <b>vault passphrase</b>, the one you chose for private entries. It isn't the sign-in code from <code>brain serve</code>.</p>
            <label className="field">
              <span>Vault passphrase</span>
              <input ref={input} type="password" name="passphrase" autoComplete="current-password" value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)} required aria-invalid={!!error} />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <p className="fine">
              {remote
                ? `It goes to llacer on your PC over HTTPS and is never sent to Claude. Private data locks again after ${remote.unlock_minutes} minute${remote.unlock_minutes === 1 ? "" : "s"}, or when you lock it.`
                : "It stays on this PC and is never sent to Claude. Private data locks again after a while, or when you lock it."}
            </p>
            <div className="row">
              <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
              <button className="btn-primary" disabled={busy || !passphrase}>{busy ? "Unlocking…" : "Unlock"}</button>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}

export const TYPE_NAMES: Record<string, string> = { people: "Person", places: "Place", orgs: "Organization", projects: "Project", pets: "Pet" };

/** A quick look at what a chip points to; "Open in Explore" shows the full record. */
export function PeekSheet({ target, label, onClose, onUnlock, onExplore }: { target: LinkTarget; label: string; onClose(): void; onUnlock(): void; onExplore(): void }) {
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
      <div className="row">
        <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
        {!error && <button type="button" className="btn-primary" onClick={onExplore}>Open in Explore</button>}
      </div>
    </Modal>
  );
}
