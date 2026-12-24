// The app: the shell around every view (Shell.tsx), and what the views share: the chats, what's
// typed in them, the voice, the lock and the dialogs. The Assistant (Assistant.tsx) is a pane beside
// the view, to resize, hide or maximize (pane.ts), or a view of its own on a phone, which has a shell and
// a shorter set of screens of its own (phone/; docs/decisions/design-d4-phone.md). "Jump or ask" in
// the top bar (AskBox.tsx) opens things in Explore and asks in the chat that's open there.
// Any chat journals by itself (journal.ts), so "new entry" anywhere just means typing in it; the
// journal nudge's check-in opens on Today. An idea starts a chat with llacer's question as the first bubble, and sends nothing until it's answered.
// Voice mode (hold the orb, or the wave button) is for hands-free talk in the chat that's open: in the
// pane, or over the whole screen (always on a phone). Explore beside it follows what llacer mentions.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, NotSignedIn, type ContextResponse, type ConversationInfo, type Opening, type SearchHit, type Suggestion } from "./api.ts";
import { newId, useChat, type Reply } from "./chat.ts";
import { Assistant, AssistantStrip, Composer, PaneIcon } from "./Assistant.tsx";
import { AskBox } from "./AskBox.tsx";
import { useDrafts } from "./drafts.ts";
import { JournalContext, useJournalState, type Card, type Journal } from "./journal.ts";
import { JournalEditor } from "./JournalEditor.tsx";
import { usePane } from "./pane.ts";
import { PeekSheet, UnlockDialog } from "./Dialogs.tsx";
import { VaultPicker, VaultsProvider } from "./Vaults.tsx";
import type { ConversationListProps } from "./Conversations.tsx";
import { SignIn } from "./SignIn.tsx";
import { RefsProvider, type LinkTarget } from "./Markdown.tsx";
import type { OrbState } from "./Orb.tsx";
import { canSpeak, Listener, listenProblem, needsVoiceSetup, speakLimit, useListensWith, useReadAloud, useReadPrivate } from "./speech.ts";
import { VoiceMode, type VoiceLayout } from "./VoiceMode.tsx";
import { useVoiceSettings } from "./voiceSetup.ts";
import { Today } from "./Today.tsx";
import { CHECK_IN, newCheckIn, newDiscussion, storeCheckIn, storedCheckIn, type OpenCheckIn } from "./work/CheckIn.tsx";
import { Health } from "./Health.tsx";
import { SearchPalette } from "./Search.tsx";
import { closeStaleNudges, takeShared, usePush } from "./push.ts";
import { selectIn, useRoute, type ExploreRoute, type Route, type Selection } from "./router.ts";
import { ConversationContext } from "./Context.tsx";
import type { RecordActions } from "./Record.tsx";
import { Shell } from "./Shell.tsx";
import { LockButton, MOD, SettingsMenu, TopBar } from "./TopBar.tsx";
import { inDesktopApp, openSettingsWindow, usePageCommands } from "./desktop.ts";
import { PHONE, useKeepUnlocked, useMedia } from "./hooks.ts";
import { useDesktopViews, useSettings } from "./lazyViews.ts";
import { LoadPart } from "./LoadPart.tsx";
import { useBackCloses } from "./phone/back.ts";
import { More } from "./phone/More.tsx";
import { leftOut, OnDesktop } from "./phone/OnDesktop.tsx";
import { PhonePeople } from "./phone/People.tsx";
import { goBack, PhoneShell } from "./phone/PhoneShell.tsx";
import { PhoneProjects } from "./phone/Projects.tsx";
import { timeStrip } from "./prefs.ts";
import { tellOthers, useOthers } from "./sync.ts";
import { useZoomInput, zoomBy } from "./zoom.ts";

