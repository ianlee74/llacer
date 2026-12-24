// The Assistant: the chats with llacer, in a pane beside every view (Shell.tsx), or a view of its
// own on a phone. Each open conversation is a tab; the clock in the header lists all of them, the
// archived ones too. A conversation is for everything: ask, tell llacer what happened or what's on
// your mind (it goes in the journal at once, and shows as a card), or tell it what to fix. Replies stream in as Markdown with citation chips, tool
// activity shows as it happens, and days are set apart as in a messaging app (days.ts).
//
// It only shows things: the chats are useChat's (chat.ts), and App.tsx has what's typed, the voice
// and the dialogs, so hiding the pane, or going from a phone's width to a wide one, loses nothing.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { ConversationInfo, Suggestion } from "./api.ts";
import { untouched, type Item, type Reply, type Thread, type useChat } from "./chat.ts";
import { ConversationList, type ConversationListProps } from "./Conversations.tsx";
import { useBackCloses } from "./phone/back.ts";
import { byDay, clock, dayLabel } from "./days.ts";
import type { Draft } from "./drafts.ts";
import { cardsOf, madeIn, useJournal } from "./journal.ts";
import { Message } from "./Message.tsx";
import { Orb, type OrbState } from "./Orb.tsx";
import { imageFiles, MAX_PHOTOS } from "./photos.ts";

