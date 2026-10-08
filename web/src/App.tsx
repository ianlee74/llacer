// Converse: the chat with llacer, by voice or by typing. Replies stream in as Markdown with
// citation chips; tool activity shows as it happens; Journal drafts get Save/Change buttons.
// Voice mode takes over the screen for hands-free talk.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, FIX_CLAUDE_CODE, NotSignedIn, type ContextResponse, type JobMode, type Suggestion, type TurnUsage } from "./api.ts";
import { toolWords, useChat, type Change, type Item, type Reply } from "./chat.ts";
import { PeekSheet, UnlockDialog } from "./Dialogs.tsx";
import { Chip, Markdown, RefsProvider, type LinkTarget } from "./Markdown.tsx";
import { Orb, type OrbState } from "./Orb.tsx";
import { canListen, canSpeak, Listener, listenProblem, useReadAloud } from "./speech.ts";
import { VoiceMode } from "./VoiceMode.tsx";

const MODES: { id: JobMode; label: string; placeholder: string; empty: string }[] = [
  { id: "ask", label: "Ask", placeholder: "Ask, or start with “journal…”", empty: "What do you want to remember?" },
  { id: "journal", label: "Journal", placeholder: "What happened?", empty: "What happened?" },
  { id: "private", label: "Private", placeholder: "Something just for you…", empty: "Just for you." },
];

const modeLabel = (m: JobMode) => MODES.find((x) => x.id === m)!.label;

interface UnlockAsk {
  reason?: string;
  /** Runs once unlocked. */
  then?: () => void;
}

