import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { contactKey, findVcards, maskIds, parseVcards, type Contact, type Prop } from "./contacts.ts";
import { relationKind, type Relation } from "./connections.ts";
import { localIso } from "./time.ts";
import { normName, slugify, toPosix, ulid, uniq } from "./util.ts";
import type { EntryEvent, Topic, TopicMeta } from "./types.ts";
import type { Research } from "./research.ts";
import type { Vault } from "./vault.ts";

/**
 * Imports an address book into the vault:
 * - every contact gets an encrypted card with everything the export holds;
 * - people and organizations get public topics with what links them to the journal
 *   (names, aliases, birthday, organization, labels, relationships);
 * - births, deaths and marriages become public timeline events; every other date
 *   becomes a private event.
 */

const SYSTEM_GROUPS = /^(mycontacts|starred|starred in android|other contacts|imported .*|device contacts.*|friends|family|coworkers)$/i;
const NAME_SUFFIX = new Set(["jr", "sr", "ii", "iii", "iv", "md", "phd", "dds", "esq", "dr", "mr", "mrs", "ms", "rev"]);
const PUBLIC_DATE_KINDS = new Set(["birth", "death", "marriage"]);

export interface ImportOptions {
  paths: string[];
  /** contact_ref → topic slug, to link a contact to an existing topic by hand ("new" forces a new topic). */
  links?: Record<string, string>;
  run_id?: string;
  dry_run?: boolean;
}

interface Group { key: string; ref: string; cards: Contact[]; files: Set<string>; merged: Contact }

/** Name without titles or suffixes, plus the suffixes (so "John Smith Jr." never matches "John Smith Sr."). */
function nameParts(name: string): { core: string; loose: string; suffixes: string[] } {
  const tokens = normName(name.replace(/\([^)]*\)|"[^"]*"/g, " ")).split(" ").filter(Boolean);
  const suffixes = tokens.filter((t) => NAME_SUFFIX.has(t));
  const core = tokens.filter((t) => !NAME_SUFFIX.has(t));
  return { core: core.join(" "), loose: core.length > 1 ? `${core[0]} ${core[core.length - 1]}` : core.join(" "), suffixes: suffixes.filter((s) => ["jr", "sr", "ii", "iii", "iv"].includes(s)).sort() };
}

function mergeContacts(cards: Contact[]): Contact {
  const first = <K extends keyof Contact>(k: K) => cards.map((c) => c[k]).find((v) => v !== undefined && v !== "") as Contact[K];
  const dedupe = <T>(items: T[]) => uniq(items.map((x) => JSON.stringify(x))).map((x) => JSON.parse(x) as T);
  return {
    uid: first("uid"),
    name: first("name"),
    nickname: first("nickname"),
    given: first("given"),
    family: first("family"),
    emails: uniq(cards.flatMap((c) => c.emails)),
    phones: Math.max(...cards.map((c) => c.phones)),
    org: first("org"),
    job_title: first("job_title"),
    birthday: cards.map((c) => c.birthday).filter(Boolean).sort((a, b) => b!.length - a!.length)[0], // prefer one with a year
    anniversary: first("anniversary"),
    dates: dedupe(cards.flatMap((c) => c.dates)),
    related: dedupe(cards.flatMap((c) => c.related)),
    places: uniq(cards.flatMap((c) => c.places)),
    note: cards.map((c) => c.note).filter(Boolean).sort((a, b) => b!.length - a!.length)[0],
    groups: uniq(cards.flatMap((c) => c.groups)),
    rev: first("rev"),
    props: cards.flatMap((c) => c.props),
    raw: uniq(cards.map((c) => c.raw)).join("\n"),
  };
}

/** A display name that is really an email address or phone number is no name: it must not become a public title. */
export function isRealName(name: string | undefined): name is string {
  if (!name?.trim()) return false;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(name)) return false;
  // A phone number ("555-555-0100 ext 12") has no letters besides an extension marker.
  return /\p{L}/u.test(name.replace(/\b(ext|x)\b/gi, ""));
}

const isOrg = (c: Contact) => !!c.org && !c.given && !c.family && (!c.name || normName(c.name) === normName(c.org));

