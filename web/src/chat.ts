// The Converse threads: what was said, what Claude answered, and what its tools did. Several
// conversations can be open at once, each with its own turn in flight (the worker runs one turn
// at a time, so another conversation's turn waits in the queue). The server keeps every turn
// (src/server/conversations.ts), so an earlier conversation can be reopened from the history and
// carried on. One conversation is for asking, journaling and fixing things alike: Claude works
// out which each message is. An idea from the rail opens a conversation the other way round:
// llacer's question shows first, and nothing is sent until the user answers it.
// The user can talk while llacer is still answering: what they add waits (as a queued bubble)
// and goes as the next turn once the answer is done, several additions together as one.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withCardChanges } from "../../src/shared/card-changes.ts";
import { expandReplies } from "../../src/shared/draft-edit.ts";
import { api, follow, Locked, NotFound, NotSignedIn, Unreachable, type ConversationTurn, type JobEvent, type Opening, type TurnUsage, type VaultRef } from "./api.ts";

export interface ToolLine {
  name: string;
  summary?: string;
  /** Set once the server reports the tool's result. */
  ok?: boolean;
}

export interface Change {
  tool: string;
  change: "created" | "updated" | "resolved";
  ref: VaultRef;
}

export interface Mine {
  role: "me";
  key: string;
  text: string;
  voice?: boolean;
  /** Photos sent with it (upload ids). */
  photos?: string[];
  /** Said while llacer was still answering: sent once that answer is done. */
  queued?: boolean;
}

export interface Reply {
  role: "llacer";
  key: string;
  /** The message this answers (sent again once API credits are approved). Empty for an opening. */
  ask: string;
  /** The photos that came with it. */
  askPhotos?: string[];
  /** llacer's own question that opened the conversation (nothing ran; the user answers it). */
  opening?: boolean;
  /** The message this answers was spoken (its reply is read aloud). */
  voice?: boolean;
  text: string;
  tools: ToolLine[];
  changes: Change[];
  status?: string;
  error?: string;
  done: boolean;
  /** A tool result left private data out (the private tier was locked). */
  hidden?: boolean;
  /** A tool is waiting for an unlock right now (request_unlock). */
  waiting?: boolean;
  /**
   * Where in `text` private vault data came in (`private_read`): nothing from here on is read
   * aloud unless the user allowed it. Often 0 (read before any text), so test `!== undefined`.
   */
  privateAt?: number;
  /** Tool results that arrived before their tool line. */
  early?: Extract<JobEvent, { t: "tool_result" }>[];
  /** Claude Code isn't available: may this conversation use API credits? (The turn didn't run.) */
  approval?: { reason: string; model: string };
  /** The user said no to API credits. */
  declined?: boolean;
  /** Answered through the API key: tokens and estimated cost. */
  usage?: TurnUsage;
  /** When the reply finished (ISO). */
  sent?: string;
}

export type Item = Mine | Reply;

export interface Thread {
  id: string;
  items: Item[];
  busy: boolean;
  /** "new": nothing sent yet. "locked": private, and the vault is locked. */
  state: "new" | "loading" | "ready" | "locked" | "error";
  error?: string;
  /** A reply finished while another conversation was showing. */
  unseen?: boolean;
  /** llacer asked first and the answer hasn't been sent yet: it goes with the first message. */
  opening?: Opening;
  /**
   * A private conversation and the vault locked: its first `sealed` items are hidden (a turn in
   * flight is kept for its stream; the rest are dropped). What's said while locked still shows.
   * It's read back from the server once unlocked.
   */
  sealed?: number;
}

let seq = 0;
const nextKey = () => `k${++seq}`;
export const newId = () => globalThis.crypto?.randomUUID?.() ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const blank = (id: string): Thread => ({ id, items: [], busy: false, state: "new" });
/** Without the new conversations nothing was sent in (an unanswered opening too): there's nothing to go back to. */
const untouched = (all: Record<string, Thread>): Record<string, Thread> =>
  Object.fromEntries(Object.entries(all).filter(([, t]) => t.state !== "new" || t.items.some((i) => i.role === "me")));
