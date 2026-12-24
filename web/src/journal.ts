// What the chats put in the journal. Any chat journals by itself: each entry llacer saves shows as a
// card (JournalCard.tsx), with Edit and "Don't journal". This keeps what the cards need between the
// chats and Today: whether an entry is still there (it may have been taken out, or changed, since the
// reply), what "Don't journal" and Undo do, which entries are new on Today, and the private ones saved
// while locked, which Today can only know of from here (the server never says they exist).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, Locked, NotFound, type EntryFacts, type RefsResponse, type VaultRef } from "./api.ts";
import type { Change, Item, Reply } from "./chat.ts";

/** One card: an entry a reply saved, or what it added to one. */
export interface Card {
  /** Its entry's id, or for an addition `<id>@<when it was added>`. */
  key: string;
  id: string;
  title?: string;
  private?: boolean;
  facts?: EntryFacts;
}

const isAddition = (c: Change) => c.tool === "append_to_entry" && !!c.ref.card?.added;

/**
 * A reply's cards, and its other changes (chips). An entry saved and then filled in by the same
 * reply (its people, its moments) is one card, with the last call's facts.
 */
export function cardsOf(r: Pick<Reply, "changes">): { cards: Card[]; rest: Change[] } {
  const cards: Card[] = [], rest: Change[] = [];
  for (const c of r.changes) {
    if (c.ref.kind !== "entry") { rest.push(c); continue; }
    const same = cards.filter((x) => x.id === c.ref.id);
    const created = same.find((x) => x.key === x.id);
    if (c.change === "created") cards.push({ key: c.ref.id, id: c.ref.id, title: c.ref.title, private: c.ref.private, facts: c.ref.card });
    else if (isAddition(c) && !created) cards.push({ key: `${c.ref.id}@${c.ref.card!.added!.at}`, id: c.ref.id, title: c.ref.title, private: c.ref.private, facts: c.ref.card });
    else if (same.length) {
      for (const x of same) {
        x.title = c.ref.title ?? x.title;
        if (c.ref.card) x.facts = { ...c.ref.card, added: x.facts?.added };
      }
    } else rest.push(c);
  }
  return { cards, rest };
}

/** The entries these messages made (not what they added to others), once each. */
export function madeIn(items: Item[]): string[] {
  return [...new Set(items.flatMap((i) => (i.role === "llacer" ? cardsOf(i).cards.filter((c) => c.key === c.id).map((c) => c.id) : [])))];
}

/** Types that are something thought or noted, not something that happened. */
const NOTES = new Set(["note", "idea", "reflection", "learning"]);
export const kindOf = (type?: string) => (!type || NOTES.has(type) ? "Note" : "Event");

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const partOfDay = (h: number) => (h < 5 ? "Night" : h < 12 ? "Morning" : h < 17 ? "Afternoon" : h < 21 ? "Evening" : "Night");

/**
 * When an entry happened, as its card says it: the day over the time ("Today" / "7:40 AM",
 * "Yesterday" / "Evening"), or for an earlier day the weekday over the date ("Monday" / "Dec 21"),
 * with the time left for the line under the title. "About 7:40" is still 7:40; "in the evening" is a word. Times are the entry's own wall clock.
 */
export function cardWhen(f: Pick<EntryFacts, "occurred" | "precision">, now = new Date()): { day: string; at: string; time?: string } {
  const [date, clock] = f.occurred.split("T");
  const [y, m, d] = date.split("-").map(Number);
  if (!m) return { day: date, at: "" };
  const month = new Date(y, m - 1, 1);
  if (!d) return { day: month.toLocaleDateString([], { month: "short" }), at: String(y) };
  const [h, min] = (clock ?? "").split(":").map(Number);
  const time = !clock ? undefined : f.precision && f.precision !== "exact" && !min ? partOfDay(h) : new Date(y, m - 1, d, h, min).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date === ymd(now)) return { day: "Today", at: time ?? "No time" };
  if (date === ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return { day: "Yesterday", at: time ?? "No time" };
  const on = new Date(y, m - 1, d);
  const short = on.toLocaleDateString([], { month: "short", day: "numeric" });
  if (f.precision === "month" || f.precision === "year" || f.precision === "decade") return { day: f.precision === "month" ? on.toLocaleDateString([], { month: "short" }) : String(y), at: f.precision === "month" ? String(y) : "" };
  if (y !== now.getFullYear()) return { day: short, at: String(y), time };
  return { day: on.toLocaleDateString([], { weekday: "long" }), at: short, time };
}