export function App() {
  const [ctx, setCtx] = useState<ContextResponse | null>(null);
  const [signedIn, setSignedIn] = useState(true);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<JobMode>("ask");
  const [draft, setDraft] = useState("");
  const [placeholder, setPlaceholder] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [unlockAsk, setUnlockAsk] = useState<UnlockAsk | null>(null);
  const [peek, setPeek] = useState<{ target: LinkTarget; label: string; n?: number } | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [voiceError, setVoiceError] = useState("");
  const [aloud, setAloud] = useState<{ key: string; n: number } | null>(null);
  const listener = useRef(new Listener());
  const thread = useRef<HTMLElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const autoOpened = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    try {
      setCtx(await api.context());
      setSignedIn(true);
      setOffline(false);
    } catch (err) {
      if (err instanceof NotSignedIn) setSignedIn(false);
      else setOffline(true);
    }
  }, []);
  const loadSuggestions = useCallback(() => {
    api.suggestions().then((r) => setSuggestions(r.items), () => {});
  }, []);

  const chat = useChat({ onSignedOut: () => setSignedIn(false), onTurnDone: () => { void refresh(); loadSuggestions(); } });
  const { items, busy } = chat;

  useEffect(() => {
    void refresh();
    loadSuggestions();
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [refresh, loadSuggestions]);

  // Keep the newest message in view.
  useLayoutEffect(() => {
    thread.current?.scrollTo({ top: thread.current.scrollHeight });
  }, [items]);

  // Grow the composer with what's typed.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  const lastReply = [...items].reverse().find((i): i is Reply => i.role === "llacer");

  // A tool is waiting for an unlock right now: show the dialog (once per reply).
  useEffect(() => {
    if (lastReply?.waiting && !autoOpened.current.has(lastReply.key)) {
      autoOpened.current.add(lastReply.key);
      setUnlockAsk({ reason: "llacer asked to read your private data to answer this." });
    }
  }, [lastReply?.waiting, lastReply?.key]);

  // Spoken questions get spoken answers (in Converse; voice mode reads its own).
  const aloudReply = aloud ? items.find((i): i is Reply => i.role === "llacer" && i.key === aloud.key) : undefined;
  const reading = useReadAloud(voiceOpen || !aloud ? null : `${aloud.key}#${aloud.n}`, aloudReply?.text ?? "", aloudReply?.done ?? false);

  /** Sends a message. In Ask, starting with "journal" switches to Journal. */
  const sendText = useCallback(async (text: string, opts: { mode?: JobMode; voice?: boolean } = {}) => {
    let m = opts.mode ?? mode;
    if (!opts.mode && m === "ask" && /^journal\b/i.test(text.trim())) m = "journal";
    if (m !== mode) setMode(m);
    setPlaceholder(null);
    const key = await chat.send(text, { mode: m, voice: opts.voice });
    if (key && opts.voice && canSpeak) setAloud({ key, n: 0 });
    return key;
  }, [mode, chat.send]);

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!draft.trim() || busy) return;
    const text = draft;
    setDraft("");
    void sendText(text);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  // --- Talking in Converse: tap the orb to talk, or hold it ---------------------------------
  function listen(hold = false) {
    const problem = listenProblem();
    if (problem) { setVoiceError(problem); return; }
    reading.stop();
    setVoiceError("");
    setHeard("");
    setListening(true);
    listener.current.start({
      onInterim: setHeard,
      onFinal: (t) => {
        setListening(false);
        setHeard("");
        void sendText(t, { voice: true });
      },
      onEmpty: () => { setListening(false); setHeard(""); },
      onError: (m) => { setListening(false); setVoiceError(m); },
    }, { hold });
  }
  const orbState: OrbState = listening ? "listening" : reading.speaking ? "speaking" : busy ? "thinking" : canListen ? "idle" : "muted";
  function tapOrb() {
    if (listening) listener.current.stop();
    else if (reading.speaking) reading.stop();
    else if (!busy) listen();
  }

  // --- Private data ----------------------------------------------------------------------------
  async function toggleLock() {
    if (ctx?.private_tier === "unlocked") {
      await api.lock().catch((err) => setNotice(err.message));
      await refresh();
    } else {
      setUnlockAsk({});
    }
  }
  function unlocked() {
    const then = unlockAsk?.then;
    setUnlockAsk(null);
    void refresh();
    then?.();
  }
  /** After unlocking from a reply that left private data out, ask Claude to look again. */
  const recheck = (r: Reply) => () => {
    if (lastReply?.key === r.key && !busy) void sendText("I've unlocked. Please check again.", { mode: r.mode, voice: r.voice });
  };

  if (!signedIn) return <SignIn />;
  const current = MODES.find((m) => m.id === mode)!;
  const engine = ctx?.engine;
  const isUnlocked = ctx?.private_tier === "unlocked";
  const showSuggestions = !busy && mode !== "private" && suggestions.length > 0;
  const transcript = listening ? heard || "Listening…" : voiceError || (busy && lastReply?.status) || "";

  return (
    <RefsProvider onOpen={(target, label) => setPeek({ target, label })}>
      <div className="app">
        <header className="top">
          <div className="brand"><img src="/favicon.svg" alt="" /><span>llacer</span></div>
          <div className="seg" role="group" aria-label="Mode">
            {MODES.map((m) => (
              <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => setMode(m.id)}>{m.label}</button>
            ))}
          </div>
          <div className="top-right">
            {ctx && ctx.private_tier !== "not set up" && (
              <button type="button" className={`lockchip${isUnlocked ? " open" : ""}`} onClick={toggleLock}
                title={isUnlocked ? "Lock private data now" : "Unlock private data"}>
                {isUnlocked ? `● unlocked · ${Math.max(1, Math.ceil(ctx.unlock_seconds_left / 60))} min` : "● locked"}
              </button>
            )}
            {items.length > 0 && (
              <button type="button" className="iconbtn" onClick={chat.reset} disabled={busy} title="New conversation" aria-label="New conversation">↺</button>
            )}
          </div>
        </header>

        {offline && <div className="banner off" role="alert">⚠ Can't reach llacer. Is <code>brain serve</code> running on this PC?</div>}
        {notice && <div className="banner err" role="alert">{notice} <button type="button" className="linkbtn" onClick={() => setNotice("")}>Dismiss</button></div>}
        {engine && !engine.ok && !offline && (engine.api
          ? <div className="banner off" role="status">⚠ Claude Code isn't available: {engine.reason} llacer can use API credits instead ({engine.api.model}); it asks first, in each conversation.</div>
          : <div className="banner off" role="status">⚠ Claude isn't available: {engine.reason}</div>
        )}

        <main className="thread" ref={thread}>
          {items.length === 0 && (
            <div className="empty">
              <h1>{current.empty}</h1>
              <p>{mode === "private" ? "Everything saved here is encrypted." : ctx ? `${ctx.counts.entries} entries · ${ctx.counts.topics} topics` : " "}</p>
            </div>
          )}
          {items.map((m) => (
            <Message key={m.key} item={m} last={m === lastReply} busy={busy} unlockedNow={isUnlocked}
              onJournal={(text) => void sendText(`Journal this: ${text}`, { mode: "journal" })}
              onSave={(r) => void sendText("save", { mode: r.mode })}
              onChange={() => { setPlaceholder("What should change?"); input.current?.focus(); }}
              onUnlock={(r) => setUnlockAsk(r.waiting
                ? { reason: "llacer asked to read your private data to answer this." } // the waiting tool carries on by itself
                : { reason: "Private entries weren't included in this answer. Unlocking lets llacer check again.", then: recheck(r) })}
              onRecheck={(r) => recheck(r)()}
              onApproval={(r, yes) => void chat.answerApproval(r, yes)}
              onReadAloud={canSpeak ? (r) => setAloud((a) => ({ key: r.key, n: (a?.n ?? 0) + 1 })) : undefined} />
          ))}
        </main>

        {showSuggestions && (
          <div className={`suggest${items.length === 0 ? " big" : ""}`} aria-label="Suggestions">
            {suggestions.map((s, i) => (
              <button key={i} type="button" onClick={() => void sendText(s.text, { mode: s.mode })}>
                <small>{s.label}</small>{s.title}
              </button>
            ))}
          </div>
        )}

        <div className="dock">
          <div className="transcript-row">
            <div className={`transcript${listening ? " live" : ""}`} aria-live="polite">{transcript}</div>
            {canListen && (
              <button type="button" className="pill-btn" onClick={() => { reading.stop(); setVoiceOpen(true); }} disabled={busy}>
                ◉ Voice mode
              </button>
            )}
          </div>
          <form className="compose" onSubmit={submit}>
            <textarea ref={input} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} rows={1}
              placeholder={placeholder ?? current.placeholder} aria-label="Message" />
            {draft.trim()
              ? <button className="send" disabled={busy} aria-label="Send">Send</button>
              : <Orb state={orbState} title={canListen ? undefined : listenProblem() ?? undefined}
                  onTap={tapOrb} onHoldStart={() => { if (!busy) listen(true); }} onHoldEnd={() => listener.current.stop()} />}
          </form>
        </div>

        {voiceOpen && (
          <VoiceMode items={items} mode={mode} send={chat.send}
            onClose={() => setVoiceOpen(false)} onOpen={(target, label) => setPeek({ target, label })} />
        )}
        {peek && (
          <PeekSheet key={peek.n ?? 0} target={peek.target} label={peek.label} onClose={() => setPeek(null)}
            onUnlock={() => setUnlockAsk({ then: () => setPeek((p) => (p ? { ...p, n: (p.n ?? 0) + 1 } : p)) })} />
        )}
        {unlockAsk && <UnlockDialog reason={unlockAsk.reason} onClose={() => setUnlockAsk(null)} onUnlocked={unlocked} />}
      </div>
    </RefsProvider>
  );
}