const ID = /^[\w-]{1,100}$/;

/** The conversation this tab shows, kept across a reload. */
const CURRENT = "llacer.conversation";
function storedCurrent(): string | null {
  try { return sessionStorage.getItem(CURRENT); } catch { return null; }
}
function storeCurrent(id: string): void {
  try { sessionStorage.setItem(CURRENT, id); } catch { /* blocked storage: not kept */ }
}

/** What a turn sent: sent again if the server loses it (a restart mid-answer). */
interface Turn { text: string; voice?: boolean; opening?: Opening; approveApi?: boolean; photos?: string[] }
/** The turn a reply follows: which job, when it was queued, and which attempt at it is streaming. */
interface Followed { id: string; created: number; attempt: number }

const RECONNECTING = "Lost the connection to llacer. Reconnecting…";
/** Waits before trying the server again: a second at first, then longer, up to half a minute. */
const pause = (tries: number) => new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** Math.min(tries, 5))));
/** The reply before any of its turn's events: a new attempt at the turn streams from the start. */
const restart = (r: Reply): Reply => ({
  ...r, text: "", tools: [], changes: [], error: undefined, hidden: undefined, waiting: undefined, privateAt: undefined, early: undefined, approval: undefined, usage: undefined, sent: undefined, done: false,
});

/** llacer's opening question as a chat item: a finished reply that answers nothing. */
const openingItem = (o: Opening): Reply => ({ role: "llacer", key: nextKey(), ask: "", opening: true, text: o.ask, tools: [], changes: [], done: true });

/** A stored conversation's turns as chat items. */
export function itemsFromTurns(turns: ConversationTurn[]): Item[] {
  const out: Item[] = [];
  for (const t of turns) {
    if (t.opening) out.push(openingItem(t.opening));
    out.push({ role: "me", key: nextKey(), text: t.text, voice: t.voice, photos: t.photos });
    const start: Reply = { role: "llacer", key: nextKey(), ask: t.text, askPhotos: t.photos, voice: t.voice, text: "", tools: [], changes: [], done: false };
    out.push({ ...t.events.reduce(apply, start), done: true, status: undefined, waiting: false, early: undefined, sent: t.answered });
  }
  return out;
}

/**
 * `id`: the conversation to start with (a draft reviewed on Today has its own). `remember`: keep
 * the conversation showing across a reload (Converse does; a review is found from its draft).
 * `opening`: llacer asks first in it (a ⚑ talk's questions); shown until the server has the
 * conversation, so nothing is asked of Claude until the user answers.
 */
