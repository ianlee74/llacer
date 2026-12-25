// Settings → Research, Accounts: connecting Google, so research can read it with any AI model
// (src/server/account-signin.ts). Setup opens under the account's row. The sign-in itself is in the
// system browser; this page asks how it went.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type AccountCheck, type AccountInfo, type AccountSourceId, type AccountsResponse, type SignInState } from "./api.ts";

const SERVICES: { id: AccountSourceId; name: string; short: string; api: string; page: string }[] = [
  { id: "gmail", name: "Gmail", short: "Gmail", api: "Gmail API", page: "gmail.googleapis.com" },
  { id: "calendar", name: "Google Calendar", short: "Calendar", api: "Google Calendar API", page: "calendar-json.googleapis.com" },
  { id: "google_contacts", name: "Google Contacts", short: "Contacts", api: "People API", page: "people.googleapis.com" },
];
const CONSOLE = "https://console.cloud.google.com";
/** How often to ask whether the sign-in in the browser is done. */
const POLL_MS = 2_000;

const Out = ({ to, className, onClick, children }: { to: string; className?: string; onClick?(): void; children: ReactNode }) => (
  <a href={to} target="_blank" rel="noreferrer" className={className} onClick={onClick}>{children}</a>
);

export function Accounts({ reconnect, onChanged }: {
  /** A source's Reconnect was pressed: opens the setup, with that source ticked. */
  reconnect?: { source: AccountSourceId };
  /** Accounts changed, and what research reads with them. */
  onChanged(): void;
}) {
  const [view, setView] = useState<AccountsResponse | null>(null);
  const [error, setError] = useState("");
  /** The setup is open, with these ticked. */
  const [setup, setSetup] = useState<AccountSourceId[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<AccountCheck["check"] | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [manage, setManage] = useState("");
  const row = useRef<HTMLDivElement>(null);
  const account = view?.accounts.find((a) => a.provider === "google");

  useEffect(() => { api.accounts.get().then(setView, (err: Error) => setError(err.message)); }, []);
  const services = account?.services;
  useEffect(() => {
    if (reconnect && services) open([...new Set([...services, reconnect.source])]);
    // Only when it's pressed.
  }, [reconnect]); // eslint-disable-line react-hooks/exhaustive-deps

  function open(ticked: AccountSourceId[]) {
    setError("");
    setCheck(null);
    setManage("");
    setLeaving(false);
    setSetup(ticked);
  }
  /** Closing something gives the focus back to the row. */
  const back = () => setTimeout(() => (row.current?.querySelector<HTMLElement>(".set-control button:not(:disabled)") ?? row.current)?.focus());
  async function look(a: AccountInfo) {
    setChecking(true);
    setCheck(null);
    setError("");
    try {
      const r = await api.accounts.check(a.id);
      setView(r);
      setCheck(r.check);
      if (r.accounts[0]?.state !== a.state) onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setChecking(false);
    }
  }
  const connected = (v: AccountsResponse) => {
    setView(v);
    setSetup(null);
    back();
    onChanged();
    const a = v.accounts.find((x) => x.provider === "google");
    if (a) void look(a);
  };
  async function disconnect(a: AccountInfo) {
    setBusy(true);
    setError("");
    try {
      const r = await api.accounts.disconnect(a.id);
      setView(r);
      setManage(r.told ? "" : r.manage);
      setLeaving(false);
      setCheck(null);
      back();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!view) return error ? <p className="error" role="alert">{error}</p> : <p>Loading…</p>;
  const expired = account?.state === "expired";
  const wrong = SERVICES.filter((s) => check?.[s.id]);
  const working = SERVICES.filter((s) => check?.[s.id] === null);
  return (
    <>
      <div className="set-row" role="group" aria-label="Google" ref={row} tabIndex={-1}>
        <div>
          <b>Google</b>
          {leaving ? <p>Stop reading this account? What research already added stays.</p>
            : !account ? <p>Gmail, Google Calendar and Google Contacts, for any AI model.</p>
            : <p>{account.email} · Read-only</p>}
          {expired && !leaving && (
            <p className="warn">
              Google sign-in has expired. Research skips it until you reconnect.
              {account.soon && <> If your Google app is still in Testing, <Out to={`${CONSOLE}/auth/audience`}>publish it</Out> first: until then Google signs you out every 7 days.</>}
            </p>
          )}
          <div role="status">
            {checking && <p>Checking…</p>}
            {!checking && !expired && working.length > 0 && <p>Working: {working.map((s) => s.short).join(", ")}</p>}
            {!checking && !expired && wrong.map((s) => <p key={s.id} className="warn">{s.short}: {check![s.id]}</p>)}
            {manage && <p>Disconnected. Google couldn't be told: <Out to={manage}>Also remove llacer at Google</Out></p>}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
        <div className="set-control">
          {!account ? !setup && <button type="button" className="btn-ghost" aria-label="Connect Google" onClick={() => open(SERVICES.map((s) => s.id))}>Connect…</button>
            : leaving ? (
              <>
                <button type="button" className="btn-ghost danger" disabled={busy} onClick={() => void disconnect(account)}>Disconnect</button>
                <button type="button" className="btn-ghost" autoFocus disabled={busy} onClick={() => { setLeaving(false); back(); }}>Cancel</button>
              </>
            ) : !setup && (
              <>
                {expired
                  ? <button type="button" className="btn-primary" aria-label="Reconnect Google" onClick={() => open(account.services)}>Reconnect</button>
                  : <button type="button" className="btn-ghost" aria-label="Check Google" disabled={checking} onClick={() => void look(account)}>Check</button>}
                <button type="button" className="btn-ghost" aria-label="Disconnect Google" disabled={checking} onClick={() => { setManage(""); setLeaving(true); }}>Disconnect</button>
              </>
            )}
        </div>
      </div>
      {setup && <ConnectGoogle account={account} ticked={setup} registered={view.providers.google.registered} onConnected={connected} onClose={() => { setSetup(null); back(); }} />}
      <p className="fine">
        {view.encrypted
          ? "llacer can only read. Sign-ins are encrypted for your Windows account and stay on this PC."
          : "llacer can only read. Sign-ins stay on this computer in a file only your user account can open. It isn't encrypted."}
      </p>
    </>
  );
}

type Step = "what" | "register" | "keys" | "signin";
const TITLES: Record<Step, string> = { what: "What may research read?", register: "Make your Google registration", keys: "Paste its id and secret", signin: "Sign in" };

function ConnectGoogle({ account, ticked, registered, onConnected, onClose }: {
  account?: AccountInfo; ticked: AccountSourceId[]; registered: boolean; onConnected(v: AccountsResponse): void; onClose(): void;
}) {
  const [picked, setPicked] = useState(ticked);
  /** Registering takes two more steps, the first time or for a different one. */
  const [fresh, setFresh] = useState(!registered);
  const [step, setStep] = useState<Step>("what");
  const [client, setClient] = useState({ id: "", secret: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const steps: Step[] = fresh ? ["what", "register", "keys", "signin"] : ["what", "signin"];
  const at = steps.indexOf(step);
  const go = (to: Step, why = "") => { setError(why); setStep(to); };
  const heading = useRef<HTMLHeadingElement>(null);
  const title = useId(), wrongId = useId();
  useEffect(() => { heading.current?.focus(); }, [step]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.accounts.saveClient("google", { id: client.id.trim(), secret: client.secret.trim() });
      setClient({ id: "", secret: "" });
      go("signin");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const form = "acc-keys";
  return (
    <section className="acc-setup" aria-labelledby={title}>
      <p className="fine" role="status">Step {at + 1} of {steps.length}</p>
      <h4 id={title} ref={heading} tabIndex={-1}>{TITLES[step]}</h4>
      {step === "what" && (
        <>
          {SERVICES.map((s) => (
            <label key={s.id} className="check">
              <input type="checkbox" checked={picked.includes(s.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} /> {s.name}
            </label>
          ))}
          <p>You can turn each one off later.</p>
          {registered && !fresh && <p><button type="button" className="linkbtn" onClick={() => setFresh(true)}>Use a different registration</button></p>}
        </>
      )}
      {step === "register" && (
        <>
          <p>About 10 minutes, once. Google asks each app to be registered. This one is yours alone, and it's free.</p>
          <ol>
            <li><Out to={`${CONSOLE}/projectcreate`}>Create a project</Out> in Google Cloud.</li>
            <li>Turn on {SERVICES.filter((s) => picked.includes(s.id)).map((s, i) => <span key={s.id}>{i > 0 && ", "}<Out to={`${CONSOLE}/apis/library/${s.page}`}>{s.api}</Out></span>)}.</li>
            <li><Out to={`${CONSOLE}/auth/overview`}>Set up the consent screen</Out>. Choose <b>External</b>, or <b>Internal</b> for a Google Workspace account.</li>
            <li><Out to={`${CONSOLE}/auth/audience`}>Publish the app</Out>. Don't leave it in Testing: Google would sign you out every 7 days.</li>
            <li><Out to={`${CONSOLE}/auth/clients`}>Create a client</Out> of the type <b>Desktop app</b>.</li>
          </ol>
        </>
      )}
      {step === "keys" && (
        <form id={form} onSubmit={save}>
          <label className="field">Client ID
            <input autoComplete="off" spellCheck={false} value={client.id} aria-describedby={error ? wrongId : undefined} onChange={(e) => setClient({ ...client, id: e.target.value })} />
          </label>
          <label className="field">Client secret
            <input type="password" autoComplete="off" spellCheck={false} value={client.secret} aria-describedby={error ? wrongId : undefined} onChange={(e) => setClient({ ...client, secret: e.target.value })} />
          </label>
        </form>
      )}
      {step === "signin" && <SignIn account={account} services={picked} onConnected={onConnected} onSecret={(why) => { setFresh(true); go("keys", why); }} />}
      {error && <p id={wrongId} className="error" role="alert">{error}</p>}
      <div className="row">
        {step === "keys"
          ? <button type="submit" form={form} className="btn-primary" disabled={busy || !client.id.trim() || !client.secret.trim()}>Next</button>
          : step !== "signin" && <button type="button" className="btn-primary" disabled={!picked.length} onClick={() => go(steps[at + 1])}>Next</button>}
        <button type="button" className="btn-ghost" disabled={busy || at === 0} onClick={() => go(steps[at - 1])}>Back</button>
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
      </div>
    </section>
  );
}

function SignIn({ account, services, onConnected, onSecret }: { account?: AccountInfo; services: AccountSourceId[]; onConnected(v: AccountsResponse): void; onSecret(why: string): void }) {
  const [url, setUrl] = useState("");
  const [opened, setOpened] = useState(false);
  const [failed, setFailed] = useState("");
  const reconnect = account?.id;
  const start = useCallback(() => {
    setUrl("");
    setOpened(false);
    setFailed("");
    api.accounts.connect({ provider: "google", services, ...(reconnect ? { reconnect } : {}) }).then((r) => setUrl(r.url), (err: Error) => setFailed(err.message));
  }, [services, reconnect]);
  useEffect(start, [start]);

  const over = useRef((_: AccountsResponse, __: SignInState | undefined) => {});
  over.current = (v, how) => {
    if (how?.state === "waiting") return;
    setUrl("");
    if (how?.state === "connected") onConnected(v);
    else if (how?.reason === "secret") onSecret(how.error!);
    else setFailed(how?.error ?? "That sign-in ran out."); // none: llacer was started again meanwhile
  };
  useEffect(() => {
    if (!url) return;
    let done = false;
    const timer = setInterval(() => {
      api.accounts.get().then((v) => { if (!done) over.current(v, v.providers.google.signin); }, () => {}); // asked again
    }, POLL_MS);
    return () => { done = true; clearInterval(timer); };
  }, [url]);

  if (failed) {
    return (
      <>
        <p className="error" role="alert">{failed}</p>
        <p><button type="button" className="btn-primary" onClick={start}>Try again</button></p>
      </>
    );
  }
  return (
    <>
      <p>Google will say it hasn't verified this app. It's the one you just made: choose Advanced, then go on.</p>
      {!opened && (url
        ? <p><Out to={url} className="btn-primary" onClick={() => setOpened(true)}>Sign in with Google</Out></p>
        : <p>Loading…</p>)}
      <p role="status">{opened && "Waiting for you in the browser…"}</p>
      {opened && url && <p><Out to={url}>Open it again</Out></p>}
    </>
  );
}
