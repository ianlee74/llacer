// The daily check-in (journal-today) on Today: a conversation with llacer in Today's side panel,
// beside the journal it writes into. The journal nudge, its toast and "Check in with llacer" open
// it. It's an ordinary conversation, so it's in Converse's history too ("Open in Converse"). A
// flagged entry's ⚑ opens a talk about it in the same panel.
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useChat, type Reply } from "../chat.ts";
import { Message } from "../Message.tsx";

/** What starts the check-in. */
export const CHECK_IN = "Journal today";

/** The check-in open on Today, kept across a reload for the rest of the day (`date`: when it started). */
export interface OpenCheckIn {
  id: string; date: string; seed?: string;
  /** A talk about a flagged entry instead of the check-in: the panel's heading. */
  title?: string;
}
const KEY = "llacer.checkin";
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };
export function storedCheckIn(): OpenCheckIn | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? "null") as OpenCheckIn | null;
    return c?.id && c.date === today() ? { id: c.id, date: c.date, title: c.title } : null;
  } catch { return null; }
}
export function storeCheckIn(c: OpenCheckIn | null) {
  try {
    if (c) localStorage.setItem(KEY, JSON.stringify({ id: c.id, date: c.date, title: c.title }));
    else localStorage.removeItem(KEY);
  } catch { /* private window: it lasts until the page reloads */ }
}
/** A new check-in, starting now. */
export const newCheckIn = (id: string): OpenCheckIn => ({ id, date: today(), seed: CHECK_IN });
/** A talk about a flagged entry, in the same panel, starting with `seed`. */
export const newDiscussion = (id: string, seed: string, title: string): OpenCheckIn => ({ id, date: today(), seed, title });

export function CheckIn({ id, seed, title, unlockedNow, onUnlock, onSignedOut, onTurnDone, onConverse, onClose }: {
  /** The check-in's conversation. */
  id: string;
  /** The heading, for a talk about a flagged entry (default: the check-in's). */
  title?: string;
  /** The first message, when the check-in starts now (otherwise it's read back from the server). */
  seed?: string;
  unlockedNow: boolean; onUnlock(): void; onSignedOut(): void;
  /** A reply finished: the journal may have changed. */
  onTurnDone(): void;
  onConverse(): void; onClose(): void;
}) {
  const chat = useChat({ id, remember: false, onSignedOut, onTurnDone });
  const [text, setText] = useState("");
  const [placeholder, setPlaceholder] = useState("Answer llacer…");
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (seed) void chat.send(seed);
    else void chat.reload();
  }, []);

  const { items, busy, current } = chat;
  const lastReply = useMemo(() => items.findLast((i): i is Reply => i.role === "llacer"), [items]);

  // Follow the conversation as it grows.
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, lastReply?.text.length]);

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    setPlaceholder("Answer llacer…");
    void chat.send(t);
  }

  return (
    <div className="checkin-panel">
      <div className="fhead">
        <span className="ttl">{title ?? "Check-in with llacer"}</span>
        <button type="button" className="pill-btn" onClick={onConverse} title="Carry on in Converse">Open in Converse</button>
        <button type="button" className="bicon" aria-label="Close the check-in" title="Close (it stays in Converse's history)" onClick={onClose}>✕</button>
      </div>
      <div className="review">
        <div className="rv-log" ref={log} aria-live="polite">
          {current.state === "loading" && <div className="skel" />}
          {current.state === "locked" && (
            <div className="banner lock">◌ This check-in touched private data, so it's encrypted. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button> to carry on.</div>
          )}
          {current.state === "error" && (
            <div className="banner err" role="alert">
              Couldn't load the check-in: {current.error} <button type="button" className="linkbtn" onClick={() => void chat.reload()}>Try again</button>
            </div>
          )}
          {items.map((m) => (
            <Message key={m.key} item={m} last={m === lastReply} busy={busy} unlockedNow={unlockedNow}
              onSave={(_r, message) => void chat.send(message ?? "save")}
              onChange={() => { setPlaceholder("What should change?"); input.current?.focus(); }}
              onUnlock={onUnlock}
              onRecheck={() => void chat.send("I've unlocked. Please check again.")}
              onApproval={(r, yes) => void chat.answerApproval(r, yes)}
              onUnqueue={chat.unqueue} />
          ))}
        </div>
        <form className="rv-ask" onSubmit={submit}>
          <textarea ref={input} rows={2} value={text} placeholder={placeholder} aria-label="Reply to llacer"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e); }} />
          <button type="submit" className="btn-primary" disabled={!text.trim()}>{busy ? "Add" : "Send"}</button>
        </form>
      </div>
    </div>
  );
}
