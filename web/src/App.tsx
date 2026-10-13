// Converse: the chat with llacer, by voice or by typing. Replies stream in as Markdown with
// citation chips; tool activity shows as it happens; journal drafts get Save/Change buttons.
// A conversation is for everything: ask, tell llacer what happened (it drafts an entry to
// approve), or tell it what to fix (it just does it, or asks when unsure). Several can be going at
// once; the history (rail on a wide screen, a sheet otherwise) reopens, archives and deletes them.
// "Journal this" and the journal nudge each start a new one; an idea starts one with llacer's
// question as the first bubble, and sends nothing until it's answered.
// Voice mode takes over the screen for hands-free talk. One masthead (brand, views, lock) sits
// over every view. On a wide screen Converse gets a panel for what the conversation touched (and
// the records opened from it) and, wider still, a rail of ideas; Explore keeps Converse beside it
// on a wide screen (once there's a conversation) and replaces it on a phone. The ask box is on every
// view (at the foot of Converse's column, or the top on a phone): Enter asks, and its jump-to list
// opens things in Explore. Ctrl K focuses it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, FIX_CLAUDE_CODE, noteActivity, NotSignedIn, type ContextResponse, type ConversationInfo, type SearchHit, type Suggestion, type TurnUsage } from "./api.ts";
import { toolWords, useChat, type Change, type Item, type Reply } from "./chat.ts";
import { AddDeviceDialog, ManageBrainsDialog, PeekSheet, UnlockDialog } from "./Dialogs.tsx";
import { BrainPicker, BrainsProvider } from "./Brains.tsx";
import { ConversationsSheet, type ConversationListProps } from "./Conversations.tsx";
import { SignIn } from "./SignIn.tsx";
import { Chip, Markdown, RefsProvider, type LinkTarget } from "./Markdown.tsx";
import { Orb, type OrbState } from "./Orb.tsx";
import { canListen, canSpeak, Listener, listenProblem, useReadAloud } from "./speech.ts";
import { VoiceMode } from "./VoiceMode.tsx";
import { Explore } from "./Explore.tsx";
import { Today } from "./Today.tsx";
import { Work } from "./work/Work.tsx";
import { Health } from "./Health.tsx";
import { SearchPalette } from "./Search.tsx";
import { Omnibox } from "./Omnibox.tsx";
import { useRoute, type Route } from "./router.ts";
import { ConverseContext, ConverseRail } from "./Context.tsx";
import type { RecordActions } from "./Record.tsx";

/** Whether a media query matches, following changes. */
function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const change = () => setOn(m.matches);
    change();
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, [query]);
  return on;
}
/** Converse's context panel shows from this width (keep in step with app.css). */
const WIDE = "(min-width: 1100px)";
/** Explore keeps a conversation in a column beside it from this width (keep in step with app.css). */
const BESIDE = "(min-width: 1180px)";
/** A phone: the ask box sits at the top of every view (keep in step with app.css). */
const PHONE = "(max-width: 760px)";

