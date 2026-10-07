// Phase 0: a minimal chat that proves a round trip through the server, the worker, Claude and
// llacer's tools. Converse (voice, citation chips, the Journal-this flow) comes next.
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, follow, NotSignedIn, type ContextResponse, type JobEvent, type JobMode } from "./api.ts";

type Message =
  | { role: "me"; text: string }
  | { role: "claude"; text: string; tools: string[]; status?: string; error?: string; done: boolean };

const MODES: { id: JobMode; label: string; placeholder: string }[] = [
  { id: "ask", label: "Ask", placeholder: "Ask about your life…" },
  { id: "journal", label: "Journal", placeholder: "What happened?" },
  { id: "private", label: "Private", placeholder: "Something just for you…" },
];

export function App() {
  const [ctx, setCtx] = useState<ContextResponse | null>(null);
  const [signedIn, setSignedIn] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<JobMode>("ask");
  const [conversation, setConversation] = useState<string | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const thread = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      const c = await api.context();
      setCtx(c);
      setSignedIn(true);
      setLoadError("");
      if (c.private_tier === "unlocked") setUnlocking(false);
    } catch (err) {
      if (err instanceof NotSignedIn) setSignedIn(false);
      else setLoadError("Can't reach llacer. Is `brain serve` running?");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, unlocking ? 1_500 : 5_000);
    return () => clearInterval(timer);
  }, [refresh, unlocking]);

  useEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
  }, [messages]);

  const updateLast = (fn: (m: Extract<Message, { role: "claude" }>) => Extract<Message, { role: "claude" }>) =>
    setMessages((all) => {
      const last = all.at(-1);
      return last?.role === "claude" ? [...all.slice(0, -1), fn(last)] : all;
    });

  const onEvent = (e: JobEvent) => updateLast((m) => {
    if (e.t === "text") return { ...m, text: m.text + e.text, status: undefined };
    if (e.t === "tool") return { ...m, tools: [...m.tools, e.name] };
    if (e.t === "status") return { ...m, status: e.text };
    return { ...m, done: true, status: undefined, error: e.ok ? undefined : e.error ?? "Something went wrong." };
  });

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    setBusy(true);
    setMessages((all) => [...all, { role: "me", text }, { role: "claude", text: "", tools: [], done: false, status: "Queued…" }]);
    try {
      const job = await api.send({ mode, text, conversation });
      setConversation(job.conversation);
      if (!job.engine.ok) updateLast((m) => ({ ...m, status: `Waiting for Claude: ${job.engine.reason ?? "unavailable"}` }));
      follow(job.id, onEvent, () => {
        updateLast((m) => ({ ...m, done: true, status: undefined }));
        setBusy(false);
      });
    } catch (err) {
      if (err instanceof NotSignedIn) setSignedIn(false);
      updateLast((m) => ({ ...m, done: true, status: undefined, error: (err as Error).message }));
      setBusy(false);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  function switchMode(next: JobMode) {
    if (next === mode) return;
    setMode(next); // a conversation keeps its mode, so a new mode starts a new conversation
    setConversation(undefined);
    setMessages([]);
  }

  async function toggleLock() {
    try {
      if (ctx?.private_tier === "unlocked") await api.lock();
      else {
        setUnlocking(true);
        await api.unlock();
      }
    } catch (err) {
      setUnlocking(false);
      setLoadError((err as Error).message);
    }
    await refresh();
  }

  if (!signedIn) return <SignIn />;
  const current = MODES.find((m) => m.id === mode)!;
  const engine = ctx?.engine;

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><img src="/favicon.svg" alt="" /> llacer</div>
        <div className="top-right">
          <div className="seg" role="group" aria-label="Mode">
            {MODES.map((m) => (
              <button key={m.id} aria-pressed={mode === m.id} disabled={busy} onClick={() => switchMode(m.id)}>{m.label}</button>
            ))}
          </div>
          {ctx && ctx.private_tier !== "not set up" && (
            <button className={`lockchip${ctx.private_tier === "unlocked" ? " open" : ""}`} onClick={toggleLock} disabled={unlocking}
              title={ctx.private_tier === "unlocked" ? "Lock private data now" : "Unlock private data"}>
              {ctx.private_tier === "unlocked"
                ? `unlocked · ${Math.ceil(ctx.unlock_seconds_left / 60)} min`
                : unlocking ? "enter passphrase on the PC…" : "private locked"}
            </button>
          )}
        </div>
      </header>

      {loadError && <div className="banner err" role="alert"><span className="dot" />{loadError}</div>}
      {engine && !engine.ok && (
        <div className="banner off" role="status"><span className="dot" />Claude isn't available: {engine.reason}</div>
      )}

      <main className="thread" ref={thread} aria-live="polite">
        {messages.length === 0 && (
          <div className="empty">
            <h1>{mode === "ask" ? "What do you want to remember?" : mode === "journal" ? "What happened?" : "Just for you."}</h1>
            <p>{mode === "private" ? "Everything saved here is encrypted." : ctx ? `${ctx.counts.entries} entries · ${ctx.counts.topics} topics` : " "}</p>
          </div>
        )}
        {messages.map((m, i) => m.role === "me"
          ? <div key={i} className="msg-me">{m.text}</div>
          : (
            <div key={i} className="answer">
              <div className="who"><i />llacer</div>
              {m.tools.map((t, j) => <div key={j} className="tool">{t}</div>)}
              {(m.text || !m.done) && <div className={`text${m.done ? "" : " cursor"}`}>{m.text}</div>}
              {m.status && <div className="status">{m.status}</div>}
              {m.error && <div className="error">{m.error}</div>}
            </div>
          ))}
      </main>

      <form className="compose" onSubmit={send}>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} rows={1}
          placeholder={current.placeholder} aria-label="Message" />
        <button className="send" disabled={busy || !draft.trim()}>Send</button>
      </form>
    </div>
  );
}

function SignIn() {
  const failed = new URLSearchParams(location.search).get("signin") === "failed";
  return (
    <div className="app">
      <form className="signin" method="get" action="/signin">
        <h1>Sign in to llacer</h1>
        <p>Open the link <code>brain serve</code> printed, or enter its sign-in code. This browser stays signed in.</p>
        {failed && <p className="error">That code didn't match.</p>}
        <input name="t" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="Sign-in code" required autoFocus />
        <button className="send">Sign in</button>
      </form>
    </div>
  );
}