/** A private entry a chat saved in this page, for Today while it's locked. */
export interface SealedEntry { id: string; occurred: string; created: string }

type Live = RefsResponse["entries"][string];
/** "gone": taken out. Undefined: not known (not looked up yet, or private and locked). */
export type Status = "there" | "gone" | undefined;

export interface Journal {
  status(card: Pick<Card, "key" | "id">): Status;
  /** The entry as it is now, when that's known. */
  live(id: string): Live | undefined;
  /** Keeps an eye on a card while it shows. Returns what stops that. */
  watch(card: Pick<Card, "key" | "id">): () => void;
  /** "Don't journal": takes the entry, or only what was added to it, out of the journal. */
  remove(card: Card): Promise<void>;
  undo(card: Card): Promise<void>;
  canUndo(card: Card): boolean;
  edit?(card: Card): void;
  /** Entries new from a chat, until Today has shown them. */
  fresh: ReadonlySet<string>;
  /** Today showed these, and has moved on. */
  shown(ids: string[]): void;
  /** Private entries saved in this page that are still in the journal. */
  sealed: SealedEntry[];
  /** A chat changed an entry or a to-do (called as it happens). */
  noted(change: { tool: string; change: Change["change"]; ref: VaultRef }): void;
  /** Goes up when the journal changed from here: what shows entries loads them again. */
  version: number;
  /** Something may have changed: looks the watched cards up again. */
  refresh(): void;
}

const NONE: Journal = {
  status: () => undefined, live: () => undefined, watch: () => () => {}, remove: async () => {}, undo: async () => {}, canUndo: () => false,
  fresh: new Set(), shown() {}, sealed: [], noted() {}, version: 0, refresh() {},
};
export const JournalContext = createContext<Journal>(NONE);
export const useJournal = () => useContext(JournalContext);

