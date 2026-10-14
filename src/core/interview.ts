import { endKey, localIso, startKey } from "./time.ts";
import { entryInterval, type LocalVault } from "./vault.ts";

// What's worth asking the user about: the To Do list plus things llacer can see
// are thin or uncertain (months with no entries, people with no relationship,
// low-confidence entries). Each section is { items, total } so the caller knows
// when there is more than it was given.

export interface MonthGap { from: string; to: string; months: number }

const month = (key: string) => key.slice(0, 7);

function nextMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function monthsBetween(a: string, b: string): number {
  const [ya, ma] = a.split("-").map(Number);
  const [yb, mb] = b.split("-").map(Number);
  return (yb - ya) * 12 + (mb - ma) + 1;
}

/** Runs of calendar months with no journal entry, between the first entry and now. */
export function monthGaps(intervals: { start: string; end: string }[], now: string, minMonths = 2): MonthGap[] {
  if (!intervals.length) return [];
  const covered = new Set<string>();
  let first = month(intervals[0].start);
  for (const iv of intervals) {
    if (month(iv.start) < first) first = month(iv.start);
    for (let m = month(iv.start); m <= month(iv.end) && m <= month(now); m = nextMonth(m)) covered.add(m);
  }
  const gaps: MonthGap[] = [];
  let run: string | null = null;
  let prev = first;
  for (let m = first; m <= month(now); m = nextMonth(m)) {
    if (!covered.has(m)) run ??= m;
    else if (run) {
      gaps.push({ from: run, to: prev, months: monthsBetween(run, prev) });
      run = null;
    }
    prev = m;
  }
  if (run && run < month(now)) gaps.push({ from: run, to: prev, months: monthsBetween(run, prev) }); // the current month isn't a gap yet
  return gaps.filter((g) => g.months >= minMonths);
}

const section = <T>(all: T[], limit: number) => ({ items: all.slice(0, limit), total: all.length });

export async function interviewAgenda(vault: LocalVault, opts: { limit?: number; min_gap_months?: number } = {}) {
  const limit = opts.limit ?? 10;
  const now = localIso();
  const todos = vault.todos;
  const open = (await todos.list({ limit: 100000 })).items;
  const due = (await todos.list({ due_before: now.slice(0, 10), limit: 100000 })).items;
  const linked = new Set(open.flatMap((t) => [...(t.about_entries ?? []), ...(t.about_topics ?? [])]));

  // Months with no entries. Months an open gap to-do already names count as covered.
  const entries = vault.allEntries();
  const gapTodos = open.filter((t) => t.todo_type === "gap" && t.gap_from)
    .map((t) => ({ start: startKey(t.gap_from!), end: endKey(t.gap_to ?? t.gap_from!) }));
  const firstEntry = entries.reduce((min, e) => (startKey(e.meta.occurred) < min ? startKey(e.meta.occurred) : min), "9999");
  const timelineGaps = monthGaps([...entries.map((e) => entryInterval(e.meta)), ...gapTodos.filter((g) => g.end >= firstEntry).map((g) => ({ start: g.start < firstEntry ? firstEntry : g.start, end: g.end }))], now, opts.min_gap_months ?? 2)
    .reverse(); // most recent first

  // People who keep coming up but whose relationship to the user is unknown.
  const mentions = new Map<string, number>();
  for (const e of entries) {
    const people = new Set([...(e.meta.people ?? []), ...(e.meta.events ?? []).flatMap((ev) => ev.people ?? [])]);
    for (const p of people) mentions.set(p, (mentions.get(p) ?? 0) + 1);
  }
  const people = vault.allTopics()
    .filter((t) => t.meta.type === "people" && !t.meta.relationship && !linked.has(t.meta.slug) && (mentions.get(t.meta.slug) ?? 0) > 0)
    .map((t) => ({ slug: t.meta.slug, title: t.meta.title, mentions: mentions.get(t.meta.slug)! }))
    .sort((a, b) => b.mentions - a.mentions);

  const uncertain = entries
    .filter((e) => e.meta.confidence === "low" && !linked.has(e.meta.id))
    .sort((a, b) => startKey(b.meta.occurred).localeCompare(startKey(a.meta.occurred)))
    .map((e) => ({ id: e.meta.id, occurred: e.meta.occurred, title: e.meta.title, review: e.meta.review, private: e.meta.private }));

  return {
    now,
    due_tasks: section(due, limit),
    questions: section(open.filter((t) => t.todo_type === "question"), limit),
    gaps: section(open.filter((t) => t.todo_type === "gap"), limit),
    tasks: section(open.filter((t) => t.todo_type === "task"), limit),
    timeline_gaps: section(timelineGaps, limit),
    people_missing_relationship: section(people, limit),
    low_confidence_entries: section(uncertain, limit),
    pending_review: vault.listEntries({ review: "pending", limit: 100000 }).length,
    role_conflicts: vault.roleConflicts(),
  };
}
