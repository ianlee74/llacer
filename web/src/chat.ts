// The Converse thread: what was said, what Claude answered, and what its tools did. Kept in
// memory only. A conversation keeps the mode it started in, so switching modes starts a new
// conversation in the same thread (with a divider), and Claude carries on from there.
import { useCallback, useRef, useState } from "react";
import { api, follow, NotSignedIn, type JobEvent, type JobMode, type TurnUsage, type VaultRef } from "./api.ts";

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
  mode: JobMode;
  text: string;
  voice?: boolean;
}

export interface Reply {
  role: "llacer";
  key: string;
  mode: JobMode;
  /** The message this answers (sent again once API credits are approved). */
  ask: string;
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
  /** Tool results that arrived before their tool line. */
  early?: Extract<JobEvent, { t: "tool_result" }>[];
  /** Claude Code isn't available: may this conversation use API credits? (The turn didn't run.) */
  approval?: { reason: string; model: string };
  /** The user said no to API credits. */
  declined?: boolean;
  /** Answered through the API key: tokens and estimated cost. */
  usage?: TurnUsage;
}

export interface Divider {
  role: "divider";
  key: string;
  mode: JobMode;
}

export type Item = Mine | Reply | Divider;

let seq = 0;
const nextKey = () => `k${++seq}`;

export function useChat(opts: { onSignedOut: () => void; onTurnDone?: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const conversation = useRef<{ id?: string; mode: JobMode } | null>(null);
  const busyRef = useRef(false);
  const callbacks = useRef(opts);
  callbacks.current = opts;

  const updateReply = (key: string, fn: (r: Reply) => Reply) =>
    setItems((all) => all.map((m) => (m.key === key && m.role === "llacer" ? fn(m) : m)));

  /** Queues the turn and streams its events into the reply `key`. */
  const run = useCallback(async (key: string, text: string, how: { mode: JobMode; voice?: boolean; approveApi?: boolean }) => {
    const finish = () => {
      busyRef.current = false;
      setBusy(false);
      callbacks.current.onTurnDone?.();
    };
    try {
      const job = await api.send({ mode: how.mode, text, conversation: conversation.current!.id, voice: how.voice, approve_api: how.approveApi || undefined });
      conversation.current = { id: job.conversation, mode: job.mode };
      if (!job.engine.ok && !job.engine.api) updateReply(key, (r) => ({ ...r, status: `Waiting for Claude: ${job.engine.reason ?? "unavailable"}` }));
      follow(job.id, (e) => updateReply(key, (r) => apply(r, e)), () => {
        updateReply(key, (r) => ({ ...r, done: true, status: undefined, waiting: false }));
        finish();
      });
    } catch (err) {
      if (err instanceof NotSignedIn) callbacks.current.onSignedOut();
      updateReply(key, (r) => ({ ...r, done: true, status: undefined, error: (err as Error).message }));
      finish();
    }
  }, []);

  /** Sends a message. A new mode starts a new conversation. Returns the reply's key. */
  const send = useCallback(async (text: string, how: { mode: JobMode; voice?: boolean }): Promise<string | null> => {
    text = text.trim();
    if (!text || busyRef.current) return null;
    busyRef.current = true;
    setBusy(true);
    const fresh = !conversation.current || conversation.current.mode !== how.mode;
    const divider = fresh && conversation.current !== null;
    if (fresh) conversation.current = { mode: how.mode };
    const key = nextKey();
    setItems((all) => [
      ...all,
      ...(divider ? [{ role: "divider", key: nextKey(), mode: how.mode } as Divider] : []),
      { role: "me", key: nextKey(), mode: how.mode, text, voice: how.voice },
      { role: "llacer", key, mode: how.mode, ask: text, voice: how.voice, text: "", tools: [], changes: [], done: false, status: "Queued…" },
    ]);
    await run(key, text, how);
    return key;
  }, [run]);

  /**
   * The user's answer to `approval_needed`: yes sends the same message again, into the same
   * reply, with this conversation's OK to use API credits; no leaves the turn unsent.
   */
  const answerApproval = useCallback(async (reply: Reply, yes: boolean) => {
    if (!yes) { updateReply(reply.key, (r) => ({ ...r, declined: true })); return; }
    if (busyRef.current || !conversation.current) return;
    busyRef.current = true;
    setBusy(true);
    updateReply(reply.key, (r) => ({ ...r, approval: undefined, error: undefined, done: false, status: "Queued…" }));
    await run(reply.key, reply.ask, { mode: reply.mode, voice: reply.voice, approveApi: true });
  }, [run]);

  /** Clears the thread; the next message starts a new conversation. */
  const reset = useCallback(() => {
    if (busyRef.current) return;
    conversation.current = null;
    setItems([]);
  }, []);

  return { items, busy, send, reset, answerApproval, mode: () => conversation.current?.mode };
}

/** One event into a reply. Tool results can arrive before their tool line (the server reports them directly). */
function apply(r: Reply, e: JobEvent): Reply {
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
  get_context: "Checking the vault", search: "Searching", read_entry: "Reading an entry", list_entries: "Listing entries",
  timeline: "Reading the timeline", read_topic: "Reading a record", find_topic: "Looking up a name", list_topics: "Listing topics",
  connections: "Tracing connections", list_todos: "Checking the to-do list", read_todo: "Reading a to-do",
  interview_agenda: "Gathering open questions", create_entry: "Saving an entry", append_to_entry: "Adding to an entry",
  update_entry_meta: "Updating an entry", add_event: "Adding a dated fact", upsert_topic: "Updating a record",
  upsert_place: "Updating a place", add_todo: "Adding a to-do", update_todo: "Updating a to-do", resolve_todo: "Closing a to-do",
  request_unlock: "Asking to unlock", unlock_status: "Checking the lock", resolve_place: "Resolving a place",
  list_places: "Listing places", list_tags: "Listing tags", resolve_tags: "Resolving tags", current_location: "Checking location",
};

export function toolWords(name: string): string {
  return TOOL_WORDS[name] ?? name.replace(/_/g, " ");
}