/** `reloadKey`: a change of it (a lock, another vault) looks everything up again. `onUnlock`: asks to unlock, then goes on. */
export function useJournalState(opts: { reloadKey: string; onEdit(card: Card): void; onUnlock(reason: string, then: () => void): void }): Journal {
  const latest = useRef(opts);
  latest.current = opts;
  const watched = useRef(new Map<string, { id: string; n: number }>());
  const [known, setKnown] = useState<{ status: Record<string, Status>; live: Record<string, Live> }>({ status: {}, live: {} });
  /** What undoes a removed addition: the version to put back, and the entry as the removal left it. */
  const undos = useRef(new Map<string, { file: string; rev?: string }>());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const [sealed, setSealed] = useState<SealedEntry[]>([]);
  const [version, setVersion] = useState(0);
  const timer = useRef<number | undefined>(undefined);

  const look = useCallback(async () => {
    const asked = [...watched.current].map(([key, w]) => ({ key, id: w.id }));
    const ids = [...new Set(asked.map((a) => a.id))];
    for (let i = 0; i < ids.length; i += 100) {
      const some = new Set(ids.slice(i, i + 100));
      const r = await api.refs([], [...some]).catch(() => null);
      if (!r) return;
      setKnown((k) => {
        const status = { ...k.status }, live = { ...k.live };
        for (const { key, id } of asked) {
          if (!some.has(id)) continue;
          const e = r.entries[id];
          if (e) live[id] = e;
          else delete live[id];
          const at = key.slice(id.length + 1);
          status[key] = r.gone?.includes(id) ? "gone" : !e ? (k.status[key] === "gone" ? "gone" : undefined) : at && e.addenda ? (e.addenda.includes(at) ? "there" : "gone") : "there";
        }
        return { status, live };
      });
    }
  }, []);
  const refresh = useCallback(() => {
    if (!watched.current.size) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void look(), 60);
  }, [look]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(refresh, [opts.reloadKey, version, refresh]);

  const watch = useCallback(({ key, id }: Pick<Card, "key" | "id">) => {
    const w = watched.current.get(key);
    watched.current.set(key, { id, n: (w?.n ?? 0) + 1 });
    if (!w) refresh();
    return () => {
      const now = watched.current.get(key);
      if (now && now.n > 1) watched.current.set(key, { id, n: now.n - 1 });
      else watched.current.delete(key);
    };
  }, [refresh]);

  const set = (key: string, status: Status) => setKnown((k) => ({ ...k, status: { ...k.status, [key]: status } }));
  /** Locked: asks to unlock, then does it. */
  const orUnlock = async (reason: string, act: () => Promise<void>): Promise<void> => {
    try {
      await act();
    } catch (err) {
      if (!(err instanceof Locked)) throw err;
      latest.current.onUnlock(reason, () => void act().catch(() => {}));
    }
  };

  const remove = useCallback((card: Card) => orUnlock("This entry is private; unlocking lets llacer take out what was added to it.", async () => {
    const at = card.key.slice(card.id.length + 1);
    try {
      if (at) {
        const r = await api.work.removeAddendum(card.id, at);
        undos.current.set(card.key, { file: r.undo, rev: r.entry.rev });
      } else await api.work.deleteEntry(card.id);
    } catch (err) {
      if (!(err instanceof NotFound)) throw err; // it was already out
    }
    set(card.key, "gone");
    setVersion((v) => v + 1);
  }), []);
  const undo = useCallback((card: Card) => orUnlock("This entry is private; unlocking lets llacer put it back.", async () => {
    const u = undos.current.get(card.key);
    if (card.key === card.id) await api.work.restoreEntry(card.id);
    else if (u) await api.work.restoreEntry(card.id, u);
    else return;
    undos.current.delete(card.key);
    set(card.key, "there");
    setVersion((v) => v + 1);
  }), []);

  const noted = useCallback((c: { tool: string; change: Change["change"]; ref: VaultRef }) => {
    if (c.ref.kind === "todo") setVersion((v) => v + 1); // Today lists those too
    if (c.ref.kind !== "entry") return;
    const facts = c.ref.card;
    if (c.change === "created" || c.tool === "append_to_entry") setFresh((f) => new Set(f).add(c.ref.id));
    if (c.change === "created" && c.ref.private && facts) {
      setSealed((s) => [...s.filter((x) => x.id !== c.ref.id), { id: c.ref.id, occurred: facts.occurred, created: facts.created }]);
    }
    setVersion((v) => v + 1);
  }, []);
  const shown = useCallback((ids: string[]) => setFresh((f) => (ids.some((id) => f.has(id)) ? new Set([...f].filter((id) => !ids.includes(id))) : f)), []);
  const edit = useCallback((card: Card) => latest.current.onEdit(card), []);

  return useMemo((): Journal => ({
    status: ({ key }) => known.status[key],
    live: (id) => known.live[id],
    // A whole entry comes back from the trash whenever; an addition only while its removal is remembered.
    canUndo: (card) => card.key === card.id || undos.current.has(card.key),
    watch, remove, undo, edit, fresh, shown, sealed: sealed.filter((s) => known.status[s.id] !== "gone"), noted, version, refresh,
  }), [known, watch, remove, undo, edit, fresh, shown, sealed, noted, version, refresh]);
}