const icon = { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const HistoryIcon = () => <svg {...icon}><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></svg>;
const VoiceIcon = () => <svg {...icon}><path d="M3 6.5v3M5.5 4.5v7M8 2.5v11M10.5 4.5v7M13 6.5v3" /></svg>;
const PlusIcon = () => <svg {...icon}><path d="M8 3v10M3 8h10" /></svg>;
const LockIcon = () => <svg {...icon}><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>;
const ArchiveIcon = () => <svg {...icon}><rect x="2.5" y="3" width="11" height="3" rx="1" /><path d="M3.5 6v7h9V6M6.5 9h3" /></svg>;
const DeleteIcon = () => <svg {...icon}><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></svg>;
export const PaneIcon = () => <svg {...icon}><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="M10 3v10" /></svg>;

/** A conversation's name on its tab: its title, or what was said first until the history has it. */
export function chatTitle(info: ConversationInfo | undefined, thread: Thread | undefined, isPrivate = !!info?.private): string {
  if (info?.title) return info.title;
  if (isPrivate) return "Private conversation";
  const first = thread?.items[0];
  if (!first) return info ? "Conversation" : "New chat";
  return first.text.trim() || "Photo";
}

function Dot({ busy, unseen }: { busy: boolean; unseen: boolean }) {
  if (unseen) return <span className="conv-dot" role="img" aria-label="New reply" title="A reply you haven't seen" />;
  return busy ? <span className="conv-dot live" role="img" aria-label="Answering" title="llacer is answering" /> : null;
}

/** The pane hidden: a slim strip in its place, with a dot when an answer waits there. */
export function AssistantStrip({ chats, unseen, busy, onShow }: { chats: number; unseen: boolean; busy: boolean; onShow(): void }) {
  return (
    <button type="button" className="as-strip" onClick={onShow} title="Show the assistant (Ctrl J)"
      aria-label={`Show assistant${unseen ? ", new reply" : ""}`}>
      <svg {...icon} width={18} height={18}><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /></svg>
      <Dot busy={busy} unseen={unseen} />
      <span className="as-strip-name">Assistant · {chats} {chats === 1 ? "chat" : "chats"}</span>
    </button>
  );
}

export interface AssistantProps {
  chat: ReturnType<typeof useChat>;
  /** The history: its list, and archiving, deleting and opening from it. */
  history: ConversationListProps;
  onRefreshHistory(): void;
  /** Made private here, before the history says so. */
  madePrivate: ReadonlySet<string>;
  /** On a phone it's a view of its own: a switcher instead of tabs, and nothing to resize or hide. */
  phone: boolean;
  /** On a phone, whose header has no lock: locks private data, or asks to unlock it (its ⋯ menu). */
  onLock?(): void;
  maximized: boolean;
  onMaximize(on: boolean): void;
  onHide(): void;
  onNew(): void;
  /** Voice mode, and the composer's orb. */
  onVoice(): void;
  orb: { state: OrbState; title?: string; onTap(): void };
  /** What's being heard, or why it can't listen. */
  transcript: string;
  listening: boolean;
  /** Voice mode's place in here, and whether it's in it now (it takes the composer's). */
  voiceSlot(el: HTMLElement | null): void;
  inCall: boolean;
  draft: Draft;
  onDraft(text: string): void;
  onSend(): void;
  onFiles(files: File[]): void;
  onDropPhoto(key: string): void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  suggestions: Suggestion[];
  onSuggestion(s: Suggestion): void;
  /** Over the conversation: Claude isn't available, say. */
  banner?: ReactNode;
  /** Beside the conversation, when it's maximized with the room for it. */
  aside?: ReactNode;
  onUnlock(reason: string): void;
  unlockedNow: boolean;
  message: Pick<Parameters<typeof Message>[0], "onJournal" | "onSave" | "onChange" | "onUnlock" | "onRecheck" | "onReadAloud">;
}

export function Assistant(p: AssistantProps) {
  const { chat, history, phone } = p;
  const { current, currentId, items, busy, tabs, threads } = chat;
  const [listing, setListing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** A phone's menus: the chats to switch between, and what can be done with this one. */
  const [menu, setMenu] = useState<"chats" | "more" | null>(null);
  useEffect(() => { setConfirming(false); setMenu(null); setListing(false); }, [currentId]);
  useBackCloses(phone && (listing || !!menu), () => { setMenu(null); setListing(false); });

  const infos = useMemo(() => new Map(history.items?.map((c) => [c.id, c])), [history.items]);
  const info = infos.get(currentId);
  const isPrivate = (id: string) => !!infos.get(id)?.private || p.madePrivate.has(id);
  const title = (id: string) => chatTitle(infos.get(id), threads[id], isPrivate(id));
  const unseen = (id: string) => chat.unseenIds.includes(id);
  const answering = (id: string) => chat.busyIds.includes(id) || !!infos.get(id)?.running;
  const elsewhere = chat.unseenIds.some((id) => !tabs.includes(id));
  const unsent = !!threads[currentId] && untouched(threads[currentId]);

  function toggleHistory() {
    if (!listing) p.onRefreshHistory();
    setMenu(null);
    setListing(!listing);
  }

  const canPrivate = !!history.onMakePrivate && !isPrivate(currentId);
  const archive = () => (info?.archived || unsent ? chat.close(currentId) : history.onArchive(currentId, true));
  const archiveLabel = unsent ? "Close this chat" : info?.archived ? "Close this chat (it stays archived)" : "Archive this chat";
  const archiveOff = unsent && tabs.length === 1;
  const deleteOff = unsent || answering(currentId);
  const deleteLabel = unsent ? "Nothing to delete yet" : deleteOff ? "Wait for the reply to finish, then delete" : "Delete this chat";
  const confirm = confirming && (
    <div className="as-confirm" role="alertdialog" aria-label="Delete this chat?">
      <span>Delete this chat for good?</span>
      <button type="button" className="linkbtn danger" onClick={() => { setConfirming(false); history.onDelete(currentId); }}>Delete</button>
      <button type="button" className="linkbtn" autoFocus onClick={() => setConfirming(false)}>Keep</button>
    </div>
  );

  return (
    <section className={`assistant${p.maximized && !phone ? " max" : ""}`} aria-label="Assistant">
      <div className="as-frame">
        {phone ? (
          <>
            <header className="as-head">
              <button type="button" className="as-switch" onClick={() => setMenu(menu === "chats" ? null : "chats")} aria-expanded={menu === "chats"} aria-label={`${title(currentId)}. Switch chats`}>
                <span className="as-title">{title(currentId)}</span>
                <svg {...icon}><path d="M4 6l4 4 4-4" /></svg>
                {tabs.length > 1 && <span className="as-count">{tabs.indexOf(currentId) + 1} of {tabs.length} chats</span>}
                <Dot busy={false} unseen={chat.unseenIds.some((id) => id !== currentId)} />
              </button>
              <button type="button" className="bar-btn" onClick={p.onNew} aria-label="New chat"><PlusIcon /></button>
              <button type="button" className="bar-btn" onClick={() => setMenu(menu === "more" ? null : "more")} aria-expanded={menu === "more"} aria-label="More for this chat">
                <svg {...icon}><circle cx="3.5" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="12.5" cy="8" r="1" /></svg>
              </button>
            </header>
            {menu === "chats" && (
              <div className="as-menu">
                {tabs.map((id) => (
                  <button key={id} type="button" aria-current={id === currentId || undefined} onClick={() => { setMenu(null); setListing(false); chat.open(id); }}>
                    <span className="as-title">{isPrivate(id) && <span className="conv-lock">◌ </span>}{title(id)}</span><Dot busy={answering(id)} unseen={unseen(id)} />
                  </button>
                ))}
                <button type="button" className="as-all" onClick={toggleHistory}><HistoryIcon /> All conversations{elsewhere && <Dot busy={false} unseen />}</button>
              </div>
            )}
            {menu === "more" && (
              <div className="as-menu">
                <button type="button" onClick={() => { setMenu(null); p.onVoice(); }}><VoiceIcon /> Voice mode</button>
                <button type="button" onClick={toggleHistory}><HistoryIcon /> All conversations</button>
                {canPrivate && <button type="button" onClick={() => { setMenu(null); history.onMakePrivate!(currentId); }}><LockIcon /> Make this chat private</button>}
                <button type="button" disabled={archiveOff} onClick={() => { setMenu(null); archive(); }}><ArchiveIcon /> {archiveLabel}</button>
                <button type="button" disabled={deleteOff} onClick={() => { setMenu(null); setConfirming(true); }}><DeleteIcon /> {deleteLabel}</button>
                {p.onLock && <button type="button" className="as-apart" onClick={() => { setMenu(null); p.onLock!(); }}><LockIcon /> {p.unlockedNow ? "Lock private data" : "Unlock private data…"}</button>}
              </div>
            )}
            {confirm}
          </>
        ) : (
          <>
            <header className="as-head">
              <h2>Assistant</h2>
              <button type="button" className="bar-btn" onClick={toggleHistory} aria-pressed={listing} aria-label="All conversations, archived too" title="All conversations, archived too">
                <HistoryIcon />{elsewhere && <span className="as-badge"><Dot busy={false} unseen /></span>}
              </button>
              <button type="button" className="bar-btn as-live" onClick={p.onVoice} aria-label="Start voice mode in this chat" title="Talk hands-free in this chat"><VoiceIcon /></button>
              <button type="button" className="bar-btn" onClick={() => p.onMaximize(!p.maximized)} aria-pressed={p.maximized}
                aria-label={p.maximized ? "Restore assistant" : "Maximize assistant"} title={p.maximized ? "Back beside the view" : "Fill the window"}>
                <svg {...icon}>{p.maximized ? <path d="M13 6.5H9.500V3M9.500 6.500 13 3M3 9.500h3.500V13M6.500 9.500 3 13" /> : <path d="M9.5 3H13v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" />}</svg>
              </button>
              <button type="button" className="bar-btn" onClick={p.onHide} aria-label="Hide assistant" title="Hide the assistant (Ctrl J)"><PaneIcon /></button>
            </header>
            <div className="as-tabs">
              {confirm || (
                <>
                  <Tabs ids={tabs} currentId={currentId} onOpen={(id) => { setListing(false); chat.open(id); }}
                    render={(id) => <>{isPrivate(id) && <span className="conv-lock" aria-label="private">◌ </span>}<span className="as-tab-name">{title(id)}</span><Dot busy={answering(id)} unseen={unseen(id)} /></>} name={title} />
                  <button type="button" className="bar-btn" onClick={p.onNew} aria-label="New chat" title="New chat (Ctrl T)"><PlusIcon /></button>
                  <span className="as-gap" />
                  {canPrivate && (
                    <button type="button" className="bar-btn" onClick={() => history.onMakePrivate!(currentId)} aria-label="Make this chat private"
                      title="Keep this chat encrypted: what's been said and everything after. Reading it later needs an unlock. It can't be made public again."><LockIcon /></button>
                  )}
                  <button type="button" className="bar-btn" onClick={archive} disabled={archiveOff} aria-label={archiveLabel} title={archiveLabel}><ArchiveIcon /></button>
                  <button type="button" className="bar-btn" onClick={() => setConfirming(true)} disabled={deleteOff} aria-label="Delete this chat" title={deleteLabel}><DeleteIcon /></button>
                </>
              )}
            </div>
          </>
        )}

        {listing ? (
          <div className="as-body as-history" onKeyDown={(e) => { if (e.key === "Escape") setListing(false); }}>
            <div className="as-history-h">
              <h3>All conversations</h3>
              <button type="button" className="linkbtn" onClick={() => setListing(false)}>Back to the chat</button>
            </div>
            <ConversationList {...history} onOpen={(id) => { setListing(false); history.onOpen(id); }} />
          </div>
        ) : (
          <div className="as-body">
            <Conversation {...p} />
          </div>
        )}
        <div className="voice-slot" ref={p.voiceSlot} />
      </div>
      {p.aside}
    </section>
  );
}

/** The open chats. They share the row's width, and scroll once there are too many. */
function Tabs({ ids, currentId, onOpen, render, name }: { ids: string[]; currentId: string; onOpen(id: string): void; render(id: string): ReactNode; name(id: string): string }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { row.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [currentId, ids.length]);
  function key(e: KeyboardEvent) {
    const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const at = (ids.indexOf(currentId) + dir + ids.length) % ids.length;
    onOpen(ids[at]);
    row.current?.querySelectorAll<HTMLElement>('[role="tab"]')[at]?.focus();
  }
  return (
    <div className="as-tablist" role="tablist" aria-label="Chats" ref={row} onKeyDown={key}>
      {ids.map((id) => (
        <button key={id} type="button" role="tab" aria-selected={id === currentId} tabIndex={id === currentId ? 0 : -1} title={name(id)} onClick={() => onOpen(id)}>{render(id)}</button>
      ))}
    </div>
  );
}

/** The divider where the day changes. */
function DayBreak({ date, children }: { date: string; children?: ReactNode }) {
  return <div className="daybreak" role="separator"><span><b>{dayLabel(date)}</b>{children && <> · {children}</>}</span></div>;
}

function Conversation(p: AssistantProps) {
  const { chat } = p;
  const { current, items, busy } = chat;
  const thread = useRef<HTMLDivElement>(null);
  // Keep the newest message in view.
  useLayoutEffect(() => { if (thread.current) thread.current.scrollTop = thread.current.scrollHeight; }, [items]);
  const journal = useJournal();
  const days = useMemo(() => byDay(items), [items]);
  /** After a day's name: how many journal entries were made in this chat that day (and are still there). */
  const made = (list: Item[]) => {
    const n = madeIn(list).filter((id) => journal.status({ key: id, id }) !== "gone").length;
    return n ? `${n} journal entr${n === 1 ? "y" : "ies"}` : undefined;
  };
  /** Messages whose answer put nothing in the journal: "Journal this" is for those llacer let pass. */
  const unsaved = useMemo(() => new Set(items.flatMap((m, i) => {
    const next = items[i + 1];
    return m.role === "me" && next?.role === "llacer" && next.done && !next.error && !next.approval && !/^(journal|save\b)/i.test(m.text.trim()) && !cardsOf(next).cards.length ? [m.key] : [];
  })), [items]);
  const last = items.findLast((i): i is Reply => i.role === "llacer");
  const empty = items.length === 0 && current.state === "new";
  const unlock = (reason: string, words = "Unlock") => <button type="button" className="linkbtn" onClick={() => p.onUnlock(reason)}>{words}</button>;
  return (
    <>
      {p.banner}
      <div className="thread" ref={thread}>
        {current.state === "loading" && items.length === 0 && <div className="empty"><p className="fine">Opening the conversation…</p></div>}
        {current.sealed !== undefined && current.state !== "locked" && (
          <div className="banner lock">◌ The vault locked, so this private conversation is hidden. {unlock("This conversation is private; unlocking shows it again.")} to see it.{items.length > 0 && " What's said meanwhile shows below."}</div>
        )}
        {current.state === "locked" && (
          <div className="banner lock">◌ This conversation is private. {unlock("This conversation touched private data, so it's kept encrypted.")} to read it.</div>
        )}
        {current.state === "error" && (
          <div className="banner err" role="alert">{current.error} <button type="button" className="linkbtn" onClick={() => chat.open(chat.currentId)}>Try again</button></div>
        )}
        {empty && (
          <div className="empty">
            <h3>What's on your mind?</h3>
            <p>Ask a question, tell me what happened, or tell me what to fix.</p>
          </div>
        )}
        {days.map((d) => (
          <div key={d.key} className="day-group">
            {d.date && <DayBreak date={d.date}>{made(d.items)}</DayBreak>}
            {d.items.map((m) => (
              <Message key={m.key} item={m} last={m === last} busy={busy} unlockedNow={p.unlockedNow} stamp={clock}
                onCardChanges={chat.noteCard} wasPublic={chat.cardPublic} onUnqueue={chat.unqueue}
                onApproval={(r, yes) => void chat.answerApproval(r, yes)} {...p.message}
                onJournal={unsaved.has(m.key) ? p.message.onJournal : undefined} />
            ))}
          </div>
        ))}
      </div>
      {empty && p.suggestions.length > 0 && (
        <div className="suggest big" aria-label="Suggestions">
          {p.suggestions.map((s, i) => (
            <button key={i} type="button" onClick={() => p.onSuggestion(s)}><small>{s.label}</small>{s.title}</button>
          ))}
        </div>
      )}
      {!p.inCall && <Composer {...p} busy={busy} />}
    </>
  );
}

const PLACEHOLDER = "Ask, or tell me what happened…", SHORT = "Ask or tell me…";

/**
 * The box a message is written in: Enter sends, Shift Enter starts a line. With nothing to send, its button
 * is the voice orb. A phone's Today has it too, as its ask bar (`ask`): just the words and the voice.
 */
export function Composer({ draft, onDraft, onSend, onFiles, onDropPhoto, inputRef, transcript, listening, orb, onVoice, busy, phone, ask }: Pick<AssistantProps,
  "draft" | "onDraft" | "onSend" | "onFiles" | "onDropPhoto" | "inputRef" | "transcript" | "listening" | "orb" | "onVoice" | "phone"> & {
  /** llacer is answering in this chat: what's sent waits its turn. */
  busy: boolean;
  ask?: string;
}) {
  const pick = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const { photos } = draft;
  const uploading = photos.some((a) => !a.id && !a.error);
  const canSend = !!draft.text.trim() || photos.some((a) => a.id);
  const failed = photos.find((a) => a.error);
  // Grow with what's typed, and fit again when its width changes: what took two lines at 150% zoom, or in a
  // narrower pane, may take one now.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
    };
    fit();
    if (typeof ResizeObserver === "undefined") return; // jsdom
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; fit(); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [draft.text, inputRef]);
  const take = (files: File[]) => { onFiles(files); inputRef.current?.focus(); };
  const attach = (input: RefObject<HTMLInputElement | null>, label: string, title: string, children: ReactNode) => (
    <button type="button" className="attach" aria-label={label} title={title} disabled={photos.length >= MAX_PHOTOS} onClick={() => input.current?.click()}>
      <svg viewBox="0 0 24 24" aria-hidden="true">{children}</svg>
    </button>
  );
  const cameraShape = <><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></>;
  const pictureShape = <><rect x="4" y="5" width="16" height="14" rx="1.5" /><circle cx="9" cy="10" r="1.6" /><path d="M5 17l5-4.5 3.5 3 2.5-2 3 3.5" /></>;
  return (
    <div className="as-foot">
      <div className={`transcript${listening ? " live" : ""}`} aria-live="polite">{transcript}</div>
      {photos.length > 0 && (
        <ul className="attached" aria-label="Photos to send">
          {photos.map((a) => (
            <li key={a.key} className={a.error ? "failed" : a.id ? "" : "uploading"} title={a.error}>
              <img src={a.preview} alt="" />
              {a.error && <span className="why">✗</span>}
              <button type="button" aria-label="Remove photo" onClick={() => onDropPhoto(a.key)}>×</button>
            </li>
          ))}
          {failed && <li className="fine">{failed.error}</li>}
        </ul>
      )}
      <form className="as-compose" onSubmit={(e) => { e.preventDefault(); onSend(); }}
        onDragOver={(e) => { if ([...e.dataTransfer.items].some((i) => i.kind === "file")) e.preventDefault(); }}
        onDrop={(e) => { const f = imageFiles(e.dataTransfer.files); if (f.length) { e.preventDefault(); take(f); } }}>
        <textarea ref={inputRef} rows={1} value={draft.text} onChange={(e) => onDraft(e.target.value)} aria-label="Message the assistant" placeholder={draft.placeholder ?? ask ?? (phone ? SHORT : PLACEHOLDER)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onSend(); } }}
          onPaste={(e) => { const f = imageFiles(e.clipboardData.files); if (f.length) { e.preventDefault(); take(f); } }} />
        <input ref={pick} type="file" accept="image/*" multiple hidden onChange={(e) => { take(imageFiles(e.target.files)); e.target.value = ""; }} />
        {/* On a phone: straight to the camera, for a plate or a label, besides picking from the gallery. */}
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { take(imageFiles(e.target.files)); e.target.value = ""; }} />
        {phone && !ask && attach(camera, "Take a photo (a label or a plate)", "Take a photo: a nutrition label or a plate of food", cameraShape)}
        {!ask && attach(pick, "Add a photo (a label or a plate)", "Add a photo: a nutrition label or a plate of food", phone ? pictureShape : cameraShape)}
        {(canSend || uploading) && !listening
          ? <button className="send" disabled={uploading} aria-label={uploading ? "Uploading the photo" : busy ? "Send when llacer is done" : "Send"}
              title={uploading ? "Uploading the photo…" : busy ? "Goes as soon as llacer finishes this answer" : undefined}>Send</button>
          : <Orb plain={phone} state={orb.state} title={orb.title} onTap={orb.onTap} onLongPress={onVoice} />}
      </form>
    </div>
  );
}
