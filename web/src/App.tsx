// Converse: the chat with llacer, by voice or by typing. Replies stream in as Markdown with
// citation chips; tool activity shows as it happens; journal drafts get Save/Change buttons.
// A conversation is for everything: ask, tell llacer what happened (it drafts an entry to
// approve), or tell it what to fix (it just does it, or asks when unsure). Several can be going at
// once; the history (rail on a wide screen, a sheet otherwise) reopens, archives and deletes them.
// "Journal this" starts a new one (the journal nudge's check-in opens on Today); an idea starts one with llacer's
// question as the first bubble, and sends nothing until it's answered.
// Voice mode (hold the orb, or the "◉ Voice mode" pill) is for hands-free talk: it takes over a
// narrow screen, and on a wide one floats over Explore, which follows what llacer mentions. One masthead (brand, views, lock) sits
// over every view. On a wide screen Converse gets a panel for what the conversation touched (and
// the records opened from it) and, wider still, a rail of ideas. The ask box is on every view (at
// the foot of Converse's column, or the top on a phone): Enter asks, and its jump-to list opens
// things in Explore. Ctrl K focuses it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, noteActivity, NotSignedIn, type ContextResponse, type ConversationInfo, type Opening, type SearchHit, type Suggestion } from "./api.ts";
import { newId, useChat, type Reply } from "./chat.ts";
import { Message, when } from "./Message.tsx";
import { AddDeviceDialog, ManageVaultsDialog, PeekSheet, UnlockDialog } from "./Dialogs.tsx";
import { VaultPicker, VaultsProvider } from "./Vaults.tsx";
import { ConversationsSheet, type ConversationListProps } from "./Conversations.tsx";
import { SettingsDialog, type SettingsTab } from "./Settings.tsx";
import { SignIn } from "./SignIn.tsx";
import { RefsProvider, type LinkTarget } from "./Markdown.tsx";
import { Orb, type OrbState } from "./Orb.tsx";
import { canListen, canSpeak, Listener, listenProblem, speakLimit, useReadAloud, useReadPrivate } from "./speech.ts";
import { VoiceMode } from "./VoiceMode.tsx";
import { Explore } from "./Explore.tsx";
import { Today } from "./Today.tsx";
import { newCheckIn, newDiscussion, storeCheckIn, storedCheckIn, type OpenCheckIn } from "./work/CheckIn.tsx";
import { Work } from "./work/Work.tsx";
import { Health } from "./Health.tsx";
import { SearchPalette } from "./Search.tsx";
import { Omnibox } from "./Omnibox.tsx";
import { useWaiting } from "./work/waiting.ts";
import { imageFiles, MAX_PHOTOS, uploadPhoto, type Attachment } from "./photos.ts";
import { closeStaleNudges, takeShared, usePush } from "./push.ts";
import { selectIn, useRoute, type Route, type Selection } from "./router.ts";
import { ConverseContext, ConverseRail } from "./Context.tsx";
import type { RecordActions } from "./Record.tsx";
import { nextChoice, setChoice, useThemeChoice, type ThemeChoice } from "./theme.ts";
import { canStep, DEFAULT as DEFAULT_ZOOM, keyAction, onZoomWheel, setZoom, useZoom, zoomBy } from "./zoom.ts";

const THEME_UI: Record<ThemeChoice, { title: string; label: string; icon: ReactNode }> = {
  system: {
    title: "Theme: follows the system. Switch to dark", label: "Theme: system. Switch to dark",
    icon: <><circle cx="8" cy="8" r="5.8" /><path d="M8 2.2a5.8 5.8 0 0 1 0 11.6z" fill="currentColor" /></>,
  },
  dark: {
    title: "Theme: dark. Switch to light", label: "Theme: dark. Switch to light",
    icon: <path d="M13.2 10.1A5.8 5.8 0 0 1 5.9 2.8a5.8 5.8 0 1 0 7.3 7.3z" />,
  },
  light: {
    title: "Theme: light. Switch to follow the system", label: "Theme: light. Switch to follow the system",
    icon: <><circle cx="8" cy="8" r="2.8" /><path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1" /></>,
  },
};

