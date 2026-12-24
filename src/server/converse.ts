// Read-only helpers behind the Assistant: suggested prompts, and what `llacer:` links in
// a reply point to (for citation chips). None of this calls the model.
import type { LocalVault } from "../core/vault.ts";
import type { MemberVault, VaultReader } from "../core/union.ts";
import { plainParts } from "../shared/private-parts.ts";
import { interviewAgenda } from "../core/interview.ts";
import { listTodos } from "../core/todos.ts";
import { localIso } from "../core/time.ts";
import type { Peek, RefsResponse, Suggestion } from "../shared/api.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1] ?? ""} ${ym.slice(0, 4)}`.trim();

/**
 * Suggested prompts from the To Do list and the interview agenda: questions llacer has for the
 * user, gaps in the story, due tasks, and people with no known relationship. One of each kind
 * in turn, so a long list of one kind doesn't crowd out the rest. Ends with "Journal this".
 * Each is a question llacer asks (`ask`): the conversation opens with it, and the user answers.
 * `others`: more vaults read along with this one; their due tasks, questions and gaps join in
 * (the story's timeline gaps and people come from the first vault, the default one).
 */
export async function suggestions(vault: LocalVault, limit = 6, others: MemberVault[] = []): Promise<Suggestion[]> {
  const a = await interviewAgenda(vault, { limit: 3 });
  for (const o of others) {
    const items = await o.todos.all().catch(() => null); // one vault's trouble doesn't hide the rest
    if (!items) continue;
    a.due_tasks.items.push(...listTodos(items, { due_before: localIso().slice(0, 10), limit: 2 }).items);
    a.questions.items.push(...listTodos(items, { todo_type: "question", limit: 2 }).items);
    a.gaps.items.push(...listTodos(items, { todo_type: "gap", limit: 2 }).items);
  }
  const seen = new Set<string>();
  const once = <T extends { id: string }>(items: T[]) => items.filter((t) => !seen.has(t.id) && seen.add(t.id));

  const groups: Suggestion[][] = [
    once(a.due_tasks.items).map((t) => ({
      label: "Due · to-do", title: t.title,
      ask: `Your to-do "${t.title}" is due. Is it done, or should it wait?`,
      text: `the to-do "${t.title}" (${t.id}) is due: resolve it, move it, or note what's left, as the answer says`,
    })),
    once(a.questions.items).map((t) => ({
      label: "Question · to-do", title: t.title,
      ask: t.title,
      text: `your question in to-do ${t.id}: record the answer where it belongs, then resolve the to-do`,
    })),
    once(a.gaps.items).map((t) => ({
      label: "Gap · to-do", title: t.title,
      ask: `There's a gap in your story I'd like to fill: ${t.title} What can you tell me about it?`,
      text: `a gap in the journal, to-do ${t.id}: interview the user about it, journal what they say, and resolve the to-do once it's filled`,
    })),
    a.timeline_gaps.items.map((g) => {
      const span = g.from === g.to ? `in ${monthName(g.from)}` : `between ${monthName(g.from)} and ${monthName(g.to)}`;
      return {
        label: "Gap · timeline", title: `What happened ${span}?`,
        ask: `Your journal has nothing ${span}. What was going on then?`,
        text: `an empty stretch of the timeline (${span}): interview the user about that time and journal what they say, dated when it happened`,
      };
    }),
    a.people_missing_relationship.items.map((p) => ({
      label: "Person", title: `Who is ${p.title}?`,
      ask: `Who is ${p.title} to you? They come up in your journal, but I don't have your relationship noted.`,
      text: `${p.title} (topic ${p.slug}) has no relationship recorded: note it on their record from the answer`,
    })),
  ];
  const out: Suggestion[] = [];
  for (let i = 0; out.length < limit - 1 && groups.some((g) => g.length > i); i++) {
    for (const g of groups) if (g[i] && out.length < limit - 1) out.push(g[i]);
  }
  out.push({ label: "Journal this", title: "How was today?", ask: "How was today?", text: "a journal check-in: interview the user about their day and journal what they say" });
  return out;
}

/** Titles and types for the topics and entries a reply links to. Private entries only while unlocked. */
export function refs(vault: VaultReader, topics: string[], entries: string[]): RefsResponse {
  const out: RefsResponse = { topics: {}, entries: {} };
  for (const slug of topics.slice(0, 200)) {
    const t = vault.getTopic(slug);
    if (t) out.topics[slug] = { title: t.meta.title, type: t.meta.type };
  }
  for (const id of entries.slice(0, 200)) {
    const e = vault.getEntry(id);
    if (e) out.entries[id] = { title: e.meta.title, occurred: e.meta.occurred, private: e.meta.private || undefined };
  }
  return out;
}

const excerpt = (text: string, max = 700) => {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, "")}…` : t;
};

/** A quick look at a chip's target: `topic/<slug>` or `entry/<id>`. Null when it doesn't exist. */
export async function peek(vault: VaultReader, ref: string): Promise<Peek | null> {
  const m = /^(topic|entry)\/(.+)$/.exec(ref);
  if (!m) return null;
  const [, kind, id] = m;
  if (kind === "topic") {
    const t = vault.getTopic(id);
    if (!t) return null;
    const meta = t.meta.aliases?.length ? `also ${t.meta.aliases.join(", ")}` : undefined;
    return { kind: "topic", id, title: t.meta.title, type: t.meta.type, meta, text: excerpt(t.body) || undefined };
  }
  if (!vault.getEntry(id)) {
    // A private entry can't be read while locked; say so rather than "not found".
    const locked = !vault.session.unlocked && !!vault.config.recipient && (await vault.listPrivateStubs()).some((s) => s.id === id);
    return locked ? { kind: "entry", id, title: "Private entry", private: true, locked: true } : null;
  }
  const e = await vault.loadEntry(id);
  const meta = [e.meta.occurred.slice(0, 10), ...(e.meta.tags ?? []).map((t) => `#${t}`)].join(" · ");
  const text = excerpt(plainParts((await vault.revealBody(e)).body));
  return { kind: "entry", id, title: e.meta.title, type: e.meta.type, meta, text: text || undefined, private: e.meta.private || undefined };
}