export function useChat(opts: { onSignedOut: () => void; onTurnDone?: (conversation: string) => void; id?: string; remember?: boolean; opening?: Opening }) {
  const [threads, setThreads] = useState<Record<string, Thread>>(() => {
    const id = opts.id ?? newId();
    return { [id]: opts.opening ? { ...blank(id), items: [openingItem(opts.opening)], opening: opts.opening } : blank(id) };
  });
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const [currentId, setCurrentId] = useState(() => Object.keys(threads)[0]);
  const currentRef = useRef(currentId);
  /** Conversations with a turn in flight (state updates lag; this doesn't). */
  const busyRef = useRef(new Set<string>());
  /** What the user added while a turn was in flight, per conversation, and who's waiting for it to go. */
  const queuedRef = useRef(new Map<string, { key: string; text: string; voice?: boolean; photos?: string[]; sent(reply: string | null): void }[]>());
  const callbacks = useRef(opts);
  callbacks.current = opts;
  /**
   * The showing draft card's unsaved changes (toggled parts, marks, Logged edits). The next
   * message typed carries them, so llacer's next draft keeps them instead of starting over.
   */
  const cardRef = useRef("");
  /** Parts (their text) the user made public on a card in this conversation, kept public on later cards. */
  const publicRef = useRef<string[]>([]);
  const noteCard = useCallback((changes: string, parts: { text: string; isPrivate: boolean }[]) => {
    cardRef.current = changes;
    const now = new Set(publicRef.current);
    for (const p of parts) {
      if (p.isPrivate) now.delete(p.text);
      else now.add(p.text);
    }
    publicRef.current = [...now];
  }, []);

  const patch = (id: string, fn: (t: Thread) => Thread) =>
    setThreads((all) => ({ ...all, [id]: fn(all[id] ?? blank(id)) }));
  const updateReply = (id: string, key: string, fn: (r: Reply) => Reply) =>
    patch(id, (t) => ({ ...t, items: t.items.map((m) => (m.key === key && m.role === "llacer" ? fn(m) : m)) }));
  const setBusy = (id: string, busy: boolean) => {
    if (busy) busyRef.current.add(id);
    else busyRef.current.delete(id);
    patch(id, (t) => ({ ...t, busy }));
  };
  const remember = opts.remember ?? true;
  const show = (id: string) => {
    if (id !== currentRef.current) { cardRef.current = ""; publicRef.current = []; } // that card is gone
    currentRef.current = id;
    setCurrentId(id);
    if (remember) storeCurrent(id);
  };

  /** The turn is over: what the user added meanwhile goes next, as one message. */
  const idle = (id: string) => {
    setBusy(id, false);
    const waiting = queuedRef.current.get(id);
    if (!waiting?.length) return;
    queuedRef.current.delete(id);
    const text = waiting.map((q) => q.text).filter(Boolean).join("\n\n");
    const voice = waiting.some((q) => q.voice) || undefined;
    const photos = waiting.flatMap((q) => q.photos ?? []);
    const keys = new Set(waiting.map((q) => q.key));
    const key = nextKey();
    setBusy(id, true);
    patch(id, (t) => ({
      ...t,
      items: [
        ...t.items.map((m) => (m.role === "me" && keys.has(m.key) ? { ...m, queued: undefined } : m)),
        { role: "llacer", key, ask: text, askPhotos: photos.length ? photos : undefined, voice, text: "", tools: [], changes: [], done: false, status: "Queued…" },
      ],
    }));
    for (const q of waiting) q.sent(key);
    void runRef.current(id, key, text, { voice, photos: photos.length ? photos : undefined });
  };

  /**
   * Streams a turn's events into the reply `key` of conversation `id`. When the connection to the
   * server breaks, it keeps trying until the server is back, then carries on: the same stream if
   * the server still has the turn, the stored reply if it finished meanwhile, or (the server
   * restarted and lost it) the message sent again.
   */
  const followTurn = useCallback((id: string, key: string, first: Followed, turn: Turn) => {
    let job = first;
    /** Events shown from the attempt streaming; a stream picked up again skips them. */
    let seen = 0;
    /** Something of the turn ran: if it's sent again, Claude checks what's already done. */
    let ran = false;
    const end = () => {
      updateReply(id, key, (r) => ({ ...r, done: true, status: undefined, waiting: false, sent: r.sent ?? new Date().toISOString() }));
      if (currentRef.current !== id) patch(id, (t) => ({ ...t, unseen: true }));
      callbacks.current.onTurnDone?.(id);
      idle(id);
    };
    const status = (text: string | undefined) => updateReply(id, key, (r) => ({ ...r, status: text }));
    const watch = (next: Followed) => {
      if (next.id !== job.id || next.attempt !== job.attempt) {
        seen = 0;
        updateReply(id, key, restart);
      }
      job = next;
      follow(job.id, {
        event: (e) => {
          seen++;
          ran = true;
          updateReply(id, key, (r) => apply(r, e));
        },
        end,
        lost: () => void reconnect(),
      }, seen);
    };
    const reconnect = async () => {
      status(RECONNECTING);
      for (let tries = 0; ; tries++) {
        await pause(tries);
        if (!threadsRef.current[id]) { busyRef.current.delete(id); return; } // the conversation was deleted
        try {
          const state = await api.job(job.id);
          if (state) {
            status(state.status === "queued" ? "Queued…" : undefined);
            return watch(state);
          }
          // The server doesn't have the turn: it restarted, or the turn ended over an hour ago.
          const doc = await api.conversation(id).catch((err) => (err instanceof Locked || err instanceof NotFound ? null : Promise.reject(err)));
          if (doc?.pending) {
            status("Queued…");
            return watch({ id: doc.pending.job, created: doc.pending.created, attempt: doc.pending.attempt });
          }
          const stored = doc?.turns.find((t) => t.at === new Date(job.created).toISOString());
          if (stored) {
            updateReply(id, key, (r) => ({ ...stored.events.reduce(apply, restart(r)), sent: stored.answered }));
            return end();
          }
          const again = await api.send({
            text: turn.text, conversation: id, voice: turn.voice, opening: turn.opening, approve_api: turn.approveApi || undefined, photos: turn.photos,
            interrupted: ran || undefined, resend: true,
          });
          status("Queued…");
          return watch(again);
        } catch (err) {
          if (err instanceof NotSignedIn) {
            callbacks.current.onSignedOut();
            updateReply(id, key, (r) => ({ ...r, done: true, status: undefined, error: "Signed out before the reply came in. Sign in and send it again." }));
            return idle(id);
          }
          // Still out of reach, or the server isn't quite ready: keep trying.
          status(err instanceof Unreachable ? RECONNECTING : `${RECONNECTING} (${(err as Error).message})`);
        }
      }
    };
    watch(first);
  }, []);

  /** Queues the turn and streams its events into the reply `key`. Keeps trying while the server can't be reached. */
  const run = useCallback(async (id: string, key: string, text: string, how: { voice?: boolean; approveApi?: boolean; photos?: string[] }) => {
    // The first answer to llacer's opening question carries the question along.
    const opening = threadsRef.current[id]?.opening;
    for (let tries = 0; ; tries++) {
      try {
        // Sent again, it may have arrived the last time with only the answer lost.
        const job = await api.send({ text, conversation: id, voice: how.voice, opening, approve_api: how.approveApi || undefined, photos: how.photos, resend: tries > 0 || undefined });
        patch(id, (t) => ({ ...t, state: "ready", opening: undefined }));
        callbacks.current.onTurnDone?.(id); // it's in the history now
        if (!job.engine.ok && !job.engine.api) updateReply(id, key, (r) => ({ ...r, status: `Waiting for Claude: ${job.engine.reason ?? "unavailable"}` }));
        followTurn(id, key, job, { text, voice: how.voice, opening, approveApi: how.approveApi, photos: how.photos });
        return;
      } catch (err) {
        if (err instanceof Unreachable && threadsRef.current[id]) {
          updateReply(id, key, (r) => ({ ...r, status: "Can't reach llacer. Trying again…" }));
          await pause(tries);
          continue;
        }
        if (err instanceof NotSignedIn) callbacks.current.onSignedOut();
        updateReply(id, key, (r) => ({ ...r, done: true, status: undefined, error: (err as Error).message }));
        idle(id);
        return;
      }
    }
  }, [followTurn]);
  const runRef = useRef(run);
  runRef.current = run;

  /**
   * Sends a message: into the conversation showing, or (`fresh`) into a new one, which then
   * shows. Returns the reply's key. While llacer is still answering, the message waits its turn
   * (a queued bubble) and this resolves once it's sent, or with null if it's taken back.
   */
  const send = useCallback(async (text: string, how: { voice?: boolean; fresh?: boolean; photos?: string[] } = {}): Promise<string | null> => {
    text = text.trim();
    const photos = how.photos?.length ? how.photos : undefined;
    if (!text && !photos) return null;
    let id = currentRef.current;
    if (how.fresh && threadsRef.current[id]?.items.length) {
      id = newId();
      show(id);
    } else if (cardRef.current) {
      text = withCardChanges(text, cardRef.current);
    }
    cardRef.current = "";
    if (busyRef.current.has(id)) {
      const mine = nextKey();
      patch(id, (t) => ({ ...t, items: [...t.items, { role: "me", key: mine, text, voice: how.voice, photos, queued: true }] }));
      return new Promise<string | null>((sent) => {
        const list = queuedRef.current.get(id) ?? [];
        list.push({ key: mine, text, voice: how.voice, photos, sent });
        queuedRef.current.set(id, list);
      });
    }
    setBusy(id, true);
    const key = nextKey();
    patch(id, (t) => ({
      ...t,
      items: [
        ...t.items,
        { role: "me", key: nextKey(), text, voice: how.voice, photos },
        { role: "llacer", key, ask: text, askPhotos: photos, voice: how.voice, text: "", tools: [], changes: [], done: false, status: "Queued…" },
      ],
    }));
    await run(id, key, text, { voice: how.voice, photos });
    return key;
  }, [run]);

  /** Takes back a message that's still waiting for llacer to finish. */
  const unqueue = useCallback((key: string) => {
    for (const [id, list] of queuedRef.current) {
      const q = list.find((x) => x.key === key);
      if (!q) continue;
      const rest = list.filter((x) => x !== q);
      if (rest.length) queuedRef.current.set(id, rest);
      else queuedRef.current.delete(id);
      patch(id, (t) => ({ ...t, items: t.items.filter((m) => m.key !== key) }));
      q.sent(null);
      return;
    }
  }, []);

  /**
   * The user's answer to `approval_needed`: yes sends the same message again, into the same
   * reply, with this conversation's OK to use API credits; no leaves the turn unsent.
   */
  const answerApproval = useCallback(async (reply: Reply, yes: boolean) => {
    const id = currentRef.current;
    if (!yes) { updateReply(id, reply.key, (r) => ({ ...r, declined: true })); return; }
    if (busyRef.current.has(id)) return;
    setBusy(id, true);
    updateReply(id, reply.key, (r) => ({ ...r, approval: undefined, error: undefined, done: false, status: "Queued…" }));
    await run(id, reply.key, reply.ask, { voice: reply.voice, approveApi: true, photos: reply.askPhotos });
  }, [run]);

  /**
   * llacer asks first: a new conversation opens with its question as llacer's bubble. Nothing is
   * sent until the user answers; the answer then goes to Claude with the question.
   */
  const openWith = useCallback((opening: Opening) => {
    const id = newId();
    show(id);
    setThreads((all) => ({ ...untouched(all), [id]: { ...blank(id), items: [openingItem(opening)], opening } }));
  }, []);

  /**
   * Loads a conversation from the server, and follows its turn in progress (sent from another
   * device). A turn already streaming in here keeps its bubbles, after the stored turns.
   */
  const load = useCallback(async (id: string) => {
    patch(id, (t) => ({ ...t, state: "loading", error: undefined }));
    try {
      const doc = await api.conversation(id);
      if (busyRef.current.has(id)) {
        patch(id, (t) => {
          const queued = t.items.filter((m) => m.role === "me" && m.queued);
          const live = t.items.findLastIndex((m) => m.role === "llacer" && !m.done);
          const tail = doc.pending && live > 0 ? t.items.slice(live - 1).filter((m) => !(m.role === "me" && m.queued)) : [];
          return { ...t, items: [...itemsFromTurns(doc.turns), ...tail, ...queued], state: "ready", sealed: undefined };
        });
        return;
      }
      const items = itemsFromTurns(doc.turns);
      const pendingKey = doc.pending ? nextKey() : null;
      if (doc.pending && pendingKey) {
        if (doc.pending.opening) items.push(openingItem(doc.pending.opening));
        items.push(
          { role: "me", key: nextKey(), text: doc.pending.text, voice: doc.pending.voice, photos: doc.pending.photos },
          { role: "llacer", key: pendingKey, ask: doc.pending.text, askPhotos: doc.pending.photos, voice: doc.pending.voice, text: "", tools: [], changes: [], done: false, status: "Queued…" },
        );
      }
      patch(id, (t) => ({ ...t, items, state: "ready", sealed: undefined }));
      if (doc.pending && pendingKey) {
        setBusy(id, true);
        const p = doc.pending;
        followTurn(id, pendingKey, { id: p.job, created: p.created, attempt: p.attempt }, { text: p.text, voice: p.voice, opening: p.opening, photos: p.photos });
      }
    } catch (err) {
      if (err instanceof NotSignedIn) callbacks.current.onSignedOut();
      // llacer's opening isn't answered yet, so the server hasn't the conversation: it stays as it is.
      if (err instanceof NotFound && threadsRef.current[id]?.opening) return patch(id, (t) => ({ ...t, state: "new", error: undefined }));
      patch(id, (t) => ({ ...t, state: err instanceof Locked ? "locked" : "error", error: (err as Error).message }));
    }
  }, [followTurn]);

  /** Shows a conversation from the history: loaded the first time, and again after an unlock or an error. */
  const open = useCallback((id: string) => {
    if (!ID.test(id)) return;
    const t = threadsRef.current[id];
    show(id);
    patch(id, (x) => ({ ...x, unseen: false }));
    if (!t || t.state === "locked" || t.state === "error" || t.sealed !== undefined) void load(id);
  }, [load]);

  /** The vault locked: these private conversations leave the screen until it's unlocked. */
  const seal = useCallback((ids: string[]) => {
    setThreads((all) => {
      const next = { ...all };
      for (const id of ids) {
        const t = all[id];
        if (!t || t.sealed !== undefined || (!t.items.length && t.state !== "ready")) continue;
        next[id] = busyRef.current.has(id)
          ? { ...t, sealed: t.items.length }
          : { ...t, items: t.items.filter((m) => m.role === "me" && m.queued), sealed: 0 };
      }
      return next;
    });
  }, []);

  /** Unlocked again: the sealed conversation showing is read back now, the others when opened. */
  const unseal = useCallback(() => {
    const t = threadsRef.current[currentRef.current];
    if (t?.sealed !== undefined) void load(t.id);
  }, [load]);

  /** Shows a new, empty conversation. The one that was showing carries on in the background. */
  const newConversation = useCallback(() => {
    const id = newId();
    show(id);
    setThreads((all) => ({ ...untouched(all), [id]: blank(id) }));
  }, []);

  /** A conversation was deleted: forget it, and show a new one if it was showing. */
  const forget = useCallback((id: string) => {
    setThreads((all) => {
      const { [id]: _gone, ...rest } = all;
      return rest;
    });
    for (const q of queuedRef.current.get(id) ?? []) q.sent(null);
    queuedRef.current.delete(id);
    if (currentRef.current === id) newConversation();
  }, [newConversation]);

  // After a reload, show the conversation this tab had open.
  useEffect(() => {
    const id = remember ? storedCurrent() : null;
    if (id) open(id);
  }, [open, remember]);

  /** Reads the conversation showing back from the server (one that was started elsewhere). */
  const reload = useCallback(() => load(currentRef.current), [load]);

  const current = threads[currentId] ?? blank(currentId);
  const all = Object.values(threads);
  return {
    current, currentId, items: useMemo(() => shownItems(current.sealed ? current.items.slice(current.sealed) : current.items), [current.items, current.sealed]), busy: current.busy,
    /** Conversations with a turn in flight, and ones with a reply not yet seen. */
    busyIds: all.filter((t) => t.busy).map((t) => t.id),
    unseenIds: all.filter((t) => t.unseen).map((t) => t.id),
    send, noteCard, cardPublic: publicRef.current, unqueue, answerApproval, open, seal, unseal, openWith, newConversation, forget,
    reload,
  };
}