/** The masthead's theme button: shows the current mode; a click moves to the next (system → dark → light). */
function ThemeButton() {
  const choice = useThemeChoice();
  const ui = THEME_UI[choice];
  return (
    <button type="button" className="iconbtn theme-btn" onClick={() => setChoice(nextChoice(choice))} title={ui.title} aria-label={ui.label}>
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">{ui.icon}</svg>
    </button>
  );
}

const IS_MAC = typeof navigator !== "undefined" && /mac/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "");
const pct = (level: number) => `${level} %`;

/** The masthead's Settings (gear): a popover with the per-device zoom level (#142), and the way to AI settings and About. A dot: a new version is out. */
function SettingsButton({ update, onOpen }: { update?: string; onOpen(tab: SettingsTab): void }) {
  const zoom = useZoom();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const zoomOut = useRef<HTMLButtonElement>(null);
  const zoomIn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    (canStep(zoom, -1) ? zoomOut : zoomIn).current?.focus();
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); gear.current?.focus(); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="settings" ref={box}>
      <button type="button" ref={gear} className="iconbtn" onClick={() => setOpen(!open)} aria-label={update ? `Settings (llacer ${update} is available)` : "Settings"} aria-haspopup="true" aria-expanded={open}
        title={update ? `Settings: llacer ${update} is available` : zoom === DEFAULT_ZOOM ? "Settings" : `Settings: zoom ${pct(zoom)}`}>
        {update && <span className="settings-dot" aria-hidden="true" />}
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="2.2" />
          <path d="M6.9 1.5h2.2l.4 1.8 1.2.7 1.8-.6 1.1 1.9-1.4 1.2v1.4l1.4 1.2-1.1 1.9-1.8-.6-1.2.7-.4 1.8H6.9l-.4-1.8-1.2-.7-1.8.6-1.1-1.9 1.4-1.2V7.3L2.4 6.1l1.1-1.9 1.8.6 1.2-.7z" />
        </svg>
      </button>
      {open && (
        <div className="settings-menu" role="dialog" aria-label="Settings">
          <p className="section-label">Settings</p>
          <div className="settings-row">
            <span className="settings-name">Zoom</span>
            <button type="button" ref={zoomOut} className="iconbtn" onClick={() => zoomBy(-1)} disabled={!canStep(zoom, -1)} aria-label="Zoom out" title={`Zoom out (${IS_MAC ? "⌘" : "Ctrl"} −)`}>−</button>
            <span className="settings-value" aria-live="polite">{pct(zoom)}</span>
            <button type="button" ref={zoomIn} className="iconbtn" onClick={() => zoomBy(1)} disabled={!canStep(zoom, 1)} aria-label="Zoom in" title={`Zoom in (${IS_MAC ? "⌘" : "Ctrl"} +)`}>+</button>
          </div>
          <div className="settings-reset">
            <button type="button" className="pill-btn" onClick={() => setZoom(DEFAULT_ZOOM)} disabled={zoom === DEFAULT_ZOOM} title={`Back to ${pct(DEFAULT_ZOOM)}`}>Reset</button>
          </div>
          <p className="settings-hint">{IS_MAC ? "Pinch or Ctrl + scroll, or ⌘ + / − / 0" : "Ctrl + scroll, or Ctrl + / − / 0"}</p>
          <div className="settings-links">
            <button type="button" className="btn-ghost" onClick={() => { setOpen(false); onOpen("ai"); }}>AI settings…</button>
            <button type="button" className="btn-ghost" onClick={() => { setOpen(false); onOpen("about"); }}>{update ? `Update to ${update}…` : "About llacer…"}</button>
          </div>
        </div>
      )}
    </div>
  );
}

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
  /** Photos picked for the next message (uploaded as soon as they're picked). */
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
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
  const [manageVaults, setManageVaults] = useState(false);
  /** Wide Converse: what's opened in the context panel. */
  const [aside, setAside] = useState<LinkTarget | null>(null);
  /** The history (null until loaded), and whether its sheet is open. */
  const [conversations, setConversations] = useState<ConversationInfo[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Made private here, before the history says so (a new conversation isn't listed until its first message). */
  const [madePrivate, setMadePrivate] = useState<Set<string>>(() => new Set());
  /** The daily check-in open in Today's side panel. */
  const [checkIn, setCheckIn] = useState<OpenCheckIn | null>(storedCheckIn);
  /** A conversation on Today waiting for the user's answer: the ask box steps back to a pill. */
  const waiting = useWaiting();
  /** The ask box opened out of its pill (Ctrl K, /, a click). */
  const [askOpen, setAskOpen] = useState(false);
  /** Enter in the ask box while llacer waits: asking whether that was the answer. */
  const [catching, setCatching] = useState(false);
  const wide = useMedia(WIDE);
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
  // Conversations are encrypted with the default vault: its lock is the one that hides them.
  const convTier = ctx?.vaults?.find((b) => b.id === ctx.default_vault)?.private_tier ?? tier;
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

  // Ctrl K (⌘K on a Mac), or / when not typing, goes to the ask box, from any view.
  // Ctrl (⌘) + = / + / − / 0 zooms the app, also while typing, as browser zoom does (#142).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const zoom = keyAction(e);
      if (zoom) {
        e.preventDefault(); // also at a limit, so the browser doesn't take over
        zoomBy(zoom === "in" ? 1 : zoom === "out" ? -1 : 0);
        return;
      }
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if (((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") || (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        setAskOpen(true);
        input.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // Ctrl + wheel (and a trackpad pinch) zooms the app, except over a drawing, which takes it first (see zoom.ts).
  useEffect(() => {
    window.addEventListener("wheel", onZoomWheel, { passive: false });
    return () => window.removeEventListener("wheel", onZoomWheel);
  }, []);

  /** On a wide screen voice mode floats over Explore, so going there doesn't end the call. */
  const floatingCall = voiceOpen && wide;
  /** Opens something in Explore (from a chip, the peek sheet or search). */
  const explore = useCallback((r: Route) => {
    setPeek(null);
    if (!wide) setVoiceOpen(false);
    go(r);
  }, [go, wide]);
  const routeRef = useRef(route);
  routeRef.current = route;
  /** Explore's following has pushed a history entry this call: later follows replace it, so Back leaves them in one step. */
  const followedThisCall = useRef(false);
  /** Selects what llacer mentioned in the lens on screen, during a floating call (nothing when Explore isn't showing). */
  const followMention = useCallback((t: LinkTarget) => {
    const r = routeRef.current;
    if (r.view !== "explore" || (r.sel?.kind === t.kind && r.sel.id === t.id)) return;
    go(selectIn(r, { kind: t.kind, id: t.id }), { replace: followedThisCall.current });
    followedThisCall.current = true;
  }, [go]);
  function picked(hit: SearchHit) {
    const from = search?.pathFrom;
    setSearch(null);
    if (from && hit.kind === "topic") explore({ view: "explore", sel: { kind: "topic", id: from }, path: [from, hit.id] });
    else explore({ view: "explore", sel: { kind: hit.kind, id: hit.id } });
  }
  /** Picked from the ask box's jump-to list: selected in the lens on screen, if Explore is. */
  function jumped(hit: SearchHit) {
    setDraft("");
    const sel: Selection = { kind: hit.kind, id: hit.id };
    explore(route.view === "explore" ? selectIn(route, sel) : { view: "explore", sel });
  }
  /** A chip in voice mode, or in Converse without room for the context panel: a peek (dates go to Explore). */
  const peekChip = useCallback((target: LinkTarget, label: string) => {
    if (target.kind === "date") explore({ view: "explore", sel: { kind: "date", id: target.id } });
    else setPeek({ target, label });
  }, [explore]);
  /** A chip in Converse on a wide screen opens in the context panel, beside the conversation. */
  const sideBySide = wide && route.view === "converse";
  const openChip = useCallback((target: LinkTarget, label: string) => {
    if (floatingCall) {
      // A chip clicked during a floating call: selected in Explore (a history entry of its own), and the call goes on.
      setPeek(null);
      const r = routeRef.current;
      const sel: Selection = { kind: target.kind, id: target.id };
      go(r.view === "explore" ? selectIn(r, sel) : { view: "explore", sel });
      followedThisCall.current = false; // the next follow pushes, so Back still reaches this pick
    } else if (sideBySide) setAside(target);
    else peekChip(target, label);
  }, [floatingCall, sideBySide, peekChip, go]);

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
  // Private vault data isn't read aloud unless the user allowed it (the reply is on screen anyway).
  const [readPrivate] = useReadPrivate();
  const reading = useReadAloud(voiceOpen || !aloud ? null : `${aloud.key}#${aloud.n}`, aloudReply?.text ?? "", aloudReply?.done ?? false,
    { limit: speakLimit(aloudReply, items, readPrivate) });

  /** Sends a message: in the conversation showing, or (`fresh`) in a new one. */
  const sendText = useCallback(async (text: string, opts: { voice?: boolean; fresh?: boolean; photos?: string[] } = {}) => {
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

  /**
   * "Interview me about these years", from an empty stretch of the Explore river: like an idea, a
   * new conversation opens with llacer's question, and nothing is sent until the user answers.
   */
  const interviewAbout = useCallback((from: number, to: number) => {
    const span = from === to ? `in ${from}` : `from ${from} to ${to}`;
    const range = from === to ? String(from) : `${from}–${to}`;
    setAside(null);
    chat.openWith({
      ask: `Nothing's recorded ${span}. What was going on for you ${from === to ? "that year" : "then"}? Where were you living, and what filled your days?`,
      context: `The user tapped the empty stretch ${range} on the Explore river and asked to be interviewed about it. Follow the interview-me skill for this period only: ask for the outline first (home, work, who was around), then the big moments. Journal each answer with an honest occurred_precision. If they only fill part of it, add a gap to-do for the rest.`,
    });
    setPlaceholder("Your answer…");
    go({ view: "converse" });
    input.current?.focus();
  }, [chat.openWith, go]);

  /**
   * The daily check-in (journal-today), from the journal nudge's indicator, its toast or Today's
   * "Check in": in Today's side panel, beside the journal. One already open today just shows.
   */
  const journalToday = useCallback(() => {
    go({ view: "today" });
    setCheckIn((open) => {
      if (open && !open.title && storedCheckIn()?.id === open.id) return open;
      const next = newCheckIn(newId());
      storeCheckIn(next);
      return next;
    });
  }, [go]);
  /** A talk about a flagged entry (its ⚑ on Today), in the check-in's panel. */
  const discuss = useCallback((opening: Opening, title: string) => {
    const next = newDiscussion(newId(), opening, title);
    storeCheckIn(next);
    setCheckIn(next);
  }, []);
  // Once the check-in has sent its first message, it mustn't send it again (Today remounting),
  // and once it's shown, a remount reads it back from the server.
  useEffect(() => {
    if ((checkIn?.seed || checkIn?.fresh) && route.view === "today") setCheckIn({ id: checkIn.id, date: checkIn.date, title: checkIn.title, opening: checkIn.opening });
  }, [checkIn, route.view]);
  const closeCheckIn = () => { setCheckIn(null); storeCheckIn(null); };
  // The toast's "Journal now" opens /?journal: start the check-in once, then tidy the address.
  const fromToast = useRef(new URLSearchParams(location.search).has("journal"));
  useEffect(() => {
    if (!fromToast.current || !ctx) return;
    fromToast.current = false;
    history.replaceState(history.state, "", location.pathname);
    journalToday();
  }, [ctx, journalToday]);
  // The desktop app's tray "Unlock…" opens /?unlock: show the Unlock dialog once, then tidy the address.
  const fromTray = useRef(new URLSearchParams(location.search).has("unlock"));
  useEffect(() => {
    if (!fromTray.current || !ctx) return;
    fromTray.current = false;
    history.replaceState(history.state, "", location.pathname);
    if (ctx.private_tier !== "unlocked") setUnlockAsk({});
  }, [ctx]);
  // Its "About and updates…" opens /?settings=about.
  const [settings, setSettings] = useState<SettingsTab | null>(() => {
    const tab = new URLSearchParams(location.search).get("settings");
    return tab === "ai" || tab === "about" ? tab : null;
  });
  useEffect(() => {
    if (new URLSearchParams(location.search).has("settings")) history.replaceState(history.state, "", location.pathname);
  }, []);
  // Its "Add a phone…" opens /?adddevice: the passkey QR code, or why there isn't one yet.
  const addFromTray = useRef(new URLSearchParams(location.search).has("adddevice"));
  useEffect(() => {
    if (!addFromTray.current || !ctx || !isLocal) return;
    addFromTray.current = false;
    history.replaceState(history.state, "", location.pathname);
    api.auth().then((a) => {
      setRemoteOrigin(a.remote_origin ?? null);
      if (a.remote_origin) setAddDevice(true);
      else setNotice("A phone reaches llacer through remote access (HTTPS on your own host name, over your VPN), which isn't set up on this PC yet. See docs/remote-access.md, then add the phone from here.");
    }, (err) => setNotice((err as Error).message));
  }, [ctx, isLocal]);

  // Out of its pill, the ask box goes back once llacer waits on something else.
  useEffect(() => {
    setCatching(false);
    if (document.activeElement !== input.current) setAskOpen(false);
  }, [waiting]);
  useEffect(() => { if (askOpen) input.current?.focus(); }, [askOpen]);
  const pill = !!waiting && route.view !== "converse" && !askOpen && !draft && !attachments.length && !listening;

  /** The ask box's text, sent as the answer llacer is waiting for. */
  function replyThere() {
    if (!waiting) return;
    const text = draft.trim();
    setDraft("");
    setCatching(false);
    setAskOpen(false);
    waiting.focus();
    waiting.send(text);
  }

  /** Enter in the ask box. Outside Converse a new conversation starts, in Converse. While a
   *  conversation on Today waits for an answer, it asks first whether this is that answer (`asking`: it isn't). */
  function submit(asking = false) {
    if (attachments.some((a) => !a.id && !a.error)) return; // a photo is still uploading
    const photos = attachments.flatMap((a) => (a.id ? [a.id] : []));
    if (!draft.trim() && !photos.length) return; // while llacer answers, it waits its turn (a queued bubble)
    if (waiting && route.view !== "converse" && !photos.length && !asking) {
      if (catching) replyThere();
      else setCatching(true);
      return;
    }
    setCatching(false);
    const text = draft;
    setDraft("");
    for (const a of attachments) URL.revokeObjectURL(a.preview);
    setAttachments([]);
    if (route.view === "converse") { void sendText(text, { photos }); return; }
    go({ view: "converse" });
    void sendText(text, { fresh: true, photos });
  }

  // --- Photos with a message: picked, pasted or dropped; shrunk and uploaded right away ------
  function addPhotos(files: File[]) {
    const room = MAX_PHOTOS - attachments.length;
    if (room <= 0) return;
    for (const file of files.slice(0, room)) {
      const a: Attachment = { key: `${Date.now()}-${Math.random()}`, preview: URL.createObjectURL(file) };
      setAttachments((xs) => [...xs, a]);
      const set = (patch: Partial<Attachment>) => setAttachments((xs) => xs.map((x) => (x.key === a.key ? { ...x, ...patch } : x)));
      uploadPhoto(file).then((r) => set({ id: r.id }), (err) => {
        if (err instanceof NotSignedIn) setSignedIn(false);
        set({ error: (err as Error).message });
      });
    }
    input.current?.focus();
  }
  function dropPhoto(key: string) {
    setAttachments((xs) => xs.filter((x) => { if (x.key === key) URL.revokeObjectURL(x.preview); return x.key !== key; }));
  }
  const uploading = attachments.some((a) => !a.id && !a.error);
  const canSend = !!draft.trim() || attachments.some((a) => a.id);

  // --- Talking in Converse: tap the orb to talk, or hold it for voice mode ------------------
  function listen() {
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
    });
  }
  /**
   * Voice mode, from the orb's long-press, the "◉ Voice mode" pill or the rail. A tap's
   * listening is dropped (nothing heard is sent) and reading aloud stops. On a wide screen the
   * call floats over Explore, so it goes there.
   */
  function openVoice() {
    const problem = listenProblem();
    if (problem) { setVoiceError(problem); return; }
    if (listener.current.active) listener.current.abort();
    setListening(false);
    setHeard("");
    setVoiceError("");
    reading.stop();
    followedThisCall.current = false;
    setVoiceOpen(true);
    if (wide) {
      setPeek(null);
      if (route.view !== "explore") go({ view: "explore" });
    }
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

  const notifications = usePush(setNotice, !!ctx);
  // A pushed nudge that's over (journaled since) shouldn't stay in the phone's notifications.
  useEffect(() => { if (ctx) void closeStaleNudges(!!ctx.nudges?.some((n) => n.kind === "journal")).catch(() => {}); }, [ctx]);
  // Shared to llacer from another app (Android's share sheet): its text and photos into the ask
  // box. Looked for on every start, not only at /?share, in case a sign-in came in between.
  const shareChecked = useRef(false);
  useEffect(() => {
    if (shareChecked.current || !ctx) return;
    shareChecked.current = true;
    if (new URLSearchParams(location.search).has("share")) history.replaceState(history.state, "", location.pathname);
    void takeShared().then((shared) => {
      if (!shared) return;
      if (shared.text) setDraft((d) => (d ? `${d}\n${shared.text}` : shared.text));
      if (shared.photos.length) addPhotos(shared.photos);
      input.current?.focus();
    }).catch((err) => setNotice((err as Error).message));
  }, [ctx]);
  if (!signedIn) return <SignIn />;
  const engine = ctx?.engine;
  const isUnlocked = ctx?.private_tier === "unlocked";
  const showSuggestions = !busy && suggestions.length > 0;
  const transcript = listening ? heard || "Listening…" : voiceError || (busy && lastReply?.status) || "";
  /** Beside Explore, Converse shows only once there's a conversation; the ask box starts one. */
  const views = (
    <nav className="views seg" aria-label="View">
      <button type="button" aria-pressed={route.view === "converse"} onClick={() => go({ view: "converse" })}>Converse</button>
      <button type="button" aria-pressed={route.view === "today"} onClick={() => go(route.view === "today" ? route : { view: "today" })}>Today</button>
      <button type="button" aria-pressed={route.view === "explore"} onClick={() => go(route.view === "explore" ? route : { view: "explore" })}>Explore</button>
      <button type="button" aria-pressed={route.view === "projects"} onClick={() => go(route.view === "projects" ? route : { view: "projects" })}>Projects</button>
      <button type="button" aria-pressed={route.view === "health"} onClick={() => go(route.view === "health" ? route : { view: "health" })}>Health</button>
    </nav>
  );
  const journalNudge = ctx?.nudges?.find((n) => n.kind === "journal");
  const nudgeUi = journalNudge && (
    <button type="button" className="lockchip nudge" onClick={journalToday}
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
   * The transcript line and the ask box: in Converse's column on Converse, at the foot of Today's
   * journal and of Explore's canvas, centered under the other views at the same width, and at the top of every view on a phone.
   */
  const dock = voiceOpen ? null : (
    <div className="dock" onBlur={(e) => { if (!draft.trim() && !e.currentTarget.contains(e.relatedTarget as Node | null)) setAskOpen(false); }}>
      {(route.view === "converse" || transcript) && (
        <div className="transcript-row">
          <div className={`transcript${listening ? " live" : ""}`} aria-live="polite">{transcript}</div>
          {canListen && route.view === "converse" && (
            <button type="button" className="pill-btn" title="Talk hands-free (or hold the orb)" onClick={openVoice}>
              ◉ Voice mode
            </button>
          )}
        </div>
      )}
      {catching && waiting && (
        <div className="ask-catch" role="alert">
          <span>llacer is waiting for your answer in <b>{waiting.title}</b>. Is this it?</span>
          <button type="button" className="btn-primary" onClick={replyThere}>Reply there <span className="kbd">Enter</span></button>
          <button type="button" className="btn-ghost" onClick={() => submit(true)}>Ask separately</button>
        </div>
      )}
      {pill ? (
        <button type="button" className="ask-pill" onClick={() => setAskOpen(true)} title="Ask llacer something else, or jump to a person, place, entry or date (Ctrl K)">
          <span aria-hidden="true">⌕</span> Ask or jump <span className="kbd">/</span>
        </button>
      ) : (
      <Omnibox value={draft} onChange={(v) => { setDraft(v); setCatching(false); }} onAsk={() => submit()} onJump={jumped} inputRef={input}
        below={phone} placeholder={placeholder ?? (route.view === "converse" ? PLACEHOLDER : "Ask, or jump to a person, place, entry or date…")}
        onUnlock={() => setUnlockAsk({})} onFiles={addPhotos}
        attached={attachments.length > 0 && (
          <ul className="attached" aria-label="Photos to send">
            {attachments.map((a) => (
              <li key={a.key} className={a.error ? "failed" : a.id ? "" : "uploading"} title={a.error}>
                <img src={a.preview} alt="" />
                {a.error && <span className="why">✗</span>}
                <button type="button" aria-label="Remove photo" onClick={() => dropPhoto(a.key)}>×</button>
              </li>
            ))}
            {attachments.some((a) => a.error) && <li className="fine">{attachments.find((a) => a.error)!.error}</li>}
          </ul>
        )}>
        <input ref={photoInput} type="file" accept="image/*" multiple hidden
          onChange={(e) => { addPhotos(imageFiles(e.target.files)); e.target.value = ""; }} />
        {/* On a phone: straight to the camera, for a plate or a label, besides picking from the gallery. */}
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden
          onChange={(e) => { addPhotos(imageFiles(e.target.files)); e.target.value = ""; }} />
        {phone && (
          <button type="button" className="attach" aria-label="Take a photo (a label or a plate)" title="Take a photo: a nutrition label or a plate of food"
            disabled={attachments.length >= MAX_PHOTOS} onClick={() => cameraInput.current?.click()}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
          </button>
        )}
        <button type="button" className="attach" aria-label="Add a photo (a label or a plate)" title="Add a photo: a nutrition label or a plate of food"
          disabled={attachments.length >= MAX_PHOTOS} onClick={() => photoInput.current?.click()}>
          {phone
            ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="1.5" /><circle cx="9" cy="10" r="1.6" /><path d="M5 17l5-4.5 3.5 3 2.5-2 3 3.5" /></svg>
            : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>}
        </button>
        {canSend || uploading
          ? <button className="send" disabled={uploading} aria-label={uploading ? "Uploading the photo" : busy ? "Send when llacer is done" : "Send"} title={uploading ? "Uploading the photo…" : busy ? "Goes as soon as llacer finishes this answer" : undefined}>Send</button>
          : <Orb state={orbState} title={canListen ? undefined : listenProblem() ?? undefined}
              onTap={tapOrb} onLongPress={openVoice} />}
      </Omnibox>
      )}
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
  /** The vaults read changed (picker, default vault, registry): reload what depends on them. */
  const vaultsChanged = () => { void refresh(); loadSuggestions(); };

  return (
    <VaultsProvider ctx={ctx}>
    <RefsProvider onOpen={openChip}>
      <div className={`shell ${route.view}`}>
      <header className="masthead">
        <div className="brand"><img src="/favicon.svg" alt="" /><span className="brand-name">llacer</span></div>
        {views}
        <div className="top-right">
          <VaultPicker ctx={ctx} onChange={vaultsChanged} onManage={isLocal && (ctx?.vaults?.length ?? 0) > 0 ? () => setManageVaults(true) : undefined} />
          {nudgeUi}
          {lockUi}
          <ThemeButton />
          <SettingsButton update={ctx?.update} onOpen={setSettings} />
          {notifications.available && (
            <button type="button" className={`iconbtn${notifications.on ? " on" : ""}`} onClick={() => void notifications.toggle()} disabled={notifications.busy}
              title={notifications.on ? "Notifications are on for this device (journal reminders). Turn them off" : "Get journal reminders on this device, even with llacer closed"}
              aria-label={notifications.on ? "Turn notifications off on this device" : "Turn notifications on for this device"} aria-pressed={notifications.on}>
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill={notifications.on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4"><path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1.2 1.3H2.8z" /><path d="M6.6 14.2a1.5 1.5 0 0 0 2.8 0" /></svg>
            </button>
          )}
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
          onVoice={canListen ? openVoice : undefined} />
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

        {offline && <div className="banner off" role="alert">⚠ Can't reach llacer. Is the PC on and <code>llacer serve</code> running? Away from home, check the VPN is connected.</div>}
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
              onSave={(_r, message) => void sendText(message ?? "save")} onCardChanges={chat.noteCard} wasPublic={chat.cardPublic}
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
        </div>
        {sideBySide && (
          <ConverseContext items={items} open={aside} reloadKey={reloadKey} actions={recordActions}
            onBack={() => setAside(null)} onExplore={(t) => explore({ view: "explore", sel: { kind: t.kind, id: t.id } })} />
        )}
      </div>
      {route.view === "today" && (
        <Today date={route.date} go={go} reloadKey={ctx ? `${ctx.private_tier}` : ""} onCheckIn={journalToday} onDiscuss={discuss}
          checkIn={checkIn} onCloseCheckIn={closeCheckIn} onTurnDone={() => { void refresh(); loadConversations(); }}
          onConverse={(id) => { setAside(null); setPlaceholder(null); chat.open(id); closeCheckIn(); go({ view: "converse" }); }}
          unlocked={isUnlocked} onSignedOut={() => setSignedIn(false)} dock={phone ? undefined : dock}
          onUnlock={() => setUnlockAsk({ reason: "Today leaves private entries out while they're locked." })} />
      )}
      {route.view === "projects" && (
        <Work project={route.project} tab={route.tab} week={route.week} go={go} reloadKey={ctx ? `${ctx.private_tier}` : ""} />
      )}
      {route.view === "health" && (
        <Health tab={route.tab} date={route.date} food={route.food} range={route.range} go={go} reloadKey={reloadKey}
          onAsk={(text, photos) => { go({ view: "converse" }); void sendText(text, { fresh: true, photos }); }} />
      )}
      {route.view === "explore" && (
        <Explore route={route} go={go} reloadKey={reloadKey} dock={phone ? undefined : dock}
          onPathFrom={(slug) => setSearch({ pathFrom: slug })}
          onInterview={interviewAbout}
          onUnlock={() => setUnlockAsk({ reason: "Explore leaves private entries out while they're locked." })} />
      )}
      </div>
      {!phone && route.view !== "converse" && route.view !== "today" && route.view !== "explore" && dock}
      </div>
      {/* Outside the views, so it shows on every one; one instance, so a layout change never restarts the call. */}
      {voiceOpen && (
        <VoiceMode items={items} send={chat.send} layout={wide ? "float" : "full"}
          onClose={() => setVoiceOpen(false)} onOpen={wide ? openChip : peekChip}
          onMention={followMention} />
      )}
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
      {unlockAsk && <UnlockDialog reason={unlockAsk.reason} access={ctx?.access} vaults={ctx?.vaults} onClose={() => setUnlockAsk(null)} onUnlocked={unlocked} onProgress={() => void refresh()} />}
      {settings && <SettingsDialog tab={settings} onTab={setSettings} engine={engine} onClose={() => { setSettings(null); void refresh(); }} />}
      {manageVaults && <ManageVaultsDialog onClose={() => setManageVaults(false)} onChanged={vaultsChanged} />}
    </RefsProvider>
    </VaultsProvider>
  );
}

/** "5h", "2d": how long since a time, for the journal nudge's indicator. */
function ago(iso: string): string {
  const hours = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 3_600_000));
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