const PLACEHOLDER = "Ask, tell me what happened, or what to fix…";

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
  const [route, go] = useRoute();
  /** Picking the other end of a path from this topic. */
  const [search, setSearch] = useState<{ pathFrom: string } | null>(null);
  /** On the PC with remote access set up: the public origin, for "Add a device". */
  const [remoteOrigin, setRemoteOrigin] = useState<string | null>(null);
  const [addDevice, setAddDevice] = useState(false);
  const [manageBrains, setManageBrains] = useState(false);
  /** Wide Converse: what's opened in the context panel. */
  const [aside, setAside] = useState<LinkTarget | null>(null);
  /** The history (null until loaded), and whether its sheet is open. */
  const [conversations, setConversations] = useState<ConversationInfo[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Made private here, before the history says so (a new conversation isn't listed until its first message). */
  const [madePrivate, setMadePrivate] = useState<Set<string>>(() => new Set());
  const wide = useMedia(WIDE);
  const beside = useMedia(BESIDE);
  const phone = useMedia(PHONE);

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

  const loadConversations = useCallback(() => {
    api.conversations().then((r) => setConversations(r.items), () => {});
  }, []);

  const chat = useChat({ onSignedOut: () => setSignedIn(false), onTurnDone: () => { void refresh(); loadSuggestions(); loadConversations(); } });
  const { items, busy } = chat;

  // Locking or unlocking changes what the history can show: private titles, a private conversation's turns.
  const tier = ctx?.private_tier;
  const reopen = chat.current.state === "locked" && tier === "unlocked";
  // Conversations are encrypted with the default brain: its lock is the one that hides them.
  const convTier = ctx?.brains?.find((b) => b.id === ctx.default_brain)?.private_tier ?? tier;
  const lastConvTier = useRef(convTier);
  useEffect(() => {
    const was = lastConvTier.current;
    lastConvTier.current = convTier;
    if (was === "unlocked" && convTier === "locked") {
      chat.seal([...(conversations ?? []).filter((c) => c.private).map((c) => c.id), ...madePrivate]);
    } else if (was === "locked" && convTier === "unlocked") {
      chat.unseal();
    }
  }, [convTier]); // eslint-disable-line react-hooks/exhaustive-deps

  // While unlocked, using the app keeps the unlock from running out (the server extends it a few minutes at a time).
  const unlockedNow = tier === "unlocked";
  useEffect(() => {
    if (!unlockedNow) return;
    const events = ["keydown", "pointerdown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, noteActivity, { passive: true, capture: true });
    return () => { for (const e of events) window.removeEventListener(e, noteActivity, { capture: true }); };
  }, [unlockedNow]);
  useEffect(() => {
    loadConversations();
  }, [tier, loadConversations]);
  useEffect(() => {
    if (reopen) chat.open(chat.currentId);
  }, [reopen, chat.open, chat.currentId]);

  useEffect(() => {
    void refresh();
    loadSuggestions();
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [refresh, loadSuggestions]);

  const isLocal = ctx?.access.where === "local";
  useEffect(() => {
    if (isLocal) api.auth().then((a) => setRemoteOrigin(a.remote_origin ?? null), () => {});
  }, [isLocal]);

  // Ctrl K (⌘K on a Mac) goes to the ask box, from any view.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** Opens something in Explore (from a chip, the peek sheet or search). */
  const explore = useCallback((r: Route) => {
    setPeek(null);
    setVoiceOpen(false);
    go(r);
  }, [go]);
  function picked(hit: SearchHit) {
    const from = search?.pathFrom;
    setSearch(null);
    if (from && hit.kind === "topic") explore({ view: "explore", sel: { kind: "topic", id: from }, path: [from, hit.id] });
    else explore({ view: "explore", sel: { kind: hit.kind, id: hit.id } });
  }
  /** Picked from the ask box's jump-to list. */
  function jumped(hit: SearchHit) {
    setDraft("");
    explore({ view: "explore", sel: { kind: hit.kind, id: hit.id } });
  }
  /** A chip in voice mode, or in Converse without room for the context panel: a peek (dates go to Explore). */
  const peekChip = useCallback((target: LinkTarget, label: string) => {
    if (target.kind === "date") explore({ view: "explore", sel: { kind: "date", id: target.id } });
    else setPeek({ target, label });
  }, [explore]);
  /** A chip in Converse on a wide screen opens in the context panel, beside the conversation. */
  const sideBySide = wide && route.view === "converse";
  const openChip = useCallback((target: LinkTarget, label: string) => {
    if (sideBySide) setAside(target);
    else peekChip(target, label);
  }, [sideBySide, peekChip]);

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

  /** Sends a message: in the conversation showing, or (`fresh`) in a new one. */
  const sendText = useCallback(async (text: string, opts: { voice?: boolean; fresh?: boolean } = {}) => {
    setPlaceholder(null);
    if (opts.fresh) setAside(null);
    const key = await chat.send(text, opts);
    if (key && opts.voice && canSpeak) setAloud({ key, n: 0 });
    return key;
  }, [chat.send]);

  /**
   * An idea from the rail (or the empty conversation). llacer's question opens a new conversation
   * as its own bubble; the ask box waits for the answer, which is the first thing sent.
   */
  const startIdea = useCallback((s: Suggestion) => {
    if (!s.ask) { void sendText(s.text, { fresh: true }); return; }
    setAside(null);
    chat.openWith({ ask: s.ask, context: s.text });
    setPlaceholder("Your answer…");
    input.current?.focus();
  }, [chat.openWith, sendText]);

  /** The daily check-in (journal-today), from the journal nudge's indicator or its toast. */
  const journalToday = useCallback(() => {
    go({ view: "converse" });
    void sendText("Journal today", { fresh: true });
  }, [go, sendText]);
  // The toast's "Journal now" opens /?journal: start the check-in once, then tidy the address.
  const fromToast = useRef(new URLSearchParams(location.search).has("journal"));
  useEffect(() => {
    if (!fromToast.current || !ctx) return;
    fromToast.current = false;
    history.replaceState(history.state, "", location.pathname);
    journalToday();
  }, [ctx, journalToday]);

  /** Beside Explore: a conversation was started from the ask box on this visit, so follow-ups go on in it. */
  const besideStarted = useRef(false);
  useEffect(() => { besideStarted.current = false; }, [route.view]);

  /**
   * Enter in the ask box. Outside Converse a new conversation starts and opens: beside Explore
   * when there's room (where follow-ups then go on in it), else Converse.
   */
  function submit() {
    if (!draft.trim()) return; // while llacer answers, it waits its turn (a queued bubble)
    const text = draft;
    setDraft("");
    if (route.view === "converse") { void sendText(text); return; }
    const sideways = route.view === "explore" && beside;
    if (!sideways) go({ view: "converse" });
    void sendText(text, { fresh: !(sideways && besideStarted.current) });
    if (sideways) besideStarted.current = true;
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
    else listen();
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
    if (lastReply?.key === r.key && !busy) void sendText("I've unlocked. Please check again.", { voice: r.voice });
  };

  async function signOut() {
    await api.signOut().catch(() => {});
    setSignedIn(false);
  }

  if (!signedIn) return <SignIn />;
  const engine = ctx?.engine;
  const isUnlocked = ctx?.private_tier === "unlocked";
  const showSuggestions = !busy && suggestions.length > 0;
  const transcript = listening ? heard || "Listening…" : voiceError || (busy && lastReply?.status) || "";
  /** Beside Explore, Converse shows only once there's a conversation; the ask box starts one. */
  const talking = items.length > 0 || busy;
  const views = (
    <nav className="views seg" aria-label="View">
      <button type="button" aria-pressed={route.view === "converse"} onClick={() => go({ view: "converse" })}>Converse</button>
      <button type="button" aria-pressed={route.view === "today"} onClick={() => go(route.view === "today" ? route : { view: "today" })}>Today</button>
      <button type="button" aria-pressed={route.view === "explore"} onClick={() => go(route.view === "explore" ? route : { view: "explore" })}>Explore</button>
      <button type="button" aria-pressed={route.view === "work"} onClick={() => go(route.view === "work" ? route : { view: "work" })}>Work</button>
      <button type="button" aria-pressed={route.view === "health"} onClick={() => go(route.view === "health" ? route : { view: "health" })}>Health</button>
    </nav>
  );
  const journalNudge = ctx?.nudges?.find((n) => n.kind === "journal");
  const nudgeUi = journalNudge && (
    <button type="button" className="lockchip nudge" onClick={journalToday} disabled={busy}
      title={`${journalNudge.message} Start today's check-in.`} aria-label={`${journalNudge.title}: ${journalNudge.message}`}>
      ✎ <span className="wide-only">journal · </span>{journalNudge.since ? ago(journalNudge.since) : "now"}
    </button>
  );
  const lockUi = ctx && ctx.private_tier !== "not set up" && (isUnlocked
    ? <>
        <span className="lockchip open" title="Private data is unlocked; it locks again by itself">● <span className="wide-only">unlocked · </span>{Math.max(1, Math.ceil(ctx.unlock_seconds_left / 60))} min</span>
        <button type="button" className="lockchip lock-now" onClick={toggleLock}>Lock now</button>
      </>
    : <button type="button" className="lockchip" onClick={toggleLock} title="Unlock private data">● locked</button>);

  /**
   * The transcript line and the ask box: in Converse's column on Converse, centered under the other
   * views at the same width, and at the top of every view on a phone.
   */
  const dock = voiceOpen ? null : (
    <div className="dock">
      {(route.view === "converse" || transcript) && (
        <div className="transcript-row">
          <div className={`transcript${listening ? " live" : ""}`} aria-live="polite">{transcript}</div>
          {canListen && route.view === "converse" && (
            <button type="button" className="pill-btn" onClick={() => { reading.stop(); setVoiceOpen(true); }}>
              ◉ Voice mode
            </button>
          )}
        </div>
      )}
      <Omnibox value={draft} onChange={setDraft} onAsk={submit} onJump={jumped} inputRef={input}
        below={phone} placeholder={placeholder ?? (route.view === "converse" ? PLACEHOLDER : "Ask, or jump to a person, place, entry or date…")}
        onUnlock={() => setUnlockAsk({})}>
        {draft.trim()
          ? <button className="send" aria-label={busy ? "Send when llacer is done" : "Send"} title={busy ? "Goes as soon as llacer finishes this answer" : undefined}>Send</button>
          : <Orb state={orbState} title={canListen ? undefined : listenProblem() ?? undefined}
              onTap={tapOrb} onHoldStart={() => listen(true)} onHoldEnd={() => listener.current.stop()} />}
      </Omnibox>
    </div>
  );

  const newConversation = () => { chat.newConversation(); setAside(null); setPlaceholder(null); };
  const convList: ConversationListProps = {
    items: conversations, currentId: chat.currentId, busyIds: chat.busyIds, unseenIds: chat.unseenIds,
    onOpen: (id) => { if (id !== chat.currentId) { setAside(null); setPlaceholder(null); } chat.open(id); go({ view: "converse" }); },
    onArchive: (id, archived) => {
      setConversations((all) => all?.map((c) => (c.id === id ? { ...c, archived: archived || undefined } : c)) ?? all);
      api.archiveConversation(id, archived).catch((err) => setNotice(err.message)).finally(loadConversations);
    },
    onDelete: (id) => {
      api.deleteConversation(id).then(() => chat.forget(id), (err) => setNotice(err.message)).finally(loadConversations);
    },
    onMakePrivate: !ctx || ctx.private_tier === "not set up" ? undefined : (id) => makePrivate(id),
  };
  /** Encrypts the conversation's history from now on, what's already there included. There's no way back. */
  function makePrivate(id: string) {
    setMadePrivate((s) => new Set(s).add(id));
    api.makeConversationPrivate(id).then(loadConversations, (err) => {
      setMadePrivate((s) => { const n = new Set(s); n.delete(id); return n; });
      setNotice(err.message);
    });
  }
  const current = chat.current;
  const title = conversations?.find((c) => c.id === chat.currentId);
  /** The latest reply's time: from this thread, or the history's (older turns didn't keep one). */
  const lastSent = items.reduce<string | undefined>((at, m) => (m.role === "llacer" && m.sent && (!at || m.sent > at) ? m.sent : at), undefined)
    ?? (title && title.turns > 0 && !busy ? title.updated : undefined);
  const currentPrivate = !!title?.private || madePrivate.has(chat.currentId);
  const recordActions: RecordActions = {
    open: (s) => setAside(s),
    pathFrom: (slug) => setSearch({ pathFrom: slug }),
    unlock: () => setUnlockAsk({ reason: "The record leaves private entries out while they're locked." }),
  };
  const reloadKey = ctx ? `${ctx.private_tier}:${ctx.counts.entries}:${ctx.counts.topics}:${ctx.selection?.join(",") ?? ""}` : "";
  /** The brains read changed (picker, default brain, registry): reload what depends on them. */
  const brainsChanged = () => { void refresh(); loadSuggestions(); };

  return (
    <BrainsProvider ctx={ctx}>
    <RefsProvider onOpen={openChip}>
      <div className={`shell ${route.view}${talking ? " talking" : ""}`}>
      <header className="masthead">
        <div className="brand"><img src="/favicon.svg" alt="" /><span className="brand-name">llacer</span></div>
        {views}
        <div className="top-right">
          <BrainPicker ctx={ctx} onChange={brainsChanged} onManage={isLocal && (ctx?.brains?.length ?? 0) > 0 ? () => setManageBrains(true) : undefined} />
          {nudgeUi}
          {lockUi}
          {isLocal && remoteOrigin && (
            <button type="button" className="iconbtn" onClick={() => setAddDevice(true)} title="Add a device (a passkey on a phone or laptop)" aria-label="Add a device">
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="4" y="1.5" width="8" height="13" rx="1.6" /><path d="M7 12.2h2" /></svg>
            </button>
          )}
          {ctx?.access.where === "remote" && (
            <button type="button" className="iconbtn" onClick={signOut} title={`Sign out (passkey: ${ctx.access.passkey})`} aria-label="Sign out">⏻</button>
          )}
        </div>
      </header>
      {phone && dock}
      <div className="views-body">
      <div className="app">
        <ConverseRail ctx={ctx} suggestions={suggestions} showIdeas={items.length > 0} busy={busy}
          history={convList} onNew={newConversation}
          onSuggestion={startIdea} onSearch={() => input.current?.focus()}
          onVoice={canListen ? () => { reading.stop(); setVoiceOpen(true); } : undefined} />
        <div className="conv-main">
        <div className="conv-bar">
          <button type="button" className="pill-btn conv-history-btn" onClick={() => { loadConversations(); setHistoryOpen(true); }} title="Conversations">
            ☰ <span className="wide-only">Conversations</span>
            {chat.busyIds.some((id) => id !== chat.currentId) && <span className="conv-dot live" title="llacer is answering in another conversation" />}
            {chat.unseenIds.length > 0 && <span className="conv-dot" title="A new reply in another conversation" />}
          </button>
          <span className="conv-bar-title">
            {title && (title.title ?? (title.private ? "Private conversation" : ""))}
          </span>
          {currentPrivate
            ? <span className="lockchip conv-private" title="This conversation's history is encrypted; reading it later needs an unlock">◌ <span className="wide-only">Private</span></span>
            : convList.onMakePrivate && (
              <button type="button" className="pill-btn" onClick={() => makePrivate(chat.currentId)}
                title="Keep this conversation encrypted: what's been said and everything after. Reading it later needs an unlock. It can't be made public again.">
                ◌ <span className="wide-only">Make private</span>
              </button>
            )}
          {(items.length > 0 || current.state !== "new") && (
            <button type="button" className="pill-btn" onClick={newConversation} title="New conversation">+ <span className="wide-only">New conversation</span></button>
          )}
        </div>
        {title && (
          <div className="conv-times">
            Started <time dateTime={title.created}>{when(title.created)}</time>
            {lastSent && <> · Last reply <time dateTime={lastSent}>{when(lastSent)}</time></>}
          </div>
        )}

        {offline && <div className="banner off" role="alert">⚠ Can't reach llacer. Is the PC on and <code>brain serve</code> running? Away from home, check the VPN is connected.</div>}
        {notice && <div className="banner err" role="alert">{notice} <button type="button" className="linkbtn" onClick={() => setNotice("")}>Dismiss</button></div>}
        {engine && !engine.ok && !offline && (engine.api
          ? <div className="banner off" role="status">⚠ Claude Code isn't available: {engine.reason} llacer can use API credits instead ({engine.api.model}); it asks first, in each conversation.</div>
          : <div className="banner off" role="status">⚠ Claude isn't available: {engine.reason}</div>
        )}

        <main className="thread" ref={thread}>
          {current.state === "loading" && items.length === 0 && <div className="empty"><p className="fine">Opening the conversation…</p></div>}
          {current.sealed !== undefined && current.state !== "locked" && (
            <div className="banner lock">◌ The vault locked, so this private conversation is hidden. <button type="button" className="linkbtn" onClick={() => setUnlockAsk({ reason: "This conversation is private; unlocking shows it again." })}>Unlock</button> to see it.{items.length > 0 && " What's said meanwhile shows below."}</div>
          )}
          {current.state === "locked" && (
            <div className="banner lock">◌ This conversation is private. <button type="button" className="linkbtn" onClick={() => setUnlockAsk({ reason: "This conversation touched private data, so it's kept encrypted." })}>Unlock</button> to read it.</div>
          )}
          {current.state === "error" && (
            <div className="banner err" role="alert">{current.error} <button type="button" className="linkbtn" onClick={() => chat.open(chat.currentId)}>Try again</button></div>
          )}
          {items.length === 0 && current.state === "new" && (
            <div className="empty">
              <h1>What's on your mind?</h1>
              <p>Ask a question, tell me what happened, or tell me what to fix.</p>
              <p className="fine">{ctx ? `${ctx.counts.entries} entries · ${ctx.counts.topics} topics` : " "}</p>
            </div>
          )}
          {items.map((m) => (
            <Message key={m.key} item={m} last={m === lastReply} busy={busy} unlockedNow={isUnlocked}
              onJournal={(text) => void sendText(`Journal this: ${text}`, { fresh: true })}
              onSave={(_r, message) => void sendText(message ?? "save")}
              onChange={() => { setPlaceholder("What should change?"); input.current?.focus(); }}
              onUnlock={(r) => setUnlockAsk(r.waiting
                ? { reason: "llacer asked to read your private data to answer this." } // the waiting tool carries on by itself
                : { reason: "Private entries weren't included in this answer. Unlocking lets llacer check again.", then: recheck(r) })}
              onRecheck={(r) => recheck(r)()}
              onApproval={(r, yes) => void chat.answerApproval(r, yes)}
              onUnqueue={chat.unqueue}
              onReadAloud={canSpeak ? (r) => setAloud((a) => ({ key: r.key, n: (a?.n ?? 0) + 1 })) : undefined} />
          ))}
        </main>

        {showSuggestions && (
          <div className={`suggest${items.length === 0 ? " big" : ""}`} aria-label="Suggestions">
            {suggestions.map((s, i) => (
              <button key={i} type="button" onClick={() => startIdea(s)}>
                <small>{s.label}</small>{s.title}
              </button>
            ))}
          </div>
        )}

        {!phone && route.view === "converse" && dock}

        {voiceOpen && (
          <VoiceMode items={items} send={chat.send}
            onClose={() => setVoiceOpen(false)} onOpen={peekChip} />
        )}
        </div>
        {sideBySide && (
          <ConverseContext items={items} open={aside} reloadKey={reloadKey} actions={recordActions}
            onBack={() => setAside(null)} onExplore={(t) => explore({ view: "explore", sel: { kind: t.kind, id: t.id } })} />
        )}
      </div>
      {route.view === "today" && (
        <Today date={route.date} go={go} reloadKey={ctx ? `${ctx.private_tier}` : ""} onCheckIn={journalToday} checkInBusy={busy}
          onUnlock={() => setUnlockAsk({ reason: "Today leaves private entries out while they're locked." })} />
      )}
      {route.view === "work" && (
        <Work project={route.project} tab={route.tab} go={go} reloadKey={ctx ? `${ctx.private_tier}` : ""} />
      )}
      {route.view === "health" && (
        <Health tab={route.tab} date={route.date} food={route.food} range={route.range} go={go} reloadKey={reloadKey}
          onAsk={(text) => { go({ view: "converse" }); void sendText(text, { fresh: true }); }} />
      )}
      {route.view === "explore" && (
        <Explore route={route} go={go} reloadKey={reloadKey}
          onPathFrom={(slug) => setSearch({ pathFrom: slug })}
          onUnlock={() => setUnlockAsk({ reason: "Explore leaves private entries out while they're locked." })} />
      )}
      </div>
      {!phone && route.view !== "converse" && dock}
      </div>
      {peek && (
        <PeekSheet key={peek.n ?? 0} target={peek.target} label={peek.label} onClose={() => setPeek(null)}
          onUnlock={() => setUnlockAsk({ then: () => setPeek((p) => (p ? { ...p, n: (p.n ?? 0) + 1 } : p)) })}
          onExplore={() => explore({ view: "explore", sel: { kind: peek.target.kind, id: peek.target.id } })} />
      )}
      {search && (
        <SearchPalette title="Path to… (a person, place or other topic)" topicsOnly
          onPick={picked} onClose={() => setSearch(null)} onUnlock={() => { setSearch(null); setUnlockAsk({}); }} />
      )}
      {historyOpen && <ConversationsSheet {...convList} onNew={newConversation} onClose={() => setHistoryOpen(false)} />}
      {addDevice && remoteOrigin && <AddDeviceDialog origin={remoteOrigin} onClose={() => setAddDevice(false)} />}
      {unlockAsk && <UnlockDialog reason={unlockAsk.reason} access={ctx?.access} brains={ctx?.brains} onClose={() => setUnlockAsk(null)} onUnlocked={unlocked} onProgress={() => void refresh()} />}
      {manageBrains && <ManageBrainsDialog onClose={() => setManageBrains(false)} onChanged={brainsChanged} />}
    </RefsProvider>
    </BrainsProvider>
  );
}

const CHANGE_WORDS: Record<string, Record<Change["change"], string>> = {
  entry: { created: "Saved entry", updated: "Updated entry", resolved: "Updated entry" },
  topic: { created: "New record", updated: "Updated record", resolved: "Updated record" },
  todo: { created: "Added to-do", updated: "Updated to-do", resolved: "Closed to-do" },
};

function Message({ item, last, busy, unlockedNow, onJournal, onSave, onChange, onUnlock, onRecheck, onApproval, onUnqueue, onReadAloud }: {
  item: Item; last: boolean; busy: boolean; unlockedNow: boolean;
  onJournal(text: string): void; onSave(r: Reply, message?: string): void; onChange(): void;
  onUnlock(r: Reply): void; onRecheck(r: Reply): void; onApproval(r: Reply, yes: boolean): void; onUnqueue(key: string): void; onReadAloud?: (r: Reply) => void;
}) {
  if (item.role === "me") {
    return (
      <div className={`msg-me${item.queued ? " queued" : ""}`}>
        {item.text}
        <span className="via">
          {item.voice && <>🎙 spoken · </>}
          {item.queued
            ? <>sends when llacer is done · <button type="button" className="linkbtn" onClick={() => onUnqueue(item.key)}>Take back</button></>
            : <button type="button" className="linkbtn" onClick={() => onJournal(item.text)}>Journal this</button>}
        </span>
      </div>
    );
  }
  const r = item;
  const draftActive = last && r.done && !busy;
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
          <Markdown text={r.text} draft={{ active: draftActive, save: (message) => onSave(r, message), change: onChange }} />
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
      {r.done && r.sent && <time className="sent" dateTime={r.sent}>{when(r.sent)}</time>}
      {r.done && r.text && onReadAloud && (
        <div className="answer-actions"><button type="button" className="linkbtn" onClick={() => onReadAloud(r)}>▶ Read aloud</button></div>
      )}
    </div>
  );
}

/** "Oct 13, 2026, 3:42 PM": when a conversation started, or a reply was sent. */
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

/** "5h", "2d": how long since a time, for the journal nudge's indicator. */
function ago(iso: string): string {
  const hours = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 3_600_000));
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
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
