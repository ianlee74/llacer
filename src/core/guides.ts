// Guide and index files for people and AI tools that read the vault folder directly
// (docs/brain-vault-spec.md §8-9, docs/llacer-vault-profile.md §0):
// - AGENTS.md guides: written once if missing, never overwritten unless they still carry
//   llacer's marker and a refresh is asked for. Someone who edits one should remove the marker.
// - _index.md files (and _index-<part>.md pages): generated from the vault, rewritten only when
//   their content changes, and identical on every computer (no timestamps), so a sync client
//   never sees conflicting copies.
// Everything here is public data only: no private entries, no private passages, no plans.
import { existsSync } from "node:fs";
import { readFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { LocalVault } from "./vault.ts";
import type { Topic } from "./types.ts";
import { atomicWrite, oneLine, slugify } from "./util.ts";

/** The most lines an index lists before it's split into pages (base spec §9.2). */
export const INDEX_LIMIT = 300;
/** Marks a guide llacer wrote and may refresh. */
export const GUIDE_MARK = "<!-- llacer:guide v1 -->";
const SPEC = "Brain Vault 0.3, llacer profile 0.3";

export interface GuideResult {
  /** Files written (new or changed). */
  written: string[];
  /** Generated indexes removed because nothing needs them any more. */
  removed: string[];
  /** Guides left alone because someone edited them (no llacer marker). */
  kept: string[];
}

// --- Index lines --------------------------------------------------------------------------

/** A wikilink label: one line, without the characters that end a link. */
function label(text: string): string {
  return oneLine(String(text ?? "")).replace(/\|/g, "/").replace(/\]\]/g, "]").replace(/\[\[/g, "[");
}
const link = (target: string, text: string) => `[[${target}|${label(text)}]]`;
const noExt = (rel: string) => rel.replace(/\.md$/, "");

/** Plain text of the first real line of a body: no private passages, links reduced to their labels. */
function firstLine(body: string): string {
  const text = body
    .replace(/<!-- llacer:generated -->[\s\S]*?<!-- \/llacer:generated -->/g, "")
    .replace(/<private\b[^>]*\/>/g, "")
    .replace(/<private\b[^>]*>[\s\S]*?<\/private>/g, "")
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, t, l) => l ?? t);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^#+\s*|^[-*>]\s+|[*_`]/g, "").trim();
    if (!line || /^in google contacts\.?$/i.test(line)) continue;
    return oneLine(line, 120);
  }
  return "";
}

/** The line a topic's index shows: its `summary`, else what its fields say, else its first body line. */
export function topicLine(t: Topic, titleOf: (slug: string) => string | undefined): string {
  const m = t.meta as Record<string, any>;
  if (typeof m.summary === "string" && m.summary.trim()) return oneLine(m.summary);
  const parts: string[] = [];
  const rel = typeof m.relationship === "string" && m.relationship !== "self" ? m.relationship : m.relationship === "self" ? "the vault's owner" : "";
  if (rel) parts.push(rel);
  if (m.job_title) {
    const job = (m.relations ?? []).find((r: any) => r?.kind === "works-at" && !r.to);
    const org = job ? titleOf(job.with) ?? job.with : undefined;
    parts.push(org ? `${m.job_title} at ${org}` : String(m.job_title));
  }
  if (m.species) parts.push([m.species, m.breed].filter(Boolean).join(", "));
  if (m.industry) parts.push(String(m.industry));
  if (m.headquarters) parts.push(String(m.headquarters));
  if (m.place_kind) parts.push(String(m.place_kind));
  if (m.address?.city) parts.push([m.address.city, m.address.state].filter(Boolean).join(", "));
  if (m.status && t.meta.type === "projects") parts.push(String(m.status));
  const line = parts.filter(Boolean).join("; ");
  return oneLine(line || firstLine(t.body));
}

const sortKey = (s: string) => slugify(s, 200);
/** A plain code-unit comparison, so indexes are byte-identical on every computer and Node version. */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Splits lines into pages of at most INDEX_LIMIT by the first letter of their key, then by the
 * first two letters for any letter that's still too big.
 */