/** From this width a maximized Assistant shows what it touched beside the chat (shell.css). */
const WIDE = "(min-width: 1100px)";
/** The time spine shows from this size; a phone, or a very low window, needs the room for the view. */
const SPINE = "(min-width: 768px) and (min-height: 600px)";
/** A pause this long ends dictation (longer than voice mode's: nobody's waiting to answer). */
const DICTATION_PAUSE_MS = 2000;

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
  const drafts = useDrafts((err) => { if (err instanceof NotSignedIn) setSignedIn(false); });
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [unlockAsk, setUnlockAsk] = useState<UnlockAsk | null>(null);
  const [peek, setPeek] = useState<{ target: LinkTarget; label: string; n?: number } | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  /** Voice mode over the whole screen, where it could be in the pane. */
  const [voiceFull, setVoiceFull] = useState(false);
  /** Its place in the Assistant's pane (null while that's hidden), and the one outside the views. */
  const [voiceSlot, setVoiceSlot] = useState<HTMLElement | null>(null);
  const [voiceOver, setVoiceOver] = useState<HTMLElement | null>(null);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [voiceError, setVoiceError] = useState("");
  const [aloud, setAloud] = useState<{ key: string; n: number } | null>(null);
  const listener = useRef(new Listener());
  /** The Assistant's composer, and "Jump or ask" in the top bar. */
  const composer = useRef<HTMLTextAreaElement>(null);
  const askInput = useRef<HTMLTextAreaElement>(null);
  const autoOpened = useRef(new Set<string>());
  const [route, go] = useRoute();
  /** Search is open: a phone's "Jump to…", or picking the other end of a path from this topic. */
  const [search, setSearch] = useState<{ pathFrom?: string } | null>(null);
  /** A maximized Assistant: what's opened beside the chat. */
  const [aside, setAside] = useState<LinkTarget | null>(null);
  /** The history (null until loaded). */
  const [conversations, setConversations] = useState<ConversationInfo[] | null>(null);
  /** Made private here, before the history says so (a new conversation isn't listed until its first message). */
  const [madePrivate, setMadePrivate] = useState<Set<string>>(() => new Set());
  /** The daily check-in open in Today's side panel. */
  const [checkIn, setCheckIn] = useState<OpenCheckIn | null>(storedCheckIn);
  const wide = useMedia(WIDE);
  const phone = useMedia(PHONE);
  useLayoutEffect(() => { document.documentElement.classList.toggle("phone", phone); }, [phone]);
  const desktop = useDesktopViews(!phone);
  const settings = useSettings(!phone || route.view === "settings");
  const roomForSpine = useMedia(SPINE);
  const hovers = useMedia("(hover: hover)");
  const stripOnHover = timeStrip.use() === "hover" && hovers;
  const [pane, setPane] = usePane();
  /** The Assistant is on screen. */
  const assistantShown = phone ? route.view === "assistant" : pane.open && route.view !== "settings";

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

  // Research is this PC's: it reads folders here, and a phone has no room for it.
  const canResearch = !phone && !!ctx?.research;
  useEffect(() => {
    if (ctx && !phone && !canResearch && route.view === "research") go({ view: "today" }, { replace: true });
  }, [ctx, phone, canResearch, route.view, go]);

  const journalRef = useRef<Journal | null>(null);
  const chat = useChat({
    onSignedOut: () => setSignedIn(false), onTurnDone: () => { void refresh(); loadSuggestions(); loadConversations(); journalRef.current?.refresh(); },
    onChange: (c) => journalRef.current?.noted(c),
    hidden: !assistantShown && !voiceOpen, keep: drafts.has,
  });
  const { items, busy } = chat;
  const chatRef = useRef(chat);
  chatRef.current = chat;
  useEffect(() => { if (conversations) chat.sync(conversations); }, [conversations, chat.sync]);

  /** Brings the Assistant up: opens its pane, or goes to it on a phone. `focus`: to type in it. */
  const showAssistant = useCallback((focus = false) => {
    if (phone) go({ view: "assistant" });
    else setPane({ open: true });
    if (!focus) return;
    if (composer.current && !phone) composer.current.focus();
    else requestAnimationFrame(() => { // once it's there (a phone's Today has a box of its own until then)
      const box = composer.current;
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length); // after what's in it, not before
    });
  }, [phone, go, setPane]);
  // A phone's address for it, on a wide screen (a link, or the window got wider): the pane, beside Today.
  useEffect(() => {
    if (phone || (route.view !== "assistant" && route.view !== "more")) return;
    if (route.view === "assistant") setPane({ open: true });
    go({ view: "today" }, { replace: true });
  }, [phone, route.view, go, setPane]);
  // Going somewhere uncovers it (but not to Settings and back).
  const covered = !phone && pane.open && pane.maximized;
  const lastRoute = useRef(route);
  useEffect(() => {
    const was = lastRoute.current;
    if (was === route) return;
    lastRoute.current = route;
    if (covered && route.view !== "settings" && was.view !== "settings") setPane({ maximized: false });
  }, [route, covered, setPane]);

  // Locking or unlocking changes what the history can show: private titles, a private conversation's turns.
  const tier = ctx?.private_tier;
  /** The entry open in the editor from its card in a chat (`n`: opened again after an unlock). */
  const [editing, setEditing] = useState<{ card: Card; n: number } | null>(null);
  const journal = useJournalState({
    reloadKey: `${tier ?? ""}:${ctx?.selection?.join(",") ?? ""}`,
    onEdit: (card) => setEditing({ card, n: 0 }),
    onUnlock: (reason, then) => setUnlockAsk({ reason, then }),
  });
  journalRef.current = journal;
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
  useKeepUnlocked(unlockedNow);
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
  /** The vaults read changed (picker, default vault, registry): reload what depends on them. */
  const vaultsChanged = useCallback(() => { void refresh(); loadSuggestions(); }, [refresh, loadSuggestions]);
  // The Settings window (the desktop app's), or another tab, changed something.
  useOthers((what) => { if (what === "context") vaultsChanged(); });

  useZoomInput();
  // Ctrl K (⌘K on a Mac), or / when not typing, goes to "Jump or ask", from any view. Ctrl J hides
  // the Assistant or brings it back, Ctrl T starts a chat, and Ctrl Tab goes to the next one (a
  // browser keeps those two for its own tabs; the desktop app's menu has Ctrl T).
  // Ctrl , opens Settings (in the desktop app its menu does), which has no use for the others.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (routeRef.current.view === "settings") return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "," && !inDesktopApp()) {
        e.preventDefault();
        if (!document.querySelector('[aria-modal="true"]')) keys.current.settings();
        return;
      }
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if (((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") || (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        const box = askInput.current ?? composer.current;
        if (box) box.focus();
        else setSearch({});
        return;
      }
      if (e.altKey || document.querySelector('[aria-modal="true"]')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "j") keys.current.toggle();
      else if (mod && !e.shiftKey && e.key.toLowerCase() === "t" && !document.documentElement.classList.contains("desktop")) keys.current.newChat();
      else if (e.ctrlKey && e.key === "Tab") keys.current.cycle(e.shiftKey ? -1 : 1);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** Opens something in Explore (from a chip, the peek sheet or search). Voice mode gives up the whole screen for it. */
  const explore = useCallback((r: Route) => {
    setPeek(null);
    if (phone) setVoiceOpen(false);
    else setVoiceFull(false);
    go(r);
  }, [go, phone]);
  const routeRef = useRef(route);
  routeRef.current = route;
  /** Explore's following has pushed a history entry this call: later follows replace it, so Back leaves them in one step. */
  const followedThisCall = useRef(false);
  /** Selects what llacer mentioned in the lens on screen, during a call (nothing when Explore isn't showing). */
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
    const sel: Selection = { kind: hit.kind, id: hit.id };
    explore(route.view === "explore" ? selectIn(route, sel) : { view: "explore", sel });
  }
  /** A chip in voice mode, or in the Assistant beside another view: a peek (dates go to Explore). */
  const peekChip = useCallback((target: LinkTarget, label: string) => {
    if (target.kind === "date") explore({ view: "explore", sel: { kind: "date", id: target.id } });
    else setPeek({ target, label });
  }, [explore]);
  /** A chip in a maximized Assistant opens beside the conversation; one beside Explore is selected there. */
  const sideBySide = wide && covered;
  const besideExplore = !phone && !covered && route.view === "explore";
  const openChip = useCallback((target: LinkTarget, label: string) => {
    if (sideBySide) setAside(target);
    else if (besideExplore) {
      explore(selectIn(routeRef.current as ExploreRoute, { kind: target.kind, id: target.id }));
      followedThisCall.current = false; // the next follow pushes, so Back still reaches this pick
    } else peekChip(target, label);
  }, [sideBySide, besideExplore, peekChip, explore]);

  const lastReply = [...items].reverse().find((i): i is Reply => i.role === "llacer");

  // A tool is waiting for an unlock right now: show the dialog (once per reply).
  useEffect(() => {
    if (lastReply?.waiting && !autoOpened.current.has(lastReply.key)) {
      autoOpened.current.add(lastReply.key);
      setUnlockAsk({ reason: "llacer asked to read your private data to answer this." });
    }
  }, [lastReply?.waiting, lastReply?.key]);

  // Spoken questions get spoken answers (voice mode reads its own).
  const aloudReply = aloud ? items.find((i): i is Reply => i.role === "llacer" && i.key === aloud.key) : undefined;
  // Private vault data isn't read aloud unless the user allowed it (the reply is on screen anyway).
  const [readPrivate] = useReadPrivate();
  const reading = useReadAloud(voiceOpen || !aloud ? null : `${aloud.key}#${aloud.n}`, aloudReply?.text ?? "", aloudReply?.done ?? false,
    { limit: speakLimit(aloudReply, items, readPrivate) });

  /** Sends a message: in the conversation showing, or (`fresh`) in a new one (with this id). */
  const sendText = useCallback(async (text: string, opts: { voice?: boolean; fresh?: boolean | string; photos?: string[] } = {}) => {
    drafts.setPlaceholder(chatRef.current.currentId, undefined);
    if (opts.fresh) setAside(null);
    const key = await chat.send(text, opts);
    if (key && opts.voice && canSpeak) setAloud({ key, n: 0 });
    return key;
  }, [chat.send, drafts.setPlaceholder]);

  /** llacer asks first: a new chat with its question, in the Assistant. */
  const openWith = useCallback((opening: Opening) => {
    setAside(null);
    chat.openWith(opening);
    showAssistant(true);
  }, [chat.openWith, showAssistant]);

  /**
   * An idea from the empty chat. llacer's question opens a new conversation
   * as its own bubble; the composer waits for the answer, which is the first thing sent.
   */
  const startIdea = useCallback((s: Suggestion) => {
    if (!s.ask) { void sendText(s.text, { fresh: true }); return; }
    openWith({ ask: s.ask, context: s.text });
  }, [openWith, sendText]);

  /**
   * "Interview me about these years", from an empty stretch of the Explore river: like an idea, a
   * new conversation opens with llacer's question, and nothing is sent until the user answers.
   */
  const interviewAbout = useCallback((from: number, to: number) => {
    const span = from === to ? `in ${from}` : `from ${from} to ${to}`;
    const range = from === to ? String(from) : `${from}–${to}`;
    openWith({
      ask: `Nothing's recorded ${span}. What was going on for you ${from === to ? "that year" : "then"}? Where were you living, and what filled your days?`,
      context: `The user tapped the empty stretch ${range} on the Explore river and asked to be interviewed about it. Follow the interview-me skill for this period only: ask for the outline first (home, work, who was around), then the big moments. Journal each answer with an honest occurred_precision. If they only fill part of it, add a gap to-do for the rest.`,
    });
  }, [openWith]);

  /**
   * The daily check-in (journal-today), from the journal nudge's indicator, its toast or Today's
   * "Check in": in Today's side panel, beside the journal. One already open today just shows.
   */
  const journalToday = useCallback(() => {
    // A phone has no room beside the journal: there it's a chat in the Assistant.
    if (phone) {
      const open = storedCheckIn();
      const known = open && !open.title && (chatRef.current.threads[open.id] || !conversationsRef.current || conversationsRef.current.some((c) => c.id === open.id));
      if (known) chatRef.current.open(open.id);
      else {
        const id = newId();
        storeCheckIn({ id, date: newCheckIn(id).date });
        void sendText(CHECK_IN, { fresh: id });
      }
      showAssistant();
      return;
    }
    go({ view: "today" });
    setCheckIn((open) => {
      if (open && !open.title && storedCheckIn()?.id === open.id) return open;
      const next = newCheckIn(newId());
      storeCheckIn(next);
      return next;
    });
  }, [go, phone, sendText, showAssistant]);
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  /** A talk about a flagged entry (its ⚑ on Today), in the check-in's panel; on a phone, a chat. */
  const discuss = useCallback((opening: Opening, title: string) => {
    if (phone) { openWith(opening); return; }
    const next = newDiscussion(newId(), opening, title);
    storeCheckIn(next);
    setCheckIn(next);
  }, [phone, openWith]);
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
  /** Settings: a window of its own in the desktop app; in a browser it takes the view's place, and goes back to it. */
  const beforeSettings = useRef<Route>({ view: "today" });
  const openSettings = (category?: string) => {
    if (inDesktopApp()) { openSettingsWindow(category); return; }
    if (route.view !== "settings") beforeSettings.current = route;
    go({ view: "settings", category });
  };
  // The desktop app's menu (desktop/src/menus.ts). With no page open yet it opens /?new.
  usePageCommands((c) => {
    if (c === "new-chat") newChat();
    else if (!c.startsWith("settings:")) zoomBy(c === "zoom-in" ? 1 : c === "zoom-out" ? -1 : 0);
  });
  const newFromMenu = useRef(new URLSearchParams(location.search).has("new"));
  useEffect(() => {
    if (!newFromMenu.current || !ctx) return;
    newFromMenu.current = false;
    history.replaceState(history.state, "", location.pathname);
    newChat();
  }, [ctx]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The composer's Enter. While llacer answers, the message waits its turn (a queued bubble). */
  function submit() {
    const { text, photos } = drafts.of(chat.currentId);
    if (photos.some((a) => !a.id && !a.error)) return; // a photo is still uploading
    const ids = photos.flatMap((a) => (a.id ? [a.id] : []));
    if (!text.trim() && !ids.length) return;
    drafts.clear(chat.currentId);
    void sendText(text, { photos: ids });
  }
  /** Written in a phone's ask bar, on Today: sent, and on to the answer. */
  function submitThere() {
    const { text, photos } = drafts.of(chat.currentId);
    if (photos.some((a) => !a.id && !a.error) || (!text.trim() && !photos.some((a) => a.id))) return;
    submit();
    showAssistant();
  }

  // --- Talking: tap the composer's orb to dictate, or hold it for voice mode ------------------
  const listensWith = useListensWith();
  useVoiceSettings(!!ctx && signedIn);
  /** Whether it can listen; if not it says why, or opens Settings → Voice when all it takes is a download. */
  function canListen(): boolean {
    const problem = listenProblem();
    if (problem && needsVoiceSetup()) openSettings("voice");
    else setVoiceError(problem ?? "");
    return !problem;
  }
  /** What's said goes into the composer, to read over and send. */
  function listen() {
    if (!canListen()) return;
    reading.stop();
    setHeard("");
    setListening(true);
    const id = chat.currentId;
    const done = () => { setListening(false); setHeard(""); listener.current.release(); };
    listener.current.start({
      onInterim: setHeard,
      onFinal: (t) => {
        done();
        if (!/[\p{L}\p{N}]/u.test(t)) return;
        drafts.addText(id, t);
        composer.current?.focus();
      },
      onEmpty: done,
      onError: (m) => { done(); setVoiceError(m); },
    }, { endAfterMs: DICTATION_PAUSE_MS });
  }
  /**
   * Voice mode, from the orb's long-press or the header's wave button. A tap's
   * listening is dropped and reading aloud stops. It runs in the chat that's open.
   */
  function openVoice() {
    if (!canListen()) return;
    if (listener.current.active) listener.current.abort();
    setListening(false);
    setHeard("");
    reading.stop();
    followedThisCall.current = false;
    setVoiceFull(false);
    setVoiceOpen(true);
  }
  const voiceLayout: VoiceLayout = phone || voiceFull ? "full" : voiceSlot ? "pane" : "float";
  // Voice mode is drawn into an element of its own, which moves to where it shows: moving it doesn't restart the call.
  const [voiceHost] = useState(() => { const el = document.createElement("div"); el.className = "voice-host"; return el; });
  useLayoutEffect(() => {
    if (voiceOpen) (voiceLayout === "pane" ? voiceSlot : voiceOver)?.append(voiceHost);
    else voiceHost.remove();
  }, [voiceOpen, voiceLayout, voiceSlot, voiceOver, voiceHost]);
  const orbState: OrbState = listening ? "listening" : reading.speaking ? "speaking" : busy ? "thinking" : listensWith || needsVoiceSetup() ? "idle" : "muted";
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
      tellOthers("context");
    } else {
      setUnlockAsk({});
    }
  }
  function unlocked() {
    const then = unlockAsk?.then;
    setUnlockAsk(null);
    void refresh();
    tellOthers("context");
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

  function closeEditing() {
    if (editing) journal.noted({ tool: "edit_entry", change: "updated", ref: { kind: "entry", id: editing.card.id } });
    setEditing(null);
  }
  // A phone's Back closes these before it leaves the view, the last one opened first.
  useBackCloses(phone && voiceOpen, () => setVoiceOpen(false));
  useBackCloses(phone && !!peek, () => setPeek(null));
  useBackCloses(phone && !!search, () => setSearch(null));
  useBackCloses(phone && !!editing, closeEditing);
  useBackCloses(phone && !!unlockAsk, () => setUnlockAsk(null));

  const notifications = usePush(setNotice, !!ctx);
  // A pushed nudge that's over (journaled since) shouldn't stay in the phone's notifications.
  useEffect(() => { if (ctx) void closeStaleNudges(!!ctx.nudges?.some((n) => n.kind === "journal")).catch(() => {}); }, [ctx]);
  // Shared to llacer from another app (Android's share sheet): its text and photos into the
  // composer. Looked for on every start, not only at /?share, in case a sign-in came in between.
  const shareChecked = useRef(false);
  useEffect(() => {
    if (shareChecked.current || !ctx) return;
    shareChecked.current = true;
    if (new URLSearchParams(location.search).has("share")) history.replaceState(history.state, "", location.pathname);
    void takeShared().then((shared) => {
      if (!shared) return;
      const id = chatRef.current.currentId, typed = drafts.of(id).text;
      if (shared.text) drafts.setText(id, typed ? `${typed}\n${shared.text}` : shared.text);
      if (shared.photos.length) drafts.addPhotos(id, shared.photos);
      showAssistant(true);
    }).catch((err) => setNotice((err as Error).message));
  }, [ctx]); // eslint-disable-line react-hooks/exhaustive-deps
  /** What the shortcuts do, as of this render. */
  const keys = useRef({ toggle() {}, newChat() {}, cycle(_dir: 1 | -1) {}, settings() {} });
  keys.current = {
    toggle: () => {
      if (phone) { if (!assistantShown) showAssistant(true); }
      else if (pane.open) setPane({ open: false, maximized: false });
      else showAssistant(true);
    },
    newChat,
    settings: () => openSettings(),
    cycle: (dir) => { setAside(null); chat.cycle(dir); showAssistant(true); },
  };
  if (!signedIn) return <SignIn />;
  const engine = ctx?.engine;
  const isUnlocked = ctx?.private_tier === "unlocked";
  const transcript = listening ? heard || "Listening…" : voiceError;
  const journalNudge = ctx?.nudges?.find((n) => n.kind === "journal");
  const nudgeUi = journalNudge && (
    <button type="button" className="lockchip nudge" onClick={journalToday}
      title={`${journalNudge.message} Start today's check-in.`} aria-label={`${journalNudge.title}: ${journalNudge.message}`}>
      ✎ <span className="wide-only">journal · </span>{journalNudge.since ? ago(journalNudge.since) : "now"}
    </button>
  );
  function newChat() {
    chat.newConversation();
    setAside(null);
    showAssistant(true);
  }
  /** A new journal entry, from Today: it's the chat, ready to type in (about something, when asked from a to-do). */
  function write(about?: string) {
    if (about && !drafts.has(chat.currentId)) drafts.setText(chat.currentId, `About “${about}”: `);
    showAssistant(true);
  }
  /** A new entry about a project, from a phone's Projects: llacer asks, and files the answer under it. */
  function writeAbout(p: { slug: string; title: string }) {
    openWith({
      ask: `What happened on ${p.title}?`,
      context: `The user tapped "Write an entry" on the project ${p.title} (projects topic "${p.slug}"). Journal their answer as a work entry with project "${p.slug}", unless it's plainly about something else.`,
    });
  }
  function openChat(id: string) {
    if (id !== chat.currentId) setAside(null);
    if (checkIn?.id === id) closeCheckIn(); // it carries on here, not in both places
    chat.open(id);
    showAssistant();
  }
  /** Asked outside the Assistant: in the chat that's open there, or (`fresh`) a new one. */
  function askThere(text: string, opts: { fresh?: boolean; photos?: string[] } = {}) {
    void sendText(text, opts);
    showAssistant();
  }
  const convList: ConversationListProps = {
    items: conversations, currentId: chat.currentId, busyIds: chat.busyIds, unseenIds: chat.unseenIds,
    onOpen: openChat,
    onArchive: (id, archived) => {
      if (archived) chat.close(id);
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
  const recordActions: RecordActions = {
    open: (s) => setAside(s),
    pathFrom: (slug) => setSearch({ pathFrom: slug }),
    unlock: () => setUnlockAsk({ reason: "The record leaves private entries out while they're locked." }),
  };
  const reloadKey = ctx ? `${ctx.private_tier}:${ctx.counts.entries}:${ctx.counts.topics}:${ctx.selection?.join(",") ?? ""}` : "";

  const askBox = (
    <AskBox inputRef={askInput} hint={`${MOD} K`} onAsk={(text) => askThere(text)} onJump={jumped} onUnlock={() => setUnlockAsk({})} />
  );
  const banners = (
    <>
      {offline && <div className="banner off" role="alert">⚠ Can't reach llacer. Is the PC on and <code>llacer serve</code> running? Away from home, check the VPN is connected.</div>}
      {notice && <div className="banner err" role="alert">{notice} <button type="button" className="linkbtn" onClick={() => setNotice("")}>Dismiss</button></div>}
    </>
  );
  const chatId = chat.currentId;
  const composing = {
    draft: drafts.of(chatId), onDraft: (text: string) => drafts.setText(chatId, text), inputRef: composer, transcript, listening, onVoice: openVoice, busy,
    onFiles: (files: File[]) => void drafts.addPhotos(chatId, files), onDropPhoto: (key: string) => drafts.dropPhoto(chatId, key),
    orb: { state: orbState, title: orbState === "muted" ? listenProblem() ?? undefined : undefined, onTap: tapOrb },
  };
  const assistant = (
    <Assistant chat={chat} {...composing} history={convList} onRefreshHistory={loadConversations} madePrivate={madePrivate}
      phone={phone} maximized={pane.maximized} onMaximize={(maximized) => setPane({ maximized })} onHide={() => setPane({ open: false, maximized: false })} onNew={newChat}
      onLock={ctx && ctx.private_tier !== "not set up" ? () => void toggleLock() : undefined} voiceSlot={setVoiceSlot} inCall={voiceOpen && voiceLayout === "pane"}
      onSend={submit}
      suggestions={suggestions} onSuggestion={startIdea} unlockedNow={isUnlocked} onUnlock={(reason) => setUnlockAsk({ reason })}
      banner={engine && !engine.ok && !offline && (engine.api
        ? <div className="banner off" role="status">⚠ Claude Code isn't available: {engine.reason} llacer can use API credits instead ({engine.api.model}); it asks first, in each conversation.</div>
        : <div className="banner off" role="status">⚠ Claude isn't available: {engine.reason}</div>
      )}
      aside={sideBySide && (
        <ConversationContext items={items} open={aside} reloadKey={reloadKey} actions={recordActions}
          onBack={() => setAside(null)} onExplore={(t) => explore({ view: "explore", sel: { kind: t.kind, id: t.id } })} />
      )}
      message={{
        onJournal: (text) => void sendText(`Journal this: ${text}`),
        onSave: (_r, message) => void sendText(message ?? "save"),
        onChange: () => { drafts.setPlaceholder(chatId, "What should change?"); composer.current?.focus(); },
        onUnlock: (r) => setUnlockAsk(r.waiting
          ? { reason: "llacer asked to read your private data to answer this." } // the waiting tool carries on by itself
          : { reason: "Private entries weren't included in this answer. Unlocking lets llacer check again.", then: recheck(r) }),
        onRecheck: (r) => recheck(r)(),
        onReadAloud: canSpeak ? (r) => setAloud((a) => ({ key: r.key, n: (a?.n ?? 0) + 1 })) : undefined,
      }} />
  );

  const wideViews = desktop.it;
  const manageVaults = isLocal && (ctx?.vaults?.length ?? 0) > 0 ? () => openSettings("vaults") : undefined;
  const today = route.view === "today" && (
    <Today date={route.date} go={go} reloadKey={ctx ? `${ctx.private_tier}` : ""} onCheckIn={journalToday} onDiscuss={discuss}
      checkIn={checkIn} onCloseCheckIn={closeCheckIn} onTurnDone={() => { void refresh(); loadConversations(); }}
      onAssistant={openChat}
      unlocked={isUnlocked} onSignedOut={() => setSignedIn(false)} onWrite={write}
      onUnlock={() => setUnlockAsk({ reason: "Today leaves private entries out while they're locked." })}
      phone={phone ? { ask: <Composer {...composing} phone onSend={submitThere} ask="Tell me what happened…" />, show: route.show, nudge: nudgeUi } : undefined} />
  );
  const health = route.view === "health" && (
    <Health tab={route.tab} date={route.date} food={route.food} range={route.range} go={go} reloadKey={reloadKey} phone={phone}
      onAsk={(text, photos) => askThere(text, { fresh: true, photos })} />
  );
  /** What a phone shows at the route (phone/). */
  function phoneView() {
    const left = leftOut(route);
    if (left) return <OnDesktop what={left.what} toLabel={left.toLabel} onGo={() => go(left.to, { replace: true })} narrow={isLocal} />;
    if (route.view === "assistant") return assistant;
    if (route.view === "projects") return <PhoneProjects project={route.project} tab={route.tab} go={go} reloadKey={ctx ? `${ctx.private_tier}` : ""} onWrite={writeAbout} />;
    if (route.view === "explore") {
      return <PhonePeople route={route} go={go} reloadKey={reloadKey} onPathFrom={(slug) => setSearch({ pathFrom: slug })} onAsk={(text) => askThere(text)}
        onUnlock={() => setUnlockAsk({ reason: "Private entries are left out while they're locked." })} />;
    }
    if (route.view === "more") {
      return <More ctx={ctx} go={go} onLock={() => void toggleLock()} onSettings={openSettings} onSignOut={ctx?.access.where === "remote" ? () => void signOut() : undefined}
        vaults={(ctx?.vaults?.length ?? 0) > 1 && <VaultPicker ctx={ctx} onChange={vaultsChanged} onManage={manageVaults} />} />;
    }
    return today || health;
  }

  return (
    <VaultsProvider ctx={ctx}>
    <JournalContext.Provider value={journal}>
    <RefsProvider onOpen={openChip}>
      {route.view === "settings" ? (settings.it ? (
        <settings.it.Settings ctx={ctx} category={route.category} onCategory={(category, replace) => go({ view: "settings", category }, { replace })}
          onClose={() => go(beforeSettings.current, { replace: true })} onChanged={vaultsChanged}
          notifications={notifications} paneWidth={pane.width} setPaneWidth={(width) => setPane({ width })} signOut={() => void signOut()} banner={banners} />
      ) : <LoadPart failed={settings.failed} />) : phone ? (
      <PhoneShell route={route} go={go} above={banners}
        marks={{ today: journalNudge && journalNudge.title, assistant: chat.unseenIds.length > 0 ? "New reply" : undefined }}
        bar={{ onSearch: () => setSearch({}), lock: <LockButton ctx={ctx} onToggle={() => void toggleLock()} />, back: (otherwise) => goBack(go, otherwise) }}>
        {phoneView()}
      </PhoneShell>
      ) : (
      <Shell view={route.view}
        top={(
          <TopBar route={route} go={go} covered={covered} onUncover={() => setPane({ maximized: false })} research={canResearch ? ctx.research!.waiting : undefined} ask={askBox}>
            <VaultPicker ctx={ctx} onChange={vaultsChanged} onManage={manageVaults} />
            {nudgeUi}
            <LockButton ctx={ctx} onToggle={() => void toggleLock()} />
            <SettingsMenu update={ctx?.update} ctx={ctx} onLock={() => void toggleLock()} onOpen={openSettings}
              onSignOut={ctx?.access.where === "remote" ? () => void signOut() : undefined} passkey={ctx?.access.where === "remote" ? ctx.access.passkey : undefined} />
            <button type="button" className="bar-btn pane-toggle" onClick={keys.current.toggle} aria-pressed={pane.open} aria-label="Assistant pane"
              title={`${pane.open ? "Hide" : "Show"} the assistant (${MOD} J)`}><PaneIcon /></button>
          </TopBar>
        )}
        above={banners}
        pane={pane.open && assistant} paneWidth={pane.width} maximized={pane.maximized} onPaneWidth={(width) => setPane({ width })}
        strip={<AssistantStrip chats={chat.tabs.length} unseen={chat.unseenIds.length > 0} busy={chat.busyIds.length > 0} onShow={() => showAssistant(true)} />}
        spine={roomForSpine && wideViews && <wideViews.Spine reloadKey={reloadKey} route={route} go={go} />} spineOnHover={stripOnHover}>
      {route.view === "today" && today}
      {(route.view === "projects" || route.view === "research" || route.view === "explore") && !wideViews && <LoadPart failed={desktop.failed} />}
      {route.view === "projects" && wideViews && (
        <wideViews.Work project={route.project} tab={route.tab} week={route.week} go={go} reloadKey={ctx ? `${ctx.private_tier}` : ""} />
      )}
      {route.view === "research" && canResearch && wideViews && (
        <wideViews.Research reloadKey={`${ctx.private_tier}:${editing ? "editing" : ""}`} onChanged={() => void refresh()} onSettings={() => openSettings("research")}
          onEdit={(f) => setEditing({ card: { key: f.id, id: f.id, title: f.title, facts: f.facts, private: f.private }, n: 0 })}
          onUnlock={() => setUnlockAsk({ reason: "Research shows private finds while they're unlocked." })} />
      )}
      {route.view === "health" && health}
      {route.view === "explore" && wideViews && (
        <wideViews.Explore route={route} go={go} reloadKey={reloadKey}
          onPathFrom={(slug) => setSearch({ pathFrom: slug })}
          onInterview={interviewAbout}
          onAsk={(text) => askThere(text)}
          onUnlock={() => setUnlockAsk({ reason: "Explore leaves private entries out while they're locked." })} />
      )}
      </Shell>
      )}
      <div ref={setVoiceOver} />
      {/* One instance, wherever it shows, so a layout change never restarts the call. */}
      {voiceOpen && createPortal(
        <VoiceMode items={items} chatId={chat.currentId} said={() => Object.values(chatRef.current.threads).flatMap((t) => t.items.slice(t.sealed ?? 0))} send={chat.send}
          layout={voiceLayout} onLayout={phone ? undefined : setVoiceFull}
          onClose={() => setVoiceOpen(false)} onOpen={voiceLayout === "full" ? peekChip : openChip}
          onMention={covered || phone ? undefined : followMention} />, voiceHost)}
      {peek && (
        <PeekSheet key={peek.n ?? 0} target={peek.target} label={peek.label} onClose={() => setPeek(null)}
          onUnlock={() => setUnlockAsk({ then: () => setPeek((p) => (p ? { ...p, n: (p.n ?? 0) + 1 } : p)) })}
          openLabel={phone ? "Open the record" : undefined} onExplore={() => explore({ view: "explore", sel: { kind: peek.target.kind, id: peek.target.id } })} />
      )}
      {search && (
        <SearchPalette title={search.pathFrom ? "Path to… (a person, place or other topic)" : "Jump to…"} topicsOnly={!!search.pathFrom}
          onPick={picked} onClose={() => setSearch(null)} onUnlock={() => { setSearch(null); setUnlockAsk({}); }} />
      )}
      {unlockAsk && <UnlockDialog reason={unlockAsk.reason} access={ctx?.access} vaults={ctx?.vaults} onClose={() => setUnlockAsk(null)} onUnlocked={unlocked} onProgress={() => void refresh()} />}
      {editing && !(unlockAsk && editing.n) && (
        <JournalEditor key={editing.n} id={editing.card.id} title={editing.card.title} onClose={closeEditing}
          onUnlock={() => setUnlockAsk({ reason: "This entry is private.", then: () => setEditing((e) => e && { ...e, n: e.n + 1 }) })} />
      )}
    </RefsProvider>
    </JournalContext.Provider>
    </VaultsProvider>
  );
}

/** "5h", "2d": how long since a time, for the journal nudge's indicator. */
function ago(iso: string): string {
  const hours = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 3_600_000));
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