/** All dated facts on a contact, classified for the timeline. */
function contactDates(c: Contact): { kind: string; label: string; date: string }[] {
  const out: { kind: string; label: string; date: string }[] = [];
  if (c.birthday) out.push({ kind: "birth", label: "birthday", date: c.birthday });
  if (c.anniversary) out.push({ kind: "marriage", label: "anniversary", date: c.anniversary });
  for (const d of c.dates) {
    const l = d.label.toLowerCase();
    const kind = /anniversary|married|wedding/.test(l) ? "marriage" : /divorc/.test(l) ? "divorce" : /death|died|passed/.test(l) ? "death"
      : /birth/.test(l) ? "birth" : /graduat/.test(l) ? "graduation" : "milestone";
    out.push({ kind, label: d.label, date: d.date });
  }
  return out;
}

// --- Card rendering (encrypted) ------------------------------------------------------------
const KNOWN = new Set(["BEGIN", "END", "VERSION", "PRODID", "X-ABLABEL"]);

function propLine(p: Prop, labels: Map<string, string>): string {
  const label = (p.group && labels.get(p.group)) || p.params.TYPE || "";
  const value = p.value.replace(/\\n/g, "\n  ").replace(/\\([,;:\\])/g, "$1");
  return `- **${p.name.toLowerCase()}**${label ? ` (${label.toLowerCase()})` : ""}: ${value}`;
}

function renderCard(g: Group, topic: string | undefined): string {
  const lines: string[] = [];
  lines.push(`# ${g.merged.name ?? g.merged.emails[0] ?? "Unnamed contact"}`, "");
  if (topic) lines.push(`Topic: [[${topic}]]`, "");
  for (const [i, card] of g.cards.entries()) {
    const labels = new Map<string, string>();
    for (const p of card.props) if (p.name === "X-ABLABEL" && p.group) labels.set(p.group, p.value.replace(/^_\$!<(.*)>!\$_$/, "$1"));
    if (g.cards.length > 1) lines.push(`## Card ${i + 1}`, "");
    for (const p of card.props) if (!KNOWN.has(p.name) && p.name !== "NOTE") lines.push(propLine(p, labels));
    const note = card.props.find((p) => p.name === "NOTE");
    if (note) lines.push("", "### Notes", "", note.value.replace(/\\n/g, "\n").replace(/\\([,;:\\])/g, "$1"));
    lines.push("");
  }
  lines.push("## Source", "", ...[...g.files].map((f) => `- ${toPosix(f)}`), "", "## Raw vCard", "", "```vcard", g.merged.raw, "```", "");
  return lines.join("\n");
}