function paginate<T>(items: T[], key: (x: T) => string): { part: string; items: T[] }[] {
  const group = (list: T[], len: number) => {
    const m = new Map<string, T[]>();
    for (const x of list) {
      const k = key(x);
      const p = /^[a-z]/.test(k) ? k.slice(0, len).replace(/[^a-z0-9]/g, "") || k[0] : "0";
      (m.get(p) ?? m.set(p, []).get(p)!).push(x);
    }
    return [...m.entries()].sort(([a], [b]) => cmp(a, b));
  };
  const out: { part: string; items: T[] }[] = [];
  for (const [part, list] of group(items, 1)) {
    if (list.length <= INDEX_LIMIT || part === "0") out.push({ part, items: list });
    else for (const [p2, l2] of group(list, 2)) out.push({ part: p2, items: l2 });
  }
  return out;
}

function indexDoc(count: number, heading: string, sections: [string, string[]][]): string {
  const lines = ["---", "kind: index", "generator: llacer", `count: ${count}`, "---", "", `# ${heading}`, "",
    "Generated by llacer; don't edit. The folder is the truth: anything missing here still exists.", ""];
  for (const [title, items] of sections) {
    if (!items.length) continue;
    lines.push(`## ${title}`, "", ...items, "");
  }
  return lines.join("\n").replace(/\n+$/, "\n");
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// --- What the indexes say -------------------------------------------------------------------

const TYPE_PURPOSE: Record<string, string> = {
  people: "one contact record per person",
  orgs: "one contact record per organization: employers, schools, clubs, businesses",
  pets: "one record per pet",
  places: "physical locations; homes and workplaces hold roles like home over time",
  projects: "projects, each with its own pages in a subfolder",
  ideas: "ideas worth keeping",
  hobbies: "hobbies and pastimes",
  media: "books, films, shows and other media",
  events: "named events",
};

const AREA_PURPOSE: Record<string, string> = {
  journal: "what happened, one file per entry, filed by when it happened",
  topics: "lasting subjects: people, organizations, pets, places, projects…",
  todos: "the To Do list: questions for the owner, tasks, gaps in the story",
  foods: "the food library: nutrition per serving",
  goals: "health goals: weight, daily nutrients, weekly exercise",
  plans: "scheduled meals, supplements, medications and workouts",
  templates: "shapes for repeated entries such as meeting notes",
  water: "water drunk, one JSON file per month",
  media: "kept photos of meals and nutrition labels",
};

/** Every generated index: vault-relative path → content. Pure and deterministic. */
export async function buildIndexes(vault: LocalVault): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const topics = vault.allTopics();
  const bySlug = new Map(topics.map((t) => [t.meta.slug, t]));
  const titleOf = (slug: string) => bySlug.get(slug)?.meta.title;

  // topics/<type>/
  const types = new Map<string, Topic[]>();
  for (const t of topics) {
    const type = t.path.split("/")[1];
    (types.get(type) ?? types.set(type, []).get(type)!).push(t);
  }
  const typeLines: string[] = [];
  for (const [type, list] of [...types.entries()].sort(([a], [b]) => cmp(a, b))) {
    const rows = list
      .map((t) => ({ key: sortKey(t.meta.title || t.meta.slug), line: `- ${link(t.meta.slug, t.meta.title || t.meta.slug)}${(() => { const l = topicLine(t, titleOf); return l ? ` — ${l}` : ""; })()}` }))
      .sort((a, b) => cmp(a.key, b.key) || cmp(a.line, b.line));
    const dir = `topics/${type}`;
    if (rows.length <= INDEX_LIMIT) {
      out.set(`${dir}/_index.md`, indexDoc(rows.length, `topics/${type}`, [["Records", rows.map((r) => r.line)]]));
    } else {
      const pages = paginate(rows, (r) => r.key);
      const pageLines = pages.map(({ part, items }) => {
        const name = `_index-${part}`;
        out.set(`${dir}/${name}.md`, indexDoc(items.length, `topics/${type}: ${part === "0" ? "0-9 and others" : part.toUpperCase()}`, [["Records", items.map((r) => r.line)]]));
        return `- ${link(`${dir}/${name}`, part === "0" ? "0-9 and others" : part.toUpperCase())} — ${plural(items.length, "record")}`;
      });
      out.set(`${dir}/_index.md`, indexDoc(rows.length, `topics/${type}`, [["Pages", pageLines]]));
    }
    typeLines.push(`- ${link(`${dir}/_index`, type)} — ${TYPE_PURPOSE[type] ?? `${type} topics`} (${list.length.toLocaleString("en-US")})`);
  }
  if (topics.length) out.set("topics/_index.md", indexDoc(topics.length, "topics", [["Folders", typeLines]]));

  // journal/ (public entries only; private ones live in private/ and are never listed)
  const entries = vault.allEntries(false).filter((e) => !e.meta.private && e.path.startsWith("journal/"));
  const years = new Map<string, typeof entries>();
  for (const e of entries) {
    const y = e.path.split("/")[1];
    (years.get(y) ?? years.set(y, []).get(y)!).push(e);
  }
  const entryLine = (e: (typeof entries)[number]) => {
    const tags = (e.meta.tags ?? []).join(", ");
    return `- ${String(e.meta.occurred).slice(0, 10)} — ${link(noExt(e.path), e.meta.title || path.posix.basename(e.path, ".md"))}${tags ? ` — ${tags}` : ""}`;
  };
  const newestFirst = (a: (typeof entries)[number], b: (typeof entries)[number]) => cmp(b.path, a.path);
  const yearLines: string[] = [];
  for (const [year, list] of [...years.entries()].sort(([a], [b]) => cmp(b, a))) {
    list.sort(newestFirst);
    const dir = `journal/${year}`;
    if (list.length <= INDEX_LIMIT) {
      out.set(`${dir}/_index.md`, indexDoc(list.length, `journal/${year}`, [["Entries, newest first", list.map(entryLine)]]));
    } else {
      const months = new Map<string, typeof entries>();
      for (const e of list) {
        const mo = e.path.split("/")[2];
        (months.get(mo) ?? months.set(mo, []).get(mo)!).push(e);
      }
      const monthLines = [...months.entries()].sort(([a], [b]) => cmp(b, a)).map(([mo, l]) => {
        out.set(`${dir}/${mo}/_index.md`, indexDoc(l.length, `journal/${year}/${mo}`, [["Entries, newest first", l.map(entryLine)]]));
        return `- ${link(`${dir}/${mo}/_index`, `${year}-${mo}`)} — ${plural(l.length, "entry", "entries")}`;
      });
      out.set(`${dir}/_index.md`, indexDoc(list.length, `journal/${year}`, [["Months", monthLines]]));
    }
    yearLines.push(`- ${link(`${dir}/_index`, year)} — ${plural(list.length, "entry", "entries")}`);
  }
  if (entries.length) out.set("journal/_index.md", indexDoc(entries.length, "journal", [["Years, newest first", yearLines]]));

  // todos/: the open ones (closed ones are counted, not listed)
  const todos = await vault.todos.all();
  const open = todos.filter((t) => t.meta.status === "open");
  if (todos.length) {
    const byDue = (a: (typeof open)[number], b: (typeof open)[number]) =>
      cmp(String(a.meta.due ?? "9999"), String(b.meta.due ?? "9999")) || cmp(String(a.meta.created), String(b.meta.created)) || cmp(a.path, b.path);
    const line = (t: (typeof open)[number]) => {
      const bits = [t.meta.due ? `due ${String(t.meta.due).slice(0, 16)}` : "", t.meta.priority ?? "", t.meta.repeat ? `repeats every ${t.meta.repeat}` : ""].filter(Boolean).join(", ");
      return `- ${link(noExt(t.path), t.meta.title)}${bits ? ` — ${bits}` : ""}`;
    };
    const section = (type: string) => open.filter((t) => t.meta.todo_type === type).sort(byDue).map(line);
    const closed = todos.length - open.length;
    out.set("todos/_index.md", indexDoc(open.length, `todos: ${plural(open.length, "open item")} (${closed.toLocaleString("en-US")} closed, not listed)`, [
      ["Tasks", section("task")], ["Questions for the owner", section("question")], ["Gaps in the story", section("gap")],
    ]));
  }

  // foods/
  const foods = await vault.foods.all();
  if (foods.length) {
    const rows = foods.map((f) => {
      const m = f.meta as Record<string, any>;
      const name = [m.brand, m.name].filter(Boolean).join(" ");
      const slug = path.posix.basename(f.path, ".md");
      const kcal = typeof m.nutrients?.calories === "number" ? `, ${m.nutrients.calories} kcal` : "";
      const serving = m.serving?.label ? `per ${m.serving.label}` : "";
      return { key: sortKey(name || slug), line: `- ${link(`foods/${slug}`, name || slug)} — ${[m.kind, serving].filter(Boolean).join(", ")}${kcal}` };
    }).sort((a, b) => cmp(a.key, b.key) || cmp(a.line, b.line));
    out.set("foods/_index.md", indexDoc(rows.length, "foods", [["Foods", rows.map((r) => r.line)]]));
  }

  // goals/
  const goals = vault.goals.list("all");
  if (goals.length) {
    const line = (g: (typeof goals)[number]) => `- ${link(noExt(g.path), g.meta.name)} — ${[g.meta.kind, g.meta.status, g.meta.started ? `since ${g.meta.started}` : ""].filter(Boolean).join(", ")}`;
    const active = goals.filter((g) => g.meta.status === "active").sort((a, b) => cmp(a.path, b.path)).map(line);
    const other = goals.filter((g) => g.meta.status !== "active").sort((a, b) => cmp(a.path, b.path)).map(line);
    out.set("goals/_index.md", indexDoc(goals.length, "goals", [["Active", active], ["Paused, achieved or dropped", other]]));
  }

  // The root: a map of the areas.
  const areas: string[] = [];
  const counts: Record<string, number> = { journal: entries.length, topics: topics.length, todos: todos.length, foods: foods.length, goals: goals.length };
  for (const area of Object.keys(AREA_PURPOSE)) {
    if (!existsSync(vault.p(area))) continue;
    const target = out.has(`${area}/_index.md`) ? `${area}/_index` : `${area}/AGENTS`;
    const n = counts[area];
    areas.push(`- ${link(target, area)} — ${AREA_PURPOSE[area]}${n ? ` (${n.toLocaleString("en-US")})` : ""}`);
  }
  out.set("_index.md", indexDoc(areas.length, "The vault", [["Areas", areas]]));
  return out;
}

