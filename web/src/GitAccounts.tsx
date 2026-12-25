// The GitHub accounts in Settings → Research → Git repositories: connecting one with a token, what of
// it research reads, a new token, and disconnecting. The row around them is in SettingsPages.tsx.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, type GitChoice, type ResearchGitAccount, type ResearchGitRepos, type ResearchSource, type ResearchView } from "./api.ts";

const TOKENS = "https://github.com/settings/personal-access-tokens";
const SOON_MS = 14 * 86_400_000;
/** Repositories shown at once. */
const MANY = 50;
const CHOICES: [GitChoice, string][] = [["include", "Include"], ["high", "High-level only"], ["off", "Leave out"]];

/** "maya-ortiz", and whose repositories it lists where two have that login. */
export function accountName(a: ResearchGitAccount, all: ResearchGitAccount[]): string {
  if (all.filter((x) => x.login.toLowerCase() === a.login.toLowerCase()).length < 2 || !a.owners.length) return a.login;
  return `${a.login} · ${a.owners.length > 2 ? `${a.owners[0]} and ${a.owners.length - 1} more` : a.owners.join(", ")}`;
}

/** What the row shows of the accounts. `form`: the connect form is open, for a new one or (an id) for a new token. */
export function GitAccounts({ s, form, setForm, onView, focus }: {
  s: ResearchSource;
  form: string | null;
  setForm(form: string | null): void;
  onView(v: ResearchView): void;
  /** Moves the focus, once it's drawn, to "connect" or an account's first button. */
  focus(to: string): void;
}) {
  const all = s.accounts ?? [];
  const again = all.find((a) => a.id === form);
  /** One was disconnected: its token still exists at GitHub. */
  const [left, setLeft] = useState(false);
  function connected(v: ResearchView) {
    const now = v.sources.find((x) => x.id === "git")?.accounts ?? [];
    onView(v);
    setForm(null);
    setLeft(false);
    focus(again?.id ?? now.find((a) => !all.some((b) => b.id === a.id))?.id ?? "connect");
  }
  return (
    <>
      {form && <Connect key={form} again={again && { id: again.id, name: accountName(again, all) }} sealed={!!s.sealed} onDone={connected} onCancel={() => { setForm(null); focus(again?.id ?? "connect"); }} />}
      {all.length > 0 && (
        <ul className="set-accounts" aria-label="GitHub accounts">
          {all.map((a) => <Account key={a.id} a={a} name={accountName(a, all)} onView={onView} onReconnect={() => setForm(a.id)} onGone={() => { setLeft(true); focus("connect"); }} focus={focus} />)}
        </ul>
      )}
      {left && <p role="status">Also delete the token <a href={TOKENS} target="_blank" rel="noreferrer">at GitHub</a>.</p>}
    </>
  );
}

function Connect({ again, sealed, onDone, onCancel }: { again?: { id: string; name: string }; sealed: boolean; onDone(v: ResearchView): void; onCancel(): void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => field.current?.focus(), []);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError("");
    (again ? api.research.git.reconnect(again.id, token.trim()) : api.research.git.connect(token.trim()))
      .then((v) => { setToken(""); onDone(v); }, (err: Error) => { setError(err.message); setBusy(false); });
  }
  const page = <a href={`${TOKENS}/new?name=llacer&contents=read`} target="_blank" rel="noreferrer">Open GitHub's token page</a>;
  return (
    <form className="set-connect" aria-labelledby={`${id}-h`} onSubmit={submit}>
      <h4 id={`${id}-h`}>{again ? `Reconnect ${again.name}` : "Connect GitHub"}</h4>
      <ol>
        <li>
          {again ? "Make a new token on GitHub, or renew this one there and paste it." : "Make a token on GitHub."} {page}.
          <br />Repository access: All repositories, so new ones are included.
          <br />Permissions: Contents, Read-only. Nothing else.
        </li>
        <li>Paste it here.</li>
      </ol>
      <div className="set-token">
        <label htmlFor={`${id}-t`}>Token</label>
        <input id={`${id}-t`} ref={field} type="password" autoComplete="off" spellCheck={false} placeholder="github_pat_…" value={token} aria-describedby={`${id}-n${error ? ` ${id}-e` : ""}`} aria-invalid={!!error} onChange={(e) => setToken(e.target.value)} />
        <button type="submit" className="btn-primary" disabled={busy || !token.trim()}>{busy ? "Connecting…" : again ? "Reconnect" : "Connect"}</button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => { setToken(""); onCancel(); }}>Cancel</button>
      </div>
      {error && <p id={`${id}-e`} className="error" role="alert">{error}</p>}
      <p id={`${id}-n`}>
        A token covers one owner: you, or one organization. Connect again for another. It can't reach repositories where you're an outside collaborator: add a folder for those.
        <br />{sealed
          ? "The token stays on this PC, encrypted for your Windows account. It isn't shown again, and is never sent to Claude."
          : "The token stays on this computer in a file. It isn't encrypted. It isn't shown again, and is never sent to Claude."}
      </p>
    </form>
  );
}

