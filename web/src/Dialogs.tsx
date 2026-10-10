// The unlock dialog (a passkey check when away from the PC, then the vault passphrase), the
// peek sheet a chip opens, (on the PC) the QR code that adds a passkey on another device, and the
// brains manager.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, passkeys, PasskeyNeeded, type Access, type BrainStatus, type Peek } from "./api.ts";
import { ManageBrains } from "./Brains.tsx";
import { encodeQr, qrToSvgPath } from "../../src/shared/qr.ts";
import type { LinkTarget } from "./Markdown.tsx";

export function Modal({ label, onClose, children, className = "" }: { label: string; onClose(): void; children: ReactNode; className?: string }) {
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
export function UnlockDialog({ reason, access, brains = [], onClose, onUnlocked, onProgress }: {
  reason?: string; access?: Access;
  /** Every brain: a passphrase opens all that share it, then the dialog asks for the rest one by one. */
  brains?: BrainStatus[];
  onClose(): void; onUnlocked(): void;
  /** Some brains unlocked, others need their own passphrase (the dialog stays open). */
  onProgress?(): void;
}) {
  const remote = access?.where === "remote" ? access : null;
  /** Brains on other computers still locked: the passphrase goes to their servers too. */
  const elsewhere = brains.filter((b) => b.remote && b.private_tier === "locked" && b.open).map((b) => b.name);
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  /** The brain still to unlock after the first passphrase opened others, and what happened so far. */
  const [next, setNext] = useState<{ brain: string; done: string; canRemember: boolean } | null>(null);
  const [remember, setRemember] = useState(true);
  const nameOf = (id: string) => brains.find((b) => b.id === id)?.name ?? id;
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
      const r = await api.unlock(passphrase, next?.brain, next ? remember : undefined);
      setPassphrase("");
      if (r.still_locked?.length) {
        const notes = [
          `${(r.unlocked ?? []).map(nameOf).join(", ")} unlocked.`,
          r.forgotten?.length ? `The remembered passphrase of ${r.forgotten.map(nameOf).join(", ")} no longer works.` : "",
          r.unreachable?.length ? `${r.unreachable.map(nameOf).join(", ")} can't be reached right now.` : "",
        ].filter(Boolean).join(" ");
        const ask = r.still_locked.find((id) => !r.unreachable?.includes(id));
        if (!ask) { onUnlocked(); return; }
        setNext({ brain: ask, done: notes, canRemember: !!r.can_remember });
        setBusy(false);
        onProgress?.();
        input.current?.focus();
        return;
      }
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
            {next ? (
              <p>✓ {next.done} <b>{nameOf(next.brain)}</b> uses a different passphrase: enter it to unlock that brain too, or skip it.</p>
            ) : (
              <p>Enter your <b>vault passphrase</b>, the one you chose for private entries. It isn't the sign-in code from <code>brain serve</code>.{brains.length > 1 ? " It unlocks every brain that uses it." : ""}</p>
            )}
            <label className="field">
              <span>{next ? `Passphrase for ${nameOf(next.brain)}` : "Vault passphrase"}</span>
              <input ref={input} type="password" name="passphrase" autoComplete="current-password" value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)} required aria-invalid={!!error} />
            </label>
            {next?.canRemember && (
              <label className="fine"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember this passphrase (kept encrypted under the default brain's key, so unlocking it unlocks {nameOf(next.brain)} too)</label>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <p className="fine">
              {remote
                ? `It goes to llacer on your PC over HTTPS and is never sent to Claude. Private data locks again after ${remote.unlock_minutes} minute${remote.unlock_minutes === 1 ? "" : "s"}, or when you lock it.`
                : "It stays on this PC and is never sent to Claude. Private data locks again after a while, or when you lock it."}
              {elsewhere.length > 0 && ` ${elsewhere.join(" and ")} ${elsewhere.length === 1 ? "is" : "are"} on another computer: the passphrase goes to it over the encrypted link, and it unlocks there.`}
            </p>
            <div className="row">
              <button type="button" className="btn-ghost" onClick={next ? onUnlocked : onClose}>{next ? "Skip" : "Cancel"}</button>
              <button className="btn-primary" disabled={busy || !passphrase}>{busy ? "Unlocking…" : next ? `Unlock ${nameOf(next.brain)}` : "Unlock"}</button>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}

/** Register, rename, enable and unregister brains (this PC only). */
export function ManageBrainsDialog({ onClose, onChanged }: { onClose(): void; onChanged(): void }) {
  return (
    <Modal label="Brains" onClose={onClose} className="wide">
      <h2>Brains</h2>
      <p className="fine">Separate vaults (personal, work, demo…). Enabled brains are read together unless a tab picks others; new entries go to the default brain (★).</p>
      <ManageBrains onChanged={onChanged} />
      <div className="row"><button type="button" className="btn-ghost" onClick={onClose}>Done</button></div>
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

/**
 * On the PC: `brain passkey add` in the web app. Makes a one-time link to the public origin and
 * shows it as a QR code for the phone's camera. The link is a secret, so it lives only in this
 * dialog's state: it isn't logged, stored or kept after closing.
 */
export function AddDeviceDialog({ origin, onClose }: { origin: string; onClose(): void }) {
  const [name, setName] = useState("");
  const [link, setLink] = useState<{ url: string; expires: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  const qr = useMemo(() => {
    if (!link) return null;
    const grid = encodeQr(link.url);
    return { size: grid.length + 8, path: qrToSvgPath(grid) };
  }, [link?.url]);

  useEffect(() => {
    if (!link) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [link]);

  async function make(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const r = await api.passkeyLink(name.trim() || undefined);
      setLink({ url: r.url, expires: Date.parse(r.expires) });
      setNow(Date.now());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setError("Couldn't copy. Select the link and copy it instead.");
    }
  }

  const left = link ? Math.max(0, Math.round((link.expires - now) / 1000)) : 0;
  const expired = !!link && left === 0;
  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return (
    <Modal label="Add a device" onClose={onClose} className="adddevice">
      <h2>Add a device</h2>
      {!link ? (
        <form className="unlock" onSubmit={make}>
          <p>Add a passkey on a phone or laptop so it can use llacer at <b>{origin.replace(/^https:\/\//, "")}</b>. You'll get a code to scan, good once for 10 minutes.</p>
          <label className="field">
            <span>Device name (optional)</span>
            <input type="text" name="device" value={name} maxLength={60} autoComplete="off" placeholder="Maya's phone" onChange={(e) => setName(e.target.value)} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="row">
            <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={busy}>{busy ? "Making…" : "Show code"}</button>
          </div>
        </form>
      ) : (
        <>
          <p>Scan this with the device's camera{name.trim() ? <> (<b>{name.trim()}</b>)</> : null}, with the VPN on if you're away from home. It opens llacer and asks to save a passkey.</p>
          {qr && (
            <svg className={`qr${expired ? " expired" : ""}`} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="QR code of the one-time link" shapeRendering="crispEdges">
              <rect width={qr.size} height={qr.size} fill="#fff" />
              <path d={qr.path} fill="#000" />
            </svg>
          )}
          <p className={`fine${expired ? " error" : ""}`} role="status">
            {expired ? "This code has expired. Make a new one." : <>Works once, for the next <b>{clock}</b>, while <code>brain serve</code> is running. A new code replaces this one.</>}
          </p>
          {!expired && (
            <details className="linkout">
              <summary>Can't scan? Use the link</summary>
              <p className="linktext">{link.url}</p>
              <button type="button" className="linkbtn" onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
            </details>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="row">
            <button type="button" className="btn-ghost" onClick={() => void make()} disabled={busy}>{busy ? "Making…" : "New code"}</button>
            <button type="button" className="btn-primary" onClick={onClose}>Done</button>
          </div>
        </>
      )}
    </Modal>
  );
}