// --- Guides --------------------------------------------------------------------------------

function guide(meta: Record<string, string>, body: string): string {
  const head = Object.entries(meta).map(([k, v]) => `${k}: ${v}`).join("\n");
  return `---\nkind: guide\n${head}\n---\n${GUIDE_MARK}\n\n${body.trim()}\n`;
}

const ROOT_GUIDE = guide({ holds: "area", spec: `"${SPEC}"` }, `
# This vault

One person's second brain, kept by llacer: a folder of plain markdown files, organized by
**time** (journal/) and by **subject** (topics/). It follows the Brain Vault specification
with the llacer profile (${SPEC}). Each area has its own AGENTS.md with the full format.

Start with \`_index.md\` (a map of the areas), then the area's \`_index.md\`.

## Areas
- \`journal/YYYY/MM/<stamp>_<slug>.md\`: what happened. One file per entry, filed by **when it
  happened** (\`occurred\`), not when it was written.
- \`topics/<type>/<slug>.md\`: lasting subjects. Types: people, orgs, pets, places, projects,
  ideas, hobbies, media, events (others may exist). people, orgs and pets are contact records.
- \`todos/YYYY/MM/\`: the To Do list (questions for the owner, tasks, gaps in the story).
- \`foods/\`, \`goals/\`, \`plans/\`, \`water/\`: health tracking.
- \`templates/\`: shapes for repeated entries. \`media/\`: kept meal photos. \`inbox/\`: a drop folder.

## Names and links
- Front matter is YAML 1.2. Dates and times are strings (\`occurred: 1997-03-04\`, \`at: 05:45\`):
  don't let a YAML 1.1 parser turn them into dates or numbers.
- A topic's **slug is unique across the whole vault**. Front matter names topics by bare slug
  (\`people: [sam-lee]\`); find the file with the glob \`topics/*/sam-lee.md\`. Body links are
  \`[[sam-lee]]\` or \`[[sam-lee|Sam]]\`.
- Tags are slugs; a tag can have parents, kept in \`.llacer/tags.yaml\`.
- Times are local with their UTC offset. \`occurred_precision\` says how exact a date is.

## Skip
- \`.llacer/\`: llacer's own state, including old versions and trashed copies that would
  duplicate real records in search results.
- \`private/\` and every \`*.age\` file: encrypted.
- \`_index.md\` files are generated lists, not records.

## Answering questions
- **What happened on a date or in a month?** Read \`journal/YYYY/_index.md\` (or the month's), then
  the entries. Long events have \`end:\`; dated facts inside entries are in \`events:\`.
- **Everything about a person or place?** Read \`topics/<type>/<slug>.md\`, then search
  \`journal/\` for the slug (\`people:\`, \`topics:\`, \`[[slug]]\`).
- **How are two people related?** \`relations:\` on their records: \`{kind, with}\` means *with* is
  this record's *kind* (\`{kind: parent, with: x}\`: x is their parent). Each is stored on one side.
- **Where was "home" in 2019?** Place records with \`roles: [{name: home, from, to}]\`.
- **What's on the list?** \`todos/_index.md\` lists the open items.

## Writing
- Re-read a file just before changing it, and keep every field you don't know.
- Write to a temporary file in the same folder whose name starts with a dot, then rename it over
  the real one.
- New entries and to-dos need a fresh ULID \`id\`, \`created\` and \`updated\` (local time with
  offset), and a file name that isn't taken (add \`-2\`, \`-3\`…).
- Before creating a topic, check its slug isn't used by **any** type (\`topics/*/<slug>.md\`).
- Tags and links are slugs. Leave \`.llacer/tags.yaml\` to llacer: a new tag on an entry is enough.
- Add to an entry at the end, before its \`<!-- llacer:generated -->\` block (never inside it),
  and set \`appended\`; rewrite earlier text only when the owner asks.
- Closing a repeating to-do must also create the next one.
- Never touch \`private_parts\`, \`<private id="…"/>\`, \`sealed\`, \`*.age\` files or \`.llacer/\`.
- Each folder's AGENTS.md has its fields.
`);