/**
 * The items as shown: draft edits written out as whole drafts. That moves text around, so a reply
 * it changed that read private data withholds all of its text from read-aloud (its `privateAt`
 * no longer points into the same text).
 */
export function shownItems(items: Item[]): Item[] {
  const shown = expandReplies(items);
  return shown.map((m, i) => (m !== items[i] && m.role === "llacer" && m.privateAt !== undefined ? { ...m, privateAt: 0 } : m));
}

/** One event into a reply. Tool results can arrive before their tool line (the server reports them directly). */
export function apply(r: Reply, e: JobEvent): Reply {
  const early = r.early ?? [];
  switch (e.t) {
    case "text":
      return { ...r, text: r.text + e.text, status: undefined };
    case "tool": {
      const i = early.findIndex((x) => x.name === e.name);
      const tool = { name: e.name, summary: e.summary, ok: i >= 0 ? early[i].ok : undefined };
      return { ...r, tools: [...r.tools, tool], early: early.filter((_, j) => j !== i), status: undefined };
    }
    case "tool_result": {
      const changes = e.ref && e.change ? [...r.changes, { tool: e.name, change: e.change, ref: e.ref }] : r.changes;
      const i = r.tools.findIndex((t) => t.name === e.name && t.ok === undefined);
      if (i < 0) return { ...r, changes, early: [...early, e] };
      return { ...r, changes, tools: r.tools.map((t, j) => (j === i ? { ...t, ok: e.ok } : t)) };
    }
    case "unlock_needed":
      return e.waiting ? { ...r, waiting: true } : { ...r, hidden: true };
    case "private_read":
      return r.privateAt !== undefined ? r : { ...r, privateAt: r.text.length };
    case "status":
      return { ...r, status: e.text };
    case "approval_needed":
      return { ...r, approval: { reason: e.reason, model: e.model }, status: undefined };
    case "usage":
      return { ...r, usage: e.usage };
    case "result":
      // Waiting for the OK to use API credits isn't an error; the reply asks instead.
      return { ...r, done: true, waiting: false, status: undefined, error: e.ok || r.approval ? undefined : e.error ?? "Something went wrong." };
  }
}