function Account({ a, name, onView, onReconnect, onGone, focus }: { a: ResearchGitAccount; name: string; onView(v: ResearchView): void; onReconnect(): void; onGone(): void; focus(to: string): void }) {
  const [open, setOpen] = useState<"repos" | "leave" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const expired = a.state === "expired";
  const ends = a.expires ? new Date(a.expires) : undefined;
  const soon = !expired && !!ends && +ends - Date.now() < SOON_MS;
  const counts = `${a.read.toLocaleString()} ${a.synced ? "read" : "to read"}${a.left_out ? `, ${a.left_out.toLocaleString()} left out${a.undecided ? ": choose which to read" : ""}` : ""}`;
  function leave() {
    setBusy(true);
    setError("");
    api.research.git.disconnect(a.id).then((v) => { onView(v); onGone(); }, (err: Error) => { setError(err.message); setBusy(false); });
  }
  const reconnect = <button type="button" className="linkbtn" aria-label={`Reconnect ${name}`} {...(expired ? { "data-focus": a.id } : {})} onClick={onReconnect}>Reconnect…</button>;
  return (
    <li>
      <div className="set-account">
        <span>GitHub · {name}</span>
        {expired ? reconnect : <button type="button" className="linkbtn" data-focus={a.id} aria-expanded={open === "repos"} aria-label={`Choose repositories of ${name}`} onClick={() => setOpen(open === "repos" ? null : "repos")}>Choose repositories…</button>}
        <button type="button" className="linkbtn" aria-label={`Disconnect ${name}`} onClick={() => setOpen("leave")}>Disconnect</button>
      </div>
      <p>{expired ? "Sign-in expired · " : ""}{counts}{ends && !soon && !expired && ` · token expires ${ends.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}`}</p>
      {soon && <p className="warn">The token expires {ends.toLocaleDateString([], { month: "short", day: "numeric" })}. {reconnect}</p>}
      {open === "leave" && (
        <div className="set-leave" role="group" aria-label={`Disconnect ${name}?`}>
          <p>Stop reading GitHub as {name}? What research already added stays.</p>
          <button type="button" className="btn-ghost danger" disabled={busy} onClick={leave}>Disconnect</button>
          <button type="button" className="btn-ghost" autoFocus disabled={busy} onClick={() => { setOpen(null); focus(a.id); }}>Cancel</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {open === "repos" && !expired && <Repos id={a.id} name={name} onView={onView} onDone={() => { setOpen(null); focus(a.id); }} />}
    </li>
  );
}

function Repos({ id, name, onView, onDone }: { id: string; name: string; onView(v: ResearchView): void; onDone(): void }) {
  const [list, setList] = useState<ResearchGitRepos | null>(null);
  const [error, setError] = useState("");
  const [find, setFind] = useState("");
  const [most, setMost] = useState(MANY);
  const load = useCallback(() => {
    setError("");
    api.research.git.repos(id).then(setList, (err: Error) => setError(err.message));
  }, [id]);
  useEffect(load, [load]);

  /** Saved at once, and shown at once: when it can't be saved, what's true is loaded again. */
  function choose(kind: "owners" | "repos", key: string, choice: GitChoice | null) {
    setError("");
    setList((l) => l && { ...l, owners: l.owners.map((o) => kind === "owners"
      ? (o.owner === key ? { ...o, choice: choice!, picked: true } : o)
      : { ...o, repos: o.repos.map((r) => (r.id === key ? { ...r, choice } : r)) }) });
    api.research.git.choose(id, { [kind]: { [key]: choice } }).then(onView, (err: Error) => { load(); setError(err.message); });
  }

  if (!list) return error
    ? <p className="error" role="alert">{error} <button type="button" className="linkbtn" onClick={load}>Try again</button></p>
    : <p role="status">Loading repositories…</p>;
  const has = (text: string) => text.toLowerCase().includes(find.trim().toLowerCase());
  let room = most, more = 0;
  const owners = list.owners.map((o) => {
    const found = o.repos.filter((r) => has(r.name) || has(o.owner));
    const repos = found.slice(0, room);
    room -= repos.length;
    more += found.length - repos.length;
    return { ...o, repos, any: found.length > 0 };
  }).filter((o) => o.any);
  const high = list.owners.some((o) => o.choice === "high" || o.repos.some((r) => r.choice === "high"));
  return (
    <div className="set-repos" role="group" aria-label={`What research reads as ${name}`}>
      <b>What research reads as {name}</b>
      <p>New repositories follow their owner's choice.</p>
      <input type="search" aria-label="Find a repository" placeholder="Find a repository…" value={find} onChange={(e) => { setFind(e.target.value); setMost(MANY); }} />
      {error && <p className="error" role="alert">{error}</p>}
      {owners.map((o) => (
        <ul key={o.owner} aria-label={o.owner}>
          <li>
            <span><b>{o.owner}</b>{o.you && " (you)"}</span>
            <select aria-label={`What to read of ${o.owner}`} value={o.choice} onChange={(e) => choose("owners", o.owner, e.target.value as GitChoice)}>
              {CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </li>
          {o.repos.map((r) => (
            <li key={r.id} className="set-repo">
              <span>{r.name}{(["private", "fork", "archived"] as const).filter((k) => r[k]).map((k) => <small key={k}>{k}</small>)}</span>
              <select aria-label={`What to read of ${r.name}`} value={r.choice ?? ""} onChange={(e) => choose("repos", r.id, (e.target.value || null) as GitChoice | null)}>
                <option value="">Same as {o.owner}</option>
                {CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </li>
          ))}
        </ul>
      ))}
      {!owners.length && <p>No repository has that in its name.</p>}
      {high && <p>High-level only: research says what you worked on, without details. Claude still gets the commit messages.</p>}
      <div className="set-repos-end">
        {more > 0 && <button type="button" className="linkbtn" onClick={() => setMost(most + MANY)}>Show more</button>}
        <button type="button" className="btn-ghost" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}