const TOPIC_GUIDES: Record<string, string> = {
  people: `Fields: name {given, middle, family…}, relationship (to the owner; "self" is the owner),
emails/phones/websites/handles [{value, label}], addresses, birthday (YYYY-MM-DD or --MM-DD),
dates [{label, date}], job_title (current only), gender (female|male), met, relations.
Each job is a \`works-at\` relation {with: <org slug>, title, from, to}.`,
  orgs: `Fields: company_type, industry, headquarters, size, ticker, founded, parent (org slug),
websites (labels website, jobs), emails/phones/addresses, relations. People who work here carry
a \`works-at\` relation to this slug.`,
  pets: `Fields: species, breed, birthday, vet and trainer (slugs), dates [{label, date}] (vaccinations…),
relations (\`pet-of\` the owner).`,
  places: `Fields: place_kind, address {street, city, state, postal, country}, coords {lat, lon},
precision, people, roles [{name, from, to, multi?}]. A role such as "home" is held by one place at
a time; "home" in an entry means the place holding that role on the entry's date.`,
  projects: `Fields: status (idea|active|paused|done|dropped), start, end. A project's own pages live in
\`topics/projects/<slug>/<page>.md\` (front matter: title, order). Work entries name it in \`project:\`.`,
};

function topicTypeGuide(type: string): string {
  return guide({ holds: "topic", naming: `"<slug>.md"`, unique: "vault", index: "folder" }, `
# topics/${type}

${TYPE_PURPOSE[type] ? TYPE_PURPOSE[type][0].toUpperCase() + TYPE_PURPOSE[type].slice(1) + "." : `Topics of type ${type}.`}
One file per subject. The file name is the slug, which is unique across **all** topic types.

## Fields
Every topic: id, kind: topic, type: ${type}, slug, title, summary (one line for the index),
aliases, tags, relations [{kind, with}], sources, created, updated.
${TOPIC_GUIDES[type] ?? ""}

The body holds public notes. \`<slug>.private.md.age\` beside a record is encrypted: leave it alone.
\`_index.md\` lists every record (or links to pages \`_index-<letter>.md\` when there are many).
`);
}