const CHANGE_WORDS: Record<string, Record<Change["change"], string>> = {
  entry: { created: "Saved entry", updated: "Updated entry", resolved: "Updated entry" },
  topic: { created: "New record", updated: "Updated record", resolved: "Updated record" },
  todo: { created: "Added to-do", updated: "Updated to-do", resolved: "Closed to-do" },
};

function Message({ item, last, busy, unlockedNow, onJournal, onSave, onChange, onUnlock, onRecheck, onApproval, onReadAloud }: {
  item: Item; last: boolean; busy: boolean; unlockedNow: boolean;
  onJournal(text: string): void; onSave(r: Reply): void; onChange(): void;
  onUnlock(r: Reply): void; onRecheck(r: Reply): void; onApproval(r: Reply, yes: boolean): void; onReadAloud?: (r: Reply) => void;
}) {
  if (item.role === "divider") return <div className="divider"><span>{modeLabel(item.mode)} · new conversation</span></div>;
  if (item.role === "me") {
    return (
      <div className="msg-me">
        {item.text}
        <span className="via">
          {item.voice ? "🎙 spoken" : modeLabel(item.mode)}
          {item.mode === "ask" && <> · <button type="button" className="linkbtn" onClick={() => onJournal(item.text)}>Journal this</button></>}
        </span>
      </div>
    );
  }
  const r = item;
  const draftActive = last && r.done && !busy && r.mode !== "ask";
  return (
    <div className="answer">
      <div className="who"><i />llacer</div>
      {r.tools.length > 0 && (
        <ul className="tools" aria-label="What llacer did">
          {r.tools.map((t, j) => (
            <li key={j} title={t.summary} className={t.ok === false ? "failed" : ""}>
              {toolWords(t.name)}{t.ok === undefined ? (r.done ? "" : "…") : t.ok ? " ✓" : " ✗"}
            </li>
          ))}
        </ul>
      )}
      {(r.text || !r.done) && (
        <div className={r.done ? "" : "streaming"}>
          <Markdown text={r.text} draft={{ active: draftActive, save: () => onSave(r), change: onChange }} />
          {!r.done && !r.text && <span className="cursor" aria-hidden="true" />}
        </div>
      )}
      {r.changes.length > 0 && (
        <div className="changes">
          {r.changes.map((c, j) => (
            <div key={j} className="change">
              <span className="k">✓ {CHANGE_WORDS[c.ref.kind][c.change]}</span>
              {c.ref.kind === "todo" ? <span>{c.ref.title}</span> : <Chip target={{ kind: c.ref.kind, id: c.ref.id }} label={c.ref.title ?? c.ref.id} />}
              {c.ref.private && <span className="mono">· encrypted</span>}
            </div>
          ))}
        </div>
      )}
      {r.waiting && !unlockedNow && (
        <div className="banner lock">◌ llacer is waiting for you to unlock. <button type="button" className="linkbtn" onClick={() => onUnlock(r)}>Unlock</button></div>
      )}
      {r.hidden && !r.waiting && (
        <div className="banner lock">
          {unlockedNow
            ? <>◌ Private entries weren't included in this answer. Now unlocked: {last ? <button type="button" className="linkbtn" onClick={() => onRecheck(r)} disabled={busy}>check again</button> : "ask again"}.</>
            : <>◌ Private entries weren't included (locked). <button type="button" className="linkbtn" onClick={() => onUnlock(r)}>Unlock</button> to include them.</>}
        </div>
      )}
      {r.approval && !r.declined && (
        <div className="approval" role="group" aria-label="Use API credits?">
          <p><b>Claude Code isn't available.</b> {r.approval.reason}</p>
          <p><b>Use API credits for this conversation?</b></p>
          <p className="fine">Your API key pays for it ({r.approval.model}). Tokens and an estimated cost show under each reply. You'll be asked again in the next conversation.</p>
          {last
            ? <div className="approval-actions">
                <button type="button" className="btn-primary" disabled={busy} onClick={() => onApproval(r, true)}>Use API credits</button>
                <button type="button" className="pill-btn" disabled={busy} onClick={() => onApproval(r, false)}>Not now</button>
              </div>
            : <p className="fine">Send a new message to be asked again.</p>}
        </div>
      )}
      {r.approval && r.declined && <div className="error">Not sent. {FIX_CLAUDE_CODE}</div>}
      {r.status && <div className="status">{r.status}</div>}
      {r.error && <div className="error">{r.error}</div>}
      {r.usage && <UsageLine usage={r.usage} />}
      {r.done && r.text && onReadAloud && (
        <div className="answer-actions"><button type="button" className="linkbtn" onClick={() => onReadAloud(r)}>▶ Read aloud</button></div>
      )}
    </div>
  );
}

const tokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Under a reply that used the API key: tokens, and roughly what they cost. */
function UsageLine({ usage: u }: { usage: TurnUsage }) {
  const input = u.input_tokens + u.cache_read_tokens + u.cache_write_tokens;
  const cost = u.cost_usd === undefined ? "cost unknown" : u.cost_usd < 0.01 ? "≈ <$0.01" : `≈ $${u.cost_usd.toFixed(2)}`;
  const title = `${u.requests} request${u.requests === 1 ? "" : "s"} · ${u.input_tokens} uncached input, ${u.cache_read_tokens} cache read, `
    + `${u.cache_write_tokens} cache write, ${u.output_tokens} output tokens. Estimated from list prices.`;
  return (
    <div className="usage" title={title}>
      API credits · {u.model} · {tokens(input)} in{u.cache_read_tokens ? ` (${tokens(u.cache_read_tokens)} cached)` : ""} · {tokens(u.output_tokens)} out · {cost}
    </div>
  );
}

function SignIn() {
  const failed = new URLSearchParams(location.search).get("signin") === "failed";
  return (
    <div className="app">
      <form className="signin" method="get" action="/signin">
        <h1>Sign in to llacer</h1>
        <p>Open the link <code>brain serve</code> printed, or enter the <b>sign-in code</b> from it (the part after <code>t=</code>). This browser stays signed in.</p>
        <p className="fine">This isn't your vault passphrase. That one only unlocks private entries, later.</p>
        {failed && <p className="error">That code didn't match. Copy it from the <code>brain serve</code> window.</p>}
        <label className="field">
          <span>Sign-in code</span>
          <input name="t" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="e.g. 3f9a…" required autoFocus />
        </label>
        <button className="btn-primary">Sign in</button>
      </form>
    </div>
  );
}