/** Plain words for the tool-activity lines. */
const TOOL_WORDS: Record<string, string> = {
  get_context: "Checking the vault", prepare_entry: "Looking everything up", search: "Searching", read_entry: "Reading an entry", list_entries: "Listing entries",
  timeline: "Reading the timeline", read_topic: "Reading a record", find_topic: "Looking up a name", list_topics: "Listing topics",
  connections: "Tracing connections", list_todos: "Checking the to-do list", read_todo: "Reading a to-do",
  interview_agenda: "Gathering open questions", create_entry: "Saving an entry", append_to_entry: "Adding to an entry",
  update_entry_meta: "Updating an entry", add_event: "Adding a dated fact", upsert_topic: "Updating a record",
  upsert_place: "Updating a place", add_todo: "Adding a to-do", update_todo: "Updating a to-do", resolve_todo: "Closing a to-do",
  request_unlock: "Asking to unlock", unlock_status: "Checking the lock", resolve_place: "Resolving a place",
  list_places: "Listing places", list_tags: "Listing tags", resolve_tags: "Resolving tags", current_location: "Checking location",
};

/** `summary`: for a web call, the query or URL, shown so the user can see what went out to the web. */
export function toolWords(name: string, summary = ""): string {
  if (name === "web_search") {
    const query = summary.trim();
    return query ? `Searching the web: "${query.length > 60 ? `${query.slice(0, 60)}…` : query}"` : "Searching the web";
  }
  if (name === "web_fetch") {
    let host = "";
    try { host = new URL(summary).hostname.replace(/^www\./, ""); } catch { /* not a URL: no site to name */ }
    return `Reading ${host || "a web page"}`;
  }
  return TOOL_WORDS[name] ?? name.replace(/_/g, " ");
}