const AREA_GUIDES: Record<string, string> = {
  journal: guide({ holds: "journal", naming: `"<YYYY>/<MM>/<stamp>_<slug>.md"`, unique: "folder", index: "rollup" }, `
# journal

One file per entry, filed by **when it happened** (\`occurred\`). The stamp is that date without
colons (\`2026-10-04T143200-0500\`, or \`T000000\` for a date). The name never changes, even if
\`occurred\` is corrected later: read \`occurred\`, not the file name.

## Fields
id, kind: journal, title, occurred (date or timestamp), occurred_precision, end, created, updated,
type, tags, people (slugs), topics (every topic it's about), project, events (dated facts mentioned:
[{id, date, summary, people, place}]), written_at / itinerary (places), sources, author (me|agent),
confidence, confidence_pct (0-100: how sure research is), review_question (what the user is asked while
it's pending), review (pending|approved), intake / activity / weight / photos (health).

## Body
The entry in the owner's voice. Additions are appended as \`## Addendum <timestamp>\`. The block
between \`<!-- llacer:generated -->\` and \`<!-- /llacer:generated -->\` is rebuilt by llacer: never
write inside it. \`<private id="p1"/>\` is an encrypted passage: keep it exactly as it is.

## Indexes
\`journal/_index.md\` lists the years; \`journal/YYYY/_index.md\` lists that year's entries, newest
first (or its months, for a busy year).
`),
  topics: guide({ holds: "area", index: "folder" }, `
# topics

Lasting subjects, one folder per type: \`topics/<type>/<slug>.md\`. A slug is unique across all
types, so a link names a topic by slug alone. Each type folder has its own AGENTS.md and
_index.md. \`_index.md\` here lists the types.
`),
  todos: guide({ holds: "todo", naming: `"<YYYY>/<MM>/<stamp>_<slug>.md"`, unique: "folder", index: "rollup" }, `
# todos

The To Do list, filed by when each item was **created** (it never moves).

## Fields
id, kind: todo, todo_type (question|task|gap), status (open|done|dismissed), title, due, priority
(P0-P3), order, about_entries / about_events / about_topics, options, tags, repeat ("1 year"…),
answer, resolution, resolved, created, updated.

Closing an item appends \`## Resolved <timestamp>\` (or \`## Dismissed\`). Closing a repeating item
must also create the next occurrence. \`_index.md\` lists the open items.
`),
  foods: guide({ holds: "food", naming: `"<slug>.md"`, unique: "folder", index: "folder" }, `
# foods

The food library. The file name is the slug. Fields: name, brand, kind (branded|generic|composite|
supplement), serving {label, g?, ml?}, portions, nutrients (per serving; calories in kcal, others in
g, mg or µg by nutrient), components (composites), sources, nutrient_sources, version, revision.
Entries count servings, so don't change what a serving is: make a new food instead.
`),
  goals: guide({ holds: "goal", naming: `"<slug>.md"`, unique: "folder", index: "folder" }, `
# goals

Health goals. Fields: id (goal_…), slug, name, kind (weight|nutrient|exercise), status
(active|paused|achieved|dropped), started, ended, target (weight), schedule [{from, min?, max?}]
(nutrient, exercise), nutrient, exercise, derived_from, basis. The body is the owner's words.
`),
  plans: guide({ holds: "plan", naming: `"<slug>.md"`, unique: "folder", index: "none" }, `
# plans

Scheduled meals, supplements, medications and workouts. Fields: id (plan_…), slug, kind, name,
status, times [{at: "HH:MM", days?}], meal, dose, intake, activity, from, until. Medication plans
are encrypted (\`sealed\`): leave them alone. Check-offs are in \`log/<YYYY-MM>.json\`, keyed by
date, naming each plan by its id. Not indexed.
`),
  templates: guide({ holds: "template", naming: `"<slug>.md"`, unique: "folder", index: "none" }, `
# templates

Shapes for repeated entries. Front matter: name, type (the entry type it sets), project, panel.
The body is the template; {{date}}, {{time}} and {{project}} are filled in.
`),
  water: guide({ holds: "water-log", naming: `"<YYYY-MM>.json"`, index: "none" }, `
# water

Water drunk: one JSON file per month, \`{"YYYY-MM-DD": [{id, at, ml, entered?}]}\`, days sorted,
drinks sorted by time. Re-read just before writing; the whole file is rewritten.
`),
};

