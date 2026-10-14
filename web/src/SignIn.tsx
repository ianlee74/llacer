// Signing in. On the PC: the code from `llacer serve` (its launch link sets it for you). From
// another device: a passkey, added once with the link `llacer passkey add` prints (/enroll#…).
import { useEffect, useState, type FormEvent } from "react";
import { api, passkeys, type AuthState } from "./api.ts";

export function SignIn() {
  const [state, setState] = useState<AuthState | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.auth().then(setState, (err) => setError(err.message));
  }, []);
  if (!state && !error) return <div className="app" />;
  return state?.where === "remote" ? <PasskeySignIn state={state} /> : <CodeSignIn />;
}

function CodeSignIn() {
  const failed = new URLSearchParams(location.search).get("signin") === "failed";
  return (
    <div className="app">
      <form className="signin" method="get" action="/signin">
        <h1>Sign in to llacer</h1>
        <p>Open the link <code>llacer serve</code> printed, or enter the <b>sign-in code</b> from it (the part after <code>t=</code>). This browser stays signed in.</p>
        <p className="fine">This isn't your vault passphrase. That one only unlocks private entries, later.</p>
        {failed && <p className="error">That code didn't match. Copy it from the <code>llacer serve</code> window.</p>}
        <label className="field">
          <span>Sign-in code</span>
          <input name="t" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="e.g. 3f9a…" required autoFocus />
        </label>
        <button className="btn-primary">Sign in</button>
      </form>
    </div>
  );
}

function PasskeySignIn({ state }: { state: AuthState }) {
  const [options, setOptions] = useState<Awaited<ReturnType<typeof passkeys.prepareSignIn>> | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const none = state.passkeys === 0;
  useEffect(() => {
    if (!none && passkeys.supported()) passkeys.prepareSignIn().then(setOptions, (err) => setError(err.message));
  }, [none]);

  async function signIn() {
    if (!options) return;
    setBusy(true);
    setError("");
    try {
      await passkeys.signIn(options);
      location.replace("/");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      passkeys.prepareSignIn().then(setOptions, () => {});
    }
  }

  return (
    <div className="app">
      <div className="signin">
        <h1>Sign in to llacer</h1>
        {!passkeys.supported()
          ? <p className="error">This browser doesn't support passkeys. Use a current Safari, Chrome, Edge or Firefox.</p>
          : none
            ? <p>No passkeys yet. On the PC, run <code>llacer passkey add</code> and open the link it prints on this device.</p>
            : <p>Use the passkey you added for llacer on this device (or one synced to it).</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {!none && passkeys.supported() && (
          <button type="button" className="btn-primary" onClick={signIn} disabled={busy || !options}>{busy ? "Checking…" : "Sign in with passkey"}</button>
        )}
        <p className="fine">New device? Run <code>llacer passkey add</code> on the PC for a one-time link.</p>
      </div>
    </div>
  );
}

/** The page `llacer passkey add`'s link opens: adds a passkey on this device and signs it in. */
export function Enroll() {
  const token = location.hash.slice(1);
  const [options, setOptions] = useState<Awaited<ReturnType<typeof passkeys.prepareEnroll>>["options"] | null>(null);
  const [name, setName] = useState(guessDevice);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<AuthState | null>(null);
  useEffect(() => {
    api.auth().then((s) => {
      setState(s);
      if (s.where === "remote" && token && passkeys.supported()) {
        passkeys.prepareEnroll(token).then((r) => { setOptions(r.options); if (r.name) setName(r.name); }, (err) => setError(err.message));
      }
    }, (err) => setError(err.message));
  }, [token]);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!options) return;
    setBusy(true);
    setError("");
    try {
      await passkeys.enroll(token, options, name);
      history.replaceState(null, "", "/"); // the link is used up; don't leave it in the history
      location.replace("/");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      passkeys.prepareEnroll(token).then((r) => setOptions(r.options), () => {});
    }
  }

  const problem = !token ? "This link is incomplete. Copy the whole link `llacer passkey add` printed."
    : state?.where === "local" ? `Open the link at ${state.remote_origin ?? "your llacer host name"} on the device that should get the passkey. This PC doesn't need one.`
    : !passkeys.supported() ? "This browser doesn't support passkeys. Use a current Safari, Chrome, Edge or Firefox." : "";
  return (
    <div className="app">
      <form className="signin" onSubmit={add}>
        <h1>Add a passkey</h1>
        <p>This device will sign in to llacer with a passkey: your face, fingerprint or screen lock. Nothing to remember.</p>
        {problem ? <p className="error">{problem}</p> : (
          <>
            <label className="field">
              <span>Name for this passkey</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Maya's phone" />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn-primary" disabled={busy || !options}>{busy ? "Adding…" : "Add passkey"}</button>
          </>
        )}
        <p className="fine">The link works once, for 10 minutes. Manage passkeys on the PC with <code>llacer passkey list</code> and <code>llacer passkey remove</code>.</p>
      </form>
    </div>
  );
}

function guessDevice(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : "";
  return device ? `My ${device}` : "";
}