// --- Import ---------------------------------------------------------------------------------
export async function importContacts(vault: Vault, research: Research, opts: ImportOptions) {
  await vault.refresh();
  const files = uniq((await Promise.all(opts.paths.filter((p) => existsSync(p)).map((p) => findVcards(p)))).flat());
  if (!files.length) {
    return { files, advice: "No vCard export found. Export from contacts.google.com (Export → vCard) or Google Takeout (Contacts), then list its folder under contacts.paths in .brain/research/sources.yaml." };
  }

  // 1. Every card, grouped by contact.
  const groups = new Map<string, Group>();
  for (const file of files) {
    for (const c of parseVcards(await readFile(file, "utf8"))) {
      const key = contactKey(c);
      const g = groups.get(key) ?? { key, ref: `contacts:${key}`, cards: [], files: new Set<string>(), merged: c };
      if (!g.cards.some((x) => x.raw === c.raw)) g.cards.push(c);
      g.files.add(file);
      groups.set(key, g);
    }
  }
  for (const g of groups.values()) g.merged = mergeContacts(g.cards);

  // 2. Match contacts to topics.
  const topics = new Map(vault.allTopics().map((t) => [t.meta.slug, t]));
  const original = new Set(topics.keys());
  const byRef = new Map<string, string>();
  const byName = new Map<string, Set<string>>();
  const indexName = (slug: string, name: string) => {
    for (const k of [`core:${nameParts(name).core}|${nameParts(name).suffixes}`, `loose:${nameParts(name).loose}|${nameParts(name).suffixes}`]) {
      if (!byName.has(k)) byName.set(k, new Set());
      byName.get(k)!.add(slug);
    }
  };
  for (const t of topics.values()) {
    for (const r of (t.meta.contact_refs ?? []) as string[]) byRef.set(r, t.meta.slug);
    if (t.meta.type === "people" || t.meta.type === "orgs") for (const n of [t.meta.title, ...(t.meta.aliases ?? [])]) indexName(t.meta.slug, n);
  }
  const lookup = (name: string): { slug?: string; via?: string } => {
    const p = nameParts(name);
    for (const [kind, v] of [["core", p.core], ["loose", p.loose]] as const) {
      const hits = byName.get(`${kind}:${v}|${p.suffixes}`);
      if (hits?.size === 1) return { slug: [...hits][0], via: kind === "core" ? "name" : "first and last name" };
      if (hits && hits.size > 1) return { via: `ambiguous: ${[...hits].join(", ")}` };
    }
    return {};
  };

  const plan = new Map<string, { slug?: string; type?: string; via: string; created: boolean }>();
  const claimed = new Map<string, string>(); // slug → first contact that claimed it in this import
  const ambiguous: { contact: string; contact_ref: string; candidates: string }[] = [];
  for (const g of [...groups.values()].sort((a, b) => (b.merged.groups.includes("starred") ? 1 : 0) - (a.merged.groups.includes("starred") ? 1 : 0))) {
    const c = g.merged;
    if (!isRealName(c.name)) { plan.set(g.key, { via: "no name: encrypted card only", created: false }); continue; }
    const type = isOrg(c) ? "orgs" : "people";
    const forced = opts.links?.[g.ref];
    let slug: string | undefined, via = "";
    if (forced && forced !== "new") { slug = forced; via = "link"; }
    else if (!forced && byRef.has(g.ref)) { slug = byRef.get(g.ref); via = "contact_ref"; }
    else if (!forced) {
      const hit = lookup(c.name);
      if (hit.slug && topics.get(hit.slug)?.meta.type === type) { slug = hit.slug; via = hit.via!; }
      else if (hit.via?.startsWith("ambiguous")) ambiguous.push({ contact: c.name, contact_ref: g.ref, candidates: hit.via.slice(11) });
    }
    let created = false;
    if (!slug) {
      const base = slugify(c.name, 80);
      slug = base;
      for (let n = 2; topics.has(slug) || claimed.has(slug); n++) slug = `${base}-${n}`;
      via = "new";
      created = true;
    }
    claimed.set(slug, g.key);
    plan.set(g.key, { slug, type, via, created });
    if (created) indexName(slug, c.name);
  }

  // 3. Build topic updates (people, orgs, groups, related people).
  const now = localIso();
  const pending = new Map<string, Topic>();
  const getTopic = (slug: string, type: string, title: string, summary: string): Topic => {
    const existing = pending.get(slug) ?? topics.get(slug);
    if (existing) {
      const copy = { ...existing, meta: { ...existing.meta } };
      pending.set(slug, copy);
      return copy;
    }
    const t: Topic = { meta: { id: ulid(), kind: "topic", type, slug, title, aliases: [], tags: [], created: now, updated: now } as TopicMeta, body: summary, path: `topics/${type}/${slug}.md` };
    pending.set(slug, t);
    topics.set(slug, t);
    return t;
  };
  const orgTopic = (name: string, summary: string): string => {
    const hit = lookup(name);
    if (hit.slug && topics.get(hit.slug)?.meta.type === "orgs") return hit.slug;
    let slug = slugify(name, 80);
    if (topics.get(slug) && topics.get(slug)!.meta.type !== "orgs") slug = `${slug}-org`;
    if (!topics.has(slug)) { getTopic(slug, "orgs", name, summary); indexName(slug, name); }
    return slug;
  };
  const addRelation = (t: Topic, r: Relation) => {
    const list: Relation[] = [...(t.meta.relations ?? [])];
    if (!list.some((x) => x.kind === r.kind && x.with === r.with)) list.push(r);
    else Object.assign(list.find((x) => x.kind === r.kind && x.with === r.with)!, r);
    t.meta.relations = list;
  };
  const birthdayConflicts: { slug: string; topic: string; contact: string }[] = [];

  for (const g of groups.values()) {
    const p = plan.get(g.key)!;
    if (!p.slug) continue;
    const c = g.merged;
    const labels = c.groups.filter((x) => !SYSTEM_GROUPS.test(x));
    const t = getTopic(p.slug, p.type!, c.name!, `In Google Contacts${labels.length ? ` (labels: ${labels.join(", ")})` : ""}.`);
    const m = t.meta;
    m.contact_refs = uniq([...(m.contact_refs ?? []), g.ref]);
    m.aliases = uniq([...(m.aliases ?? []), ...[c.name!, c.nickname, c.given && c.family ? `${c.given} ${c.family}` : undefined].filter((x): x is string => !!x && x !== m.title)]);
    if (c.groups.includes("starred")) m.starred = true;
    if (c.birthday) {
      if (m.birthday && m.birthday !== c.birthday && !(m.birthday.startsWith("--") && c.birthday.endsWith(m.birthday.slice(1)))) birthdayConflicts.push({ slug: p.slug, topic: m.birthday, contact: c.birthday });
      else m.birthday = c.birthday;
    }
    if (p.type === "people") {
      if (c.job_title) m.job_title = c.job_title;
      if (c.org) addRelation(t, { kind: "works-at", with: orgTopic(c.org, "Organization from Google Contacts."), title: c.job_title, source: g.ref });
      for (const label of labels) addRelation(t, { kind: "member-of", with: orgTopic(label, `Contact group "${label}" in Google Contacts.`), source: g.ref });
    }
  }

  // Relationships named on cards ("Spouse: Jane Doe").
  for (const g of groups.values()) {
    const p = plan.get(g.key)!;
    if (!p.slug) continue;
    for (const r of g.merged.related) {
      if (!isRealName(r.name) || /^[0-9a-f-]{20,}$/i.test(r.name)) continue;
      let other = lookup(r.name).slug;
      if (!other) {
        other = slugify(r.name, 80);
        for (let n = 2; topics.has(other) && topics.get(other)!.meta.type !== "people"; n++) other = `${slugify(r.name, 80)}-${n}`;
        if (!topics.has(other)) indexName(other, r.name);
        getTopic(other, "people", r.name, `Named as ${r.label} of [[${p.slug}]] in Google Contacts.`);
      }
      addRelation(pending.get(p.slug) ?? topics.get(p.slug)!, { kind: relationKind(r.label), with: other, label: r.label, source: g.ref });
    }
  }

  // 4. Dates → timeline. Births, deaths and marriages are public; the rest private.
  const publicEvents: Omit<EntryEvent, "id">[] = [];
  const privateEvents: Omit<EntryEvent, "id">[] = [];
  const dateRefs: string[] = [];
  let undatedYears = 0;
  for (const g of groups.values()) {
    const p = plan.get(g.key)!;
    const who = g.merged.name ?? "Unnamed contact";
    for (const d of contactDates(g.merged)) {
      if (d.date.startsWith("--")) { undatedYears++; continue; } // no year: kept on the topic and card only
      const hash = createHash("sha1").update(`${g.ref}|${d.kind}|${d.label}|${d.date}`).digest("hex").slice(0, 16);
      const ref = `date:${hash}`;
      if ((await research.seen("contacts-dates", [ref])).seen.length) continue;
      dateRefs.push(ref);
      const summary = d.kind === "birth" ? `${who} was born` : d.kind === "death" ? `${who} died` : d.kind === "marriage" ? `${who} married` : `${who}: ${d.label}`;
      const ev = { date: d.date, precision: "day" as const, kind: d.kind, people: p.slug ? [p.slug] : undefined, summary, source: { ref: g.ref }, confidence: "high" as const };
      (PUBLIC_DATE_KINDS.has(d.kind) && p.slug ? publicEvents : privateEvents).push(ev);
    }
  }

  // Dates written only in notes, for the agent to place (IDs masked).
  const DATE_IN_TEXT = /\b(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4})\b/i;
  const notesWithDates = [...groups.values()]
    .filter((g) => g.merged.note && DATE_IN_TEXT.test(g.merged.note))
    .map((g) => ({
      contact_ref: g.ref, topic: plan.get(g.key)!.slug, name: g.merged.name,
      lines: maskIds(g.merged.note!).split("\n").filter((l) => DATE_IN_TEXT.test(l) && !/\b(exp|expires|issue|issued)\b/i.test(l)).slice(0, 10),
    }))
    .filter((x) => x.lines.length);

  const summary = {
    files: files.length,
    contacts: groups.size,
    topics: {
      people_new: [...pending.values()].filter((t) => t.meta.type === "people" && !original.has(t.meta.slug)).length,
      orgs_new: [...pending.values()].filter((t) => t.meta.type === "orgs" && !original.has(t.meta.slug)).length,
      updated: [...pending.keys()].filter((k) => original.has(k)).length,
    },
    nameless_cards_only: [...plan.values()].filter((p) => !p.slug).length,
    timeline: { public_events: publicEvents.length, private_events: privateEvents.length, birthdays_without_year: undatedYears },
    matched_existing: [...groups.values()].filter((g) => plan.get(g.key)!.slug && !plan.get(g.key)!.created).map((g) => ({ contact: g.merged.name, contact_ref: g.ref, topic: plan.get(g.key)!.slug, via: plan.get(g.key)!.via })),
    ambiguous,
    // Several cards on one topic: usually duplicates of one person in the address book.
    merged: Object.entries(Object.groupBy([...groups.values()].filter((g) => plan.get(g.key)!.slug), (g) => plan.get(g.key)!.slug!))
      .filter(([, list]) => list!.length > 1)
      .map(([topic, list]) => ({ topic, contacts: list!.map((g) => g.merged.name) })),
    birthday_conflicts: birthdayConflicts,
  };
  if (opts.dry_run) return { dry_run: true, ...summary, notes_with_dates: notesWithDates.length };

  // 5. Write: topics, encrypted cards, timeline entries, ledger.
  for (const t of pending.values()) {
    t.meta.updated = now;
    await vault.saveTopic(t);
  }
  for (const g of groups.values()) {
    const slug = plan.get(g.key)!.slug;
    await vault.writeContactCard(
      { id: `contact:${g.key}`, kind: "contact", key: g.key, contact_ref: g.ref, topic: slug, title: g.merged.name ?? g.merged.emails[0] ?? "Unnamed contact", updated: now, sources: [...g.files].map((f) => ({ type: "contacts", ref: g.ref, title: toPosix(f) })) },
      renderCard(g, slug),
    );
  }
  const entries: Record<string, string> = {};
  const day = now.slice(0, 10);
  if (publicEvents.length) {
    entries.public = (await vault.createEntry({
      title: `Dates from Google Contacts (${day})`, body: "Births, deaths and marriages recorded in Google Contacts. Each event is filed at its own date.",
      type: "import", tags: ["contacts"], events: publicEvents, sources: [{ type: "contacts", ref: "contacts:import", title: "Google Contacts export" }],
      author: "agent", confidence: "high", review: "approved", research_run: opts.run_id,
    })).id;
  }
  if (privateEvents.length) {
    entries.private = (await vault.createEntry({
      title: `Private dates from Google Contacts (${day})`, body: "Other dates recorded in Google Contacts (anniversaries of other kinds, divorces, custom dates). Each event is filed at its own date.",
      type: "import", tags: ["contacts"], events: privateEvents, sources: [{ type: "contacts", ref: "contacts:import", title: "Google Contacts export" }],
      author: "agent", confidence: "high", review: "approved", research_run: opts.run_id,
    }, { private: true })).id;
  }
  if (opts.run_id) {
    await research.record(opts.run_id, "contacts-dates", dateRefs.map((ref) => ({ ref, outcome: "recorded" as const })));
    const { candidates } = await import("./contacts.ts").then((m) => m.scanContacts(vault, opts.paths));
    await research.record(opts.run_id, "contacts", candidates.map((c) => ({ ref: c.ref, outcome: "recorded" as const, note: plan.get(c.contact_ref.slice(9))?.slug })));
  }
  return { ...summary, entries, notes_with_dates: notesWithDates };
}