/** Every guide llacer can write: vault-relative path → content. */
export function buildGuides(vault: LocalVault): Map<string, string> {
  const out = new Map<string, string>([["AGENTS.md", ROOT_GUIDE], ["CLAUDE.md", `${GUIDE_MARK}\n@AGENTS.md\n`]]);
  for (const [area, text] of Object.entries(AREA_GUIDES)) if (existsSync(vault.p(area))) out.set(`${area}/AGENTS.md`, text);
  const types = new Set(vault.allTopics().map((t) => t.path.split("/")[1]));
  for (const type of types) out.set(`topics/${type}/AGENTS.md`, topicTypeGuide(type));
  return out;
}

// --- Writing ---------------------------------------------------------------------------------

/** Folders whose generated indexes llacer manages (and may remove when no longer needed). */
async function existingIndexes(vault: LocalVault): Promise<string[]> {
  const found: string[] = [];
  const look = async (dir: string, depth: number) => {
    let items;
    try { items = await readdir(vault.p(dir), { withFileTypes: true }); } catch { return; }
    for (const i of items) {
      const rel = dir ? `${dir}/${i.name}` : i.name;
      if (i.isFile() && /^_index(-[a-z0-9-]+)?\.md$/i.test(i.name)) found.push(rel);
      else if (i.isDirectory() && depth > 0 && !i.name.startsWith(".") && !["private", "media", "inbox"].includes(i.name)) await look(rel, depth - 1);
    }
  };
  await look("", 3);
  return found;
}

