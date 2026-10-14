// The unlock dialog (passkey + PIN, or the vault passphrase after a passkey check when away), the
// peek sheet a chip opens, (on the PC) the QR code that adds a passkey on another device, and the
// vaults manager.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, passkeys, passkeyUnlock, PasskeyNeeded, type Access, type VaultStatus, type PasskeyUnlockState, type Peek, type UnlockResponse } from "./api.ts";
import { ManageVaults } from "./Vaults.tsx";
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
 * Unlocks private data. With a passkey set up to unlock here: the passkey and the llacer PIN
 * (from another device that's also the passkey check). Otherwise, or as recovery, the vault
 * passphrase: on the PC it goes straight to llacer; from another device a passkey check comes
 * first (it counts for a minute), and the unlock lasts the shorter remote window. Setting up a
 * passkey happens here too: it needs the vault passphrase once.
 */
export function UnlockDialog({ reason, access, vaults = [], onClose, onUnlocked, onProgress }: {
  reason?: string; access?: Access;
  /** Every vault: a passphrase opens all that share it, then the dialog asks for the rest one by one. */
  vaults?: VaultStatus[];
  onClose(): void; onUnlocked(): void;
  /** Some vaults unlocked, others need their own passphrase (the dialog stays open). */
  onProgress?(): void;
}) {
  const remote = access?.where === "remote" ? access : null;
  /** Vaults on other computers still locked: the passphrase goes to their servers too. */
  const elsewhere = vaults.filter((b) => b.remote && b.private_tier === "locked" && b.open).map((b) => b.name);
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** The vault still to unlock after the first passphrase opened others, and what happened so far. */
  const [next, setNext] = useState<{ vault: string; done: string; canRemember: boolean } | null>(null);
  const [remember, setRemember] = useState(true);
  const nameOf = (id: string) => vaults.find((b) => b.id === id)?.name ?? id;
  const [busy, setBusy] = useState(false);
  const [freshUntil, setFreshUntil] = useState(() => (remote ? Date.now() + remote.passkey_fresh_seconds * 1000 : Infinity));
  const [options, setOptions] = useState<Awaited<ReturnType<typeof passkeys.prepareSignIn>> | null>(null);
  const [now, setNow] = useState(Date.now());
  const input = useRef<HTMLInputElement>(null);
  /** Passkey unlock here, and which way the dialog asks (null: still finding out). */
  const [pk, setPk] = useState<PasskeyUnlockState | null>(null);
  const [mode, setMode] = useState<"passkey" | "passphrase" | "setup" | null>(null);
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [deviceName, setDeviceName] = useState("This PC");
  /** Setting up: also require a llacer PIN (off: the device's own check is enough). */
  const [withPin, setWithPin] = useState(false);
  /** A passkey whose PIN is being added, changed or removed, and the PINs typed for it. */
  const [pinFor, setPinFor] = useState<{ id: string; name: string; has: boolean; remove: boolean } | null>(null);
  const [curPin, setCurPin] = useState("");
  const usable = (s: PasskeyUnlockState | null) => !!s && s.available && passkeys.supported() && s.passkeys.some((p) => p.here);
  // Leave a few seconds to type: a check about to run out is asked for again.
  const needPasskey = mode === "passphrase" && !!remote && freshUntil - now < 10_000;

  const loadPk = (then?: (s: PasskeyUnlockState | null) => void) =>
    passkeyUnlock.state().then((s) => { setPk(s); then?.(s); }, () => { setPk(null); then?.(null); });
  useEffect(() => { loadPk((s) => setMode(usable(s) ? "passkey" : "passphrase")); }, []);
  useEffect(() => {
    if (!remote) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [!!remote]);
  useEffect(() => {
    if (!mode) return;
    if (!needPasskey) { input.current?.focus(); return; }
    let live = true;
    setOptions(null);
    passkeys.prepareSignIn().then((o) => live && setOptions(o), (err) => live && setError(err.message));
    return () => { live = false; };
  }, [needPasskey, mode]);

  function switchTo(m: "passkey" | "passphrase" | "setup") {
    setMode(m);
    setError("");
    setNotice("");
  }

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

  /** After an unlock: done, or ask for the vaults that use another passphrase. */
  function unlockedSome(r: UnlockResponse) {
    if (r.still_locked?.length) {
      const notes = [
        `${(r.unlocked ?? []).map(nameOf).join(", ")} unlocked.`,
        r.forgotten?.length ? `The remembered passphrase of ${r.forgotten.map(nameOf).join(", ")} no longer works.` : "",
        r.unreachable?.length ? `${r.unreachable.map(nameOf).join(", ")} can't be reached right now.` : "",
      ].filter(Boolean).join(" ");
      const ask = r.still_locked.find((id) => !r.unreachable?.includes(id));
      if (!ask) { onUnlocked(); return; }
      setNext({ vault: ask, done: notes, canRemember: !!r.can_remember });
      setMode("passphrase");
      setBusy(false);
      onProgress?.();
      input.current?.focus();
      return;
    }
    onUnlocked();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!passphrase || busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await api.unlock(passphrase, next?.vault, next ? remember : undefined);
      setPassphrase("");
      unlockedSome(r);
    } catch (err) {
      if (err instanceof PasskeyNeeded) setFreshUntil(0);
      setError((err as Error).message);
      setBusy(false);
      input.current?.select();
    }
  }

  async function submitPin(e: FormEvent) {
    e.preventDefault();
    if ((pinNeeded === "always" && !pin) || busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await passkeyUnlock.unlock(pin);
      setPin("");
      unlockedSome(r);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      // Five wrong PINs remove the passkey's unlock: then it's the passphrase.
      loadPk((s) => { if (!usable(s)) setMode("passphrase"); });
      input.current?.select();
    }
  }

  async function setUp(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (withPin && !/^\d{4,12}$/.test(pin)) { setError("Choose a PIN of 4 to 12 digits."); return; }
    if (withPin && pin !== pin2) { setError("The PINs don't match."); return; }
    setBusy(true);
    setError("");
    try {
      const r = await passkeyUnlock.setUp({ name: remote ? undefined : deviceName.trim() || undefined, pin: withPin ? pin : "", passphrase });
      setPassphrase("");
      setPin("");
      setPin2("");
      await loadPk();
      setMode("passkey");
      setNotice(`✓ "${r.name}" is set up. Unlock with it${withPin ? " and your PIN" : ""} now, and from now on.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function savePin(e: FormEvent) {
    e.preventDefault();
    if (!pinFor || busy) return;
    if (!pinFor.remove && !/^\d{4,12}$/.test(pin)) { setError("Choose a PIN of 4 to 12 digits."); return; }
    if (!pinFor.remove && pin !== pin2) { setError("The PINs don't match."); return; }
    setBusy(true);
    setError("");
    try {
      const r = await passkeyUnlock.changePin(pinFor.id, curPin, pinFor.remove ? "" : pin);
      setNotice(r.pin ? `✓ "${r.name}" now asks for its llacer PIN.` : `✓ "${r.name}" no longer asks for a llacer PIN.`);
      setPinFor(null);
      setCurPin("");
      setPin("");
      setPin2("");
      await loadPk();
    } catch (err) {
      setError((err as Error).message);
      // Five wrong PINs remove the passkey's unlock.
      await loadPk();
    } finally {
      setBusy(false);
    }
  }

  function editPin(p: { id: string; name: string; pin: boolean }, remove: boolean) {
    setPinFor({ id: p.id, name: p.name, has: p.pin, remove });
    setCurPin("");
    setPin("");
    setPin2("");
    setError("");
    setNotice("");
  }

  async function remove(id: string) {
    setError("");
    try {
      await passkeyUnlock.remove(id);
      await loadPk();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const left = Math.max(0, Math.round((freshUntil - now) / 1000));
  const canSetUp = !!pk?.available && passkeys.supported() && !next;
  const here = pk?.passkeys.filter((p) => p.here) ?? [];
  /** Whether unlocking asks for a llacer PIN: every passkey here has one, some do, or none. */
  const pinNeeded = here.every((p) => p.pin) ? "always" : here.some((p) => p.pin) ? "some" : "never";
  const elsewhereNote = elsewhere.length > 0 && ` ${elsewhere.join(" and ")} ${elsewhere.length === 1 ? "is" : "are"} on another computer: the passphrase goes to it over the encrypted link, and it unlocks there.`;
  return (
    <Modal label="Unlock private data" onClose={onClose}>
      <div className="unlock">
        <h2>{mode === "setup" ? (here.length ? "Passkeys" : "Unlock with a passkey") : "Unlock private data"}</h2>
        {reason && mode !== "setup" && <p className="reason">{reason}</p>}
        {mode === null ? null : mode === "passkey" ? (
          <form onSubmit={submitPin}>
            {notice && <p className="fine">{notice}</p>}
            <p>
              {pinNeeded === "never" ? "Confirm with your passkey" : pinNeeded === "always" ? <>Type your <b>llacer PIN</b>, then confirm with your passkey</> : <>Type the passkey's <b>llacer PIN</b> if it has one, then confirm with it</>}
              {here.length === 1 ? <> (<b>{here[0].name}</b>)</> : null} when your device asks.
            </p>
            {pinNeeded !== "never" && (
              <label className="field">
                <span>llacer PIN{pinNeeded === "some" ? " (if this passkey has one)" : ""}</span>
                <input ref={input} type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} required={pinNeeded === "always"} aria-invalid={!!error} autoFocus />
              </label>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <p className="fine">
              {remote
                ? `Private data locks again after ${remote.unlock_minutes} minute${remote.unlock_minutes === 1 ? "" : "s"}, or when you lock it. `
                : "Private data locks again after a while, or when you lock it. "}
              {pinNeeded === "never" ? "Your keys are never sent to Claude." : "Neither the PIN nor your keys are sent to Claude."}{" "}
              <button type="button" className="linkbtn" onClick={() => switchTo("passphrase")}>Use your passphrase instead</button>
            </p>
            <div className="row">
              <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
              <button className="btn-primary" autoFocus={pinNeeded === "never"} disabled={busy || (pinNeeded === "always" && !pin)}>{busy ? "Unlocking…" : "Unlock with passkey"}</button>
            </div>
          </form>
        ) : mode === "setup" && pinFor ? (
          <form onSubmit={savePin}>
            <p>{pinFor.remove ? <>Stop asking for a llacer PIN with <b>{pinFor.name}</b>? Unlocking then takes only the passkey and your device's own check.</>
              : <>{pinFor.has ? "Change" : "Add"} the llacer PIN of <b>{pinFor.name}</b>. It's llacer's own, typed here, besides your device's PIN, face or fingerprint.</>}</p>
            {pinFor.has && (
              <label className="field">
                <span>Current llacer PIN</span>
                <input ref={input} type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={curPin}
                  onChange={(e) => setCurPin(e.target.value.replace(/\D/g, ""))} required autoFocus />
              </label>
            )}
            {!pinFor.remove && (
              <>
                <label className="field">
                  <span>New llacer PIN (4–12 digits)</span>
                  <input type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="new-password" value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} required autoFocus={!pinFor.has} />
                </label>
                <label className="field">
                  <span>Repeat the PIN</span>
                  <input type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="new-password" value={pin2}
                    onChange={(e) => setPin2(e.target.value.replace(/\D/g, ""))} required />
                </label>
              </>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <p className="fine">Then confirm with the passkey when your device asks.</p>
            <div className="row">
              <button type="button" className="btn-ghost" onClick={() => { setPinFor(null); setError(""); }}>Back</button>
              <button className="btn-primary" disabled={busy || (pinFor.has && !curPin) || (!pinFor.remove && (!pin || !pin2))}>
                {busy ? "Saving…" : pinFor.remove ? "Remove the PIN" : "Save the PIN"}
              </button>
            </div>
          </form>
        ) : mode === "setup" ? (
          <form onSubmit={setUp}>
            {notice && <p className="fine">{notice}</p>}
            {pk && pk.passkeys.length > 0 && (
              <ul className="passkey-list">
                {pk.passkeys.map((p) => (
                  <li key={`${p.rp_id}:${p.id}`}>
                    <b>{p.name}</b> <span className="fine">{p.rp_id === "localhost" ? "this PC" : p.rp_id} · {p.pin ? "llacer PIN" : "no PIN"} · last used {p.last_used?.slice(0, 10) ?? "never"}</span>
                    <span className="passkey-actions">
                      {p.here && <button type="button" className="linkbtn" onClick={() => editPin(p, false)}>{p.pin ? "Change PIN" : "Add PIN"}</button>}
                      {p.here && p.pin && <button type="button" className="linkbtn" onClick={() => editPin(p, true)}>Remove PIN</button>}
                      {!remote && <button type="button" className="linkbtn" onClick={() => remove(p.id)}>Remove</button>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {here.length > 0 && <h3 className="fine">Set up another passkey</h3>}
            <p>
              {remote
                ? <>Unlock from this device with the passkey it signs in with (<b>{remote.passkey}</b>), instead of typing the passphrase.</>
                : <>Unlock on this PC with a passkey (Windows Hello, or a security key), instead of typing the passphrase.</>}
              {" "}Your passphrase stays the way to recover: keep it somewhere safe.
            </p>
            {!remote && (
              <label className="field">
                <span>Name it</span>
                <input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={60} />
              </label>
            )}
            <label className="fine">
              <input type="checkbox" checked={withPin} onChange={(e) => setWithPin(e.target.checked)} /> Also ask for a llacer PIN. Your device
              already checks its own PIN, face or fingerprint; a llacer PIN also stops someone who knows that one
              {remote ? "" : " (on a PC, Windows Hello's PIN is your Windows sign-in PIN)"}. You can add or remove it later.
            </label>
            {withPin && (
              <>
                <label className="field">
                  <span>New llacer PIN (4–12 digits, not your device's PIN)</span>
                  <input ref={input} type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="new-password" value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} required />
                </label>
                <label className="field">
                  <span>Repeat the PIN</span>
                  <input type="password" inputMode="numeric" pattern="[0-9]*" autoComplete="new-password" value={pin2}
                    onChange={(e) => setPin2(e.target.value.replace(/\D/g, ""))} required />
                </label>
              </>
            )}
            <label className="field">
              <span>Your vault passphrase (the one you unlock with today; needed once)</span>
              <input type="password" autoComplete="current-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} required />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            {withPin && <p className="fine">Five wrong PINs in a row and the passkey stops unlocking; the passphrase sets it up again.</p>}
            <div className="row">
              <button type="button" className="btn-ghost" onClick={() => switchTo(usable(pk) ? "passkey" : "passphrase")}>Back</button>
              <button className="btn-primary" disabled={busy || (withPin && (!pin || !pin2)) || !passphrase}>{busy ? "Setting up…" : "Set up with passkey"}</button>
            </div>
          </form>
        ) : needPasskey ? (
          <>
            <p><b>Step 1 of 2:</b> confirm it's you with your passkey. You're away from the PC, so llacer checks each time.</p>
            {error && <p className="error" role="alert">{error}</p>}
            <div className="row">
              <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
              <button type="button" className="btn-primary" onClick={confirm} disabled={busy || !options}>{busy ? "Checking…" : "Confirm with passkey"}</button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            {remote && <p className="fine">✓ Passkey confirmed. <b>Step 2 of 2</b>, within {left} s.</p>}
            {next ? (
              <p>✓ {next.done} <b>{nameOf(next.vault)}</b> uses a different passphrase: enter it to unlock that vault too, or skip it.</p>
            ) : (
              <p>Enter your <b>vault passphrase</b>, the one you chose for private entries. It isn't the sign-in code from <code>llacer serve</code>.{vaults.length > 1 ? " It unlocks every vault that uses it." : ""}</p>
            )}
            <label className="field">
              <span>{next ? `Passphrase for ${nameOf(next.vault)}` : "Vault passphrase"}</span>
              <input ref={input} type="password" name="passphrase" autoComplete="current-password" value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)} required aria-invalid={!!error} />
            </label>
            {next?.canRemember && (
              <label className="fine"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember this passphrase (kept encrypted under the default vault's key, so unlocking it unlocks {nameOf(next.vault)} too)</label>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <p className="fine">
              {remote
                ? `It goes to llacer on your PC over HTTPS and is never sent to Claude. Private data locks again after ${remote.unlock_minutes} minute${remote.unlock_minutes === 1 ? "" : "s"}, or when you lock it.`
                : "It stays on this PC and is never sent to Claude. Private data locks again after a while, or when you lock it."}
              {elsewhereNote}
            </p>
            {!next && (usable(pk)
              ? <p className="fine"><button type="button" className="linkbtn" onClick={() => switchTo("passkey")}>Unlock with your passkey instead</button></p>
              : canSetUp
                ? <p className="fine">Tired of typing it? <button type="button" className="linkbtn" onClick={() => switchTo("setup")}>Unlock with a passkey instead</button></p>
                : pk?.localhost_url && passkeys.supported()
                  ? <p className="fine">To unlock with a passkey, <a href={pk.localhost_url}>open llacer at localhost</a> (passkeys need a host name).</p>
                  : null)}
            <div className="row">
              <button type="button" className="btn-ghost" onClick={next ? onUnlocked : onClose}>{next ? "Skip" : "Cancel"}</button>
              <button className="btn-primary" disabled={busy || !passphrase}>{busy ? "Unlocking…" : next ? `Unlock ${nameOf(next.vault)}` : "Unlock"}</button>
            </div>
          </form>
        )}
        {mode === "passkey" && canSetUp && (
          <p className="fine"><button type="button" className="linkbtn" onClick={() => switchTo("setup")}>Manage passkeys</button></p>
        )}
      </div>
    </Modal>
  );
}

/** Register, rename, enable and unregister vaults (this PC only). */
export function ManageVaultsDialog({ onClose, onChanged }: { onClose(): void; onChanged(): void }) {
  return (
    <Modal label="Vaults" onClose={onClose} className="wide">
      <h2>Vaults</h2>
      <p className="fine">Separate vaults (personal, work, demo…). Enabled vaults are read together unless a tab picks others; new entries go to the default vault (★).</p>
      <ManageVaults onChanged={onChanged} />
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
 * On the PC: `llacer passkey add` in the web app. Makes a one-time link to the public origin and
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
            {expired ? "This code has expired. Make a new one." : <>Works once, for the next <b>{clock}</b>, while <code>llacer serve</code> is running. A new code replaces this one.</>}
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