const generatedByLlacer = (text: string) => /^---\r?\n[\s\S]*?^generator: llacer$/m.test(text);

/**
 * Writes the vault's guides and indexes. Indexes are rewritten only when their content changed,
 * and stale ones llacer generated are removed. Guides are written when missing; with `refresh`,
 * also when they still carry llacer's marker and differ. A guide without the marker is someone's
 * own and is never touched.
 */
export async function writeGuides(vault: LocalVault, opts: { refresh?: boolean; indexes?: boolean; guides?: boolean } = {}): Promise<GuideResult> {
  const result: GuideResult = { written: [], removed: [], kept: [] };
  const read = (rel: string) => readFile(vault.p(rel), "utf8").catch(() => undefined);
  if (opts.guides !== false) {
    for (const [rel, text] of buildGuides(vault)) {
      const now = await read(rel);
      if (now === text) continue;
      if (now !== undefined && (!opts.refresh || !now.includes(GUIDE_MARK))) {
        if (!now.includes(GUIDE_MARK)) result.kept.push(rel);
        continue;
      }
      await atomicWrite(vault.p(rel), text);
      result.written.push(rel);
    }
  }
  if (opts.indexes !== false) {
    await vault.refresh();
    const wanted = await buildIndexes(vault);
    for (const [rel, text] of wanted) {
      const now = await read(rel);
      if (now === text) continue;
      if (now !== undefined && !generatedByLlacer(now)) { result.kept.push(rel); continue; }
      await atomicWrite(vault.p(rel), text);
      result.written.push(rel);
    }
    for (const rel of await existingIndexes(vault)) {
      if (wanted.has(rel)) continue;
      const now = await read(rel);
      if (now === undefined || !generatedByLlacer(now)) continue;
      await unlink(vault.p(rel)).catch(() => {});
      result.removed.push(rel);
    }
  }
  return result;
}

/** Removes every index llacer generated and every guide that still carries its marker. */
export async function removeGuides(vault: LocalVault): Promise<string[]> {
  const removed: string[] = [];
  const candidates = new Set([...(await existingIndexes(vault)), ...buildGuides(vault).keys()]);
  for (const rel of [...candidates].sort()) {
    const text = await readFile(vault.p(rel), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    if (!generatedByLlacer(text) && !text.includes(GUIDE_MARK)) continue;
    await unlink(vault.p(rel)).catch(() => {});
    removed.push(rel);
  }
  return removed;
}

/**
 * Keeps a vault's indexes current while a long-running llacer (the app's server) has it open,
 * when the vault's config turns it on (`agent_guides: true`). It looks once a minute and writes
 * only what changed.
 */
export class GuideKeeper {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private readonly vault: LocalVault;
  private readonly log: (msg: string) => void;
  constructor(vault: LocalVault, log: (msg: string) => void = () => {}) {
    this.vault = vault;
    this.log = log;
  }

  get enabled(): boolean {
    return this.vault.config.agent_guides === true;
  }

  start(everyMs = 60_000, firstMs = 5_000): void {
    if (this.timer) return;
    this.stopped = false;
    const tick = async () => {
      await this.run();
      if (this.stopped) return;
      this.timer = setTimeout(tick, everyMs);
      this.timer.unref();
    };
    this.timer = setTimeout(tick, firstMs);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One pass: guides that are missing, then indexes. Does nothing unless the vault turned it on. */
  async run(): Promise<GuideResult | null> {
    if (this.running) return null;
    this.running = true;
    try {
      await this.vault.reloadConfig().catch(() => {}); // `llacer guides on` may have changed it since
      if (!this.enabled) return null;
      const r = await writeGuides(this.vault);
      if (r.written.length || r.removed.length) this.log(`llacer: updated ${r.written.length + r.removed.length} guide/index file(s) in ${this.vault.root}`);
      return r;
    } catch (err: any) {
      this.log(`llacer: couldn't update the vault's indexes: ${err.message}`);
      return null;
    } finally {
      this.running = false;
    }
  }
}

