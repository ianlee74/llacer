import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { contactKey, findVcards, maskIds, parseVcards, type Contact } from "./contacts.ts";
import { relationKind, type Relation } from "./connections.ts";
import { contactFields, mergeBase, mergeFields, type Conflict, type MergeBase } from "./contact-record.ts";
import { localIso } from "./time.ts";
import { atomicWrite, normName, slugify, toPosix, ulid, uniq } from "./util.ts";
import { CONTACT_TYPES, type ContactPrivatePatch, type Topic, type TopicMeta } from "./types.ts";
import type { Research } from "./research.ts";
import type { Vault } from "./vault.ts";

/**
 * Imports an address book into contact records: one topic note per person or
 * organization holding every field, merged field by field with what is already
 * there (edits by hand or by research win over the address book; disagreements
 * become To Do questions). The address book's notes go to the encrypted private
 * notes. Dates live on the record and show on the timeline from there.
 */

const SYSTEM_GROUPS = /^(mycontacts|starred|starred in android|other contacts|imported .*|device contacts.*|friends|family|coworkers)$/i;
const NAME_SUFFIX = new Set(["jr", "sr", "ii", "iii", "iv", "md", "phd", "dds", "esq", "dr", "mr", "mrs", "ms", "rev"]);

export interface ImportOptions {
  paths: string[];
  /** contact_ref → topic slug, to link a contact to an existing record by hand ("new" forces a new record). */
  links?: Record<string, string>;
  run_id?: string;
  dry_run?: boolean;
  /** Already-parsed contacts (e.g. from legacy contact cards) instead of reading `paths`. */
  contacts?: { contact: Contact; file: string }[];
}

interface Group { key: string; ref: string; cards: Contact[]; files: Set<string>; merged: Contact }

/** Fingerprints of each record's address-book values at the last import, by slug. */
type BaseFile = Record<string, MergeBase & { refs: string[]; imported: string }>;
const basePath = (vault: Vault) => vault.p(".brain", "contacts-base.json");

async function readBase(vault: Vault): Promise<BaseFile> {
  try { return JSON.parse(await readFile(basePath(vault), "utf8")); } catch { return {}; }
}

/** Name without titles or suffixes, plus the suffixes (so "John Smith Jr." never matches "John Smith Sr."). */
function nameParts(name: string): { core: string; loose: string; suffixes: string[] } {
  const tokens = normName(name.replace(/\([^)]*\)|"[^"]*"/g, " ")).split(" ").filter(Boolean);
  const suffixes = tokens.filter((t) => NAME_SUFFIX.has(t));
  const core = tokens.filter((t) => !NAME_SUFFIX.has(t));
  return { core: core.join(" "), loose: core.length > 1 ? `${core[0]} ${core[core.length - 1]}` : core.join(" "), suffixes: suffixes.filter((s) => ["jr", "sr", "ii", "iii", "iv"].includes(s)).sort() };
}

/** Several cards for one contact (or one record): lists are combined, single values come from the first card that has one. */
function mergeContacts(cards: Contact[]): Contact {
  const first = <K extends keyof Contact>(k: K) => cards.map((c) => c[k]).find((v) => v !== undefined && v !== "") as Contact[K];
  const dedupe = <T>(items: T[]) => uniq(items.map((x) => JSON.stringify(x))).map((x) => JSON.parse(x) as T);
  const byValue = <T extends { value: string }>(items: T[]) => items.filter((x, i) => items.findIndex((y) => y.value === x.value) === i);
  return {
    uid: first("uid"),
    name: first("name"),
    nickname: first("nickname"),
    prefix: first("prefix"),
    given: first("given"),
    middle: first("middle"),
    family: first("family"),
    suffix: first("suffix"),
    phonetic_given: first("phonetic_given"),
    phonetic_family: first("phonetic_family"),
    file_as: first("file_as"),
    gender: first("gender"),
    emails: byValue(cards.flatMap((c) => c.emails)),
    phones: byValue(cards.flatMap((c) => c.phones)),
    addresses: dedupe(cards.flatMap((c) => c.addresses)),
    websites: byValue(cards.flatMap((c) => c.websites)),
    handles: byValue(cards.flatMap((c) => c.handles)),
    custom: dedupe(cards.flatMap((c) => c.custom)),
    photo: first("photo"),
    org: first("org"),
    department: first("department"),
    job_title: first("job_title"),
    birthday: cards.map((c) => c.birthday).filter(Boolean).sort((a, b) => b!.length - a!.length)[0], // prefer one with a year
    anniversary: first("anniversary"),
    dates: dedupe(cards.flatMap((c) => c.dates)),
    related: dedupe(cards.flatMap((c) => c.related)),
    places: uniq(cards.flatMap((c) => c.places)),
    note: uniq(cards.map((c) => c.note).filter((n): n is string => !!n)).join("\n") || undefined,
    groups: uniq(cards.flatMap((c) => c.groups)),
    rev: first("rev"),
    props: cards.flatMap((c) => c.props),
    raw: uniq(cards.map((c) => c.raw)).join("\n"),
  };
}

/** A display name that is really an email address or phone number is no name: it must not become a title. */
export function isRealName(name: string | undefined): name is string {
  if (!name?.trim()) return false;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(name)) return false;
  // A phone number ("555-555-0100 ext 12") has no letters besides an extension marker.
  return /\p{L}/u.test(name.replace(/\b(ext|x)\b/gi, ""));
}

const isOrg = (c: Contact) => !!c.org && !c.given && !c.family && (!c.name || normName(c.name) === normName(c.org));

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

// --- Import ---------------------------------------------------------------------------------
export async function importContacts(vault: Vault, research: Research, opts: ImportOptions) {
  await vault.refresh();
  const files = opts.contacts ? uniq(opts.contacts.map((c) => c.file)) : uniq((await Promise.all(opts.paths.filter((p) => existsSync(p)).map((p) => findVcards(p)))).flat());
  if (!files.length) {
    return { files, advice: "No vCard export found. Export from contacts.google.com (Export → vCard) or Google Takeout (Contacts), then list its folder under contacts.paths in .brain/research/sources.yaml." };
  }

  // 1. Every card, grouped by contact.
  const groups = new Map<string, Group>();
  const parsed = opts.contacts ?? (await Promise.all(files.map(async (file) => parseVcards(await readFile(file, "utf8")).map((contact) => ({ contact, file }))))).flat();
  for (const { contact: c, file } of parsed) {
    const key = contactKey(c);
    const g = groups.get(key) ?? { key, ref: `contacts:${key}`, cards: [], files: new Set<string>(), merged: c };
    if (!g.cards.some((x) => x.raw === c.raw)) g.cards.push(c);
    g.files.add(file);
    groups.set(key, g);
  }
  for (const g of groups.values()) g.merged = mergeContacts(g.cards);

  // 2. Match contacts to records.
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
    if (!CONTACT_TYPES.includes(t.meta.type)) continue;
    for (const s of (t.meta.sources ?? []) as { type: string; ref: string }[]) if (s.type === "contacts") byRef.set(s.ref, t.meta.slug);
    for (const r of (t.meta.contact_refs ?? []) as string[]) byRef.set(r, t.meta.slug); // legacy link to a contact card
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

  const plan = new Map<string, { slug: string; type: string; title: string; via: string; created: boolean }>();
  const claimed = new Set<string>(); // slugs created in this import
  const ambiguous: { contact: string; contact_ref: string; candidates: string }[] = [];
  for (const g of [...groups.values()].sort((a, b) => (b.merged.groups.includes("starred") ? 1 : 0) - (a.merged.groups.includes("starred") ? 1 : 0))) {
    const c = g.merged;
    // A company card often has only ORG: the organization is its name.
    const name = isRealName(c.name) ? c.name : isRealName(c.org) ? c.org : undefined;
    const type = isOrg(c) ? "orgs" : "people";
    const forced = opts.links?.[g.ref];
    let slug: string | undefined, via = "";
    if (forced && forced !== "new") { slug = forced; via = "link"; }
    else if (!forced && byRef.has(g.ref)) { slug = byRef.get(g.ref); via = "contact_ref"; }
    else if (!forced && name) {
      const hit = lookup(name);
      if (hit.slug && topics.get(hit.slug)?.meta.type === type) { slug = hit.slug; via = hit.via!; }
      else if (hit.via?.startsWith("ambiguous")) ambiguous.push({ contact: name, contact_ref: g.ref, candidates: hit.via.slice(11) });
    }
    // No name: a record titled by its email or phone, kept out of name matching.
    const title = name ?? c.emails[0]?.value ?? c.phones[0]?.value ?? "Unnamed contact";
    let created = false;
    if (!slug) {
      const base = name ? slugify(name, 80) : `contact-${slugify(g.key, 70)}`;
      slug = base;
      for (let n = 2; topics.has(slug) || claimed.has(slug); n++) slug = `${base}-${n}`;
      via = "new";
      created = true;
      claimed.add(slug);
      if (name) indexName(slug, name);
    }
    plan.set(g.key, { slug, type: topics.get(slug)?.meta.type ?? type, title, via, created });
  }

  // Cards for one record merge into one view of what the address book says about it.
  const bySlug = new Map<string, Group[]>();
  for (const g of groups.values()) {
    const slug = plan.get(g.key)!.slug;
    bySlug.set(slug, [...(bySlug.get(slug) ?? []), g]);
  }

  // 3. Build record updates.
  const now = localIso();
  const base = await readBase(vault);
  const nextBase: BaseFile = { ...base };
  const pending = new Map<string, Topic>();
  const getTopic = (slug: string, type: string, title: string, summary: string): Topic => {
    const existing = pending.get(slug) ?? topics.get(slug);
    if (existing) {
      if (pending.has(slug)) return existing;
      const copy = { ...existing, meta: structuredClone(existing.meta) };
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
  // Relations the address book supplies this time, by record; older address-book relations not in it are dropped.
  const fresh = new Map<string, Set<string>>();
  const addRelation = (t: Topic, r: Relation) => {
    const list: Relation[] = [...(t.meta.relations ?? [])];
    const same = list.find((x) => x.kind === r.kind && x.with === r.with);
    if (!same) list.push(r);
    else if (!same.source || same.source.startsWith("contacts:")) Object.assign(same, r);
    t.meta.relations = list;
    if (!fresh.has(t.meta.slug)) fresh.set(t.meta.slug, new Set());
    fresh.get(t.meta.slug)!.add(`${r.kind}|${r.with}`);
  };
  const conflicts: (Conflict & { topic: string; title: string })[] = [];
  const privatePatches: ContactPrivatePatch[] = [];

  for (const [slug, gs] of bySlug) {
    const p = plan.get(gs[0].key)!;
    const c = mergeContacts(gs.flatMap((g) => g.cards));
    const refs = gs.map((g) => g.ref);
    const labels = c.groups.filter((x) => !SYSTEM_GROUPS.test(x));
    const t = getTopic(slug, p.type, p.title, `In Google Contacts${labels.length ? ` (labels: ${labels.join(", ")})` : ""}.`);
    const m = t.meta;
    const sources = [...(m.sources ?? [])] as { type: string; ref: string; title?: string }[];
    for (const ref of refs) if (!sources.some((s) => s.ref === ref)) sources.push({ type: "contacts", ref, title: "Google Contacts" });
    m.sources = sources;
    delete m.contact_refs;
    if (isRealName(c.name)) {
      m.aliases = uniq([...(m.aliases ?? []), ...[c.name, c.nickname, c.given && c.family ? `${c.given} ${c.family}` : undefined].filter((x): x is string => !!x && x !== m.title)]);
    }
    const theirs = contactFields(c);
    for (const x of mergeFields(m, theirs, base[slug])) conflicts.push({ ...x, topic: slug, title: m.title });
    nextBase[slug] = { ...mergeBase(theirs), refs, imported: now };
    if (c.note) privatePatches.push({ topic: slug, google_note: c.note, google_note_label: `From Google Contacts (${now.slice(0, 10)})` });
    if (p.type === "people") {
      if (c.org) addRelation(t, { kind: "works-at", with: orgTopic(c.org, "Organization from Google Contacts."), title: c.job_title, source: refs[0] });
      for (const label of labels) addRelation(t, { kind: "member-of", with: orgTopic(label, `Contact group "${label}" in Google Contacts.`), source: refs[0] });
    }
    // Relationships named on cards ("Spouse: Jane Doe").
    for (const r of c.related) {
      if (!isRealName(r.name) || /^[0-9a-f-]{20,}$/i.test(r.name)) continue;
      let other = lookup(r.name).slug;
      if (!other) {
        other = slugify(r.name, 80);
        for (let n = 2; topics.has(other) && topics.get(other)!.meta.type !== "people"; n++) other = `${slugify(r.name, 80)}-${n}`;
        if (!topics.has(other)) indexName(other, r.name);
        getTopic(other, "people", r.name, `Named as ${r.label} of [[${slug}]] in Google Contacts.`);
      }
      addRelation(t, { kind: relationKind(r.label), with: other, label: r.label, source: refs[0] });
    }
    // Relations from an earlier import that the address book no longer has.
    const keep = fresh.get(slug) ?? new Set<string>();
    const rels = ((m.relations ?? []) as Relation[]).filter((r) => !r.source || !refs.includes(r.source) || keep.has(`${r.kind}|${r.with}`));
    if (rels.length) m.relations = rels;
    else delete m.relations;
  }

  // Dates written only in notes, for the agent to place (IDs masked).
  const DATE_IN_TEXT = /\b(\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2}|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4})\b/i;
  const notesWithDates = [...bySlug].map(([slug, gs]) => ({ slug, note: mergeContacts(gs.flatMap((g) => g.cards)).note }))
    .filter((x) => x.note && DATE_IN_TEXT.test(x.note))
    .map((x) => ({
      topic: x.slug,
      lines: maskIds(x.note!).split("\n").filter((l) => DATE_IN_TEXT.test(l) && !/\b(exp|expires|issue|issued)\b/i.test(l)).slice(0, 10),
    }))
    .filter((x) => x.lines.length);

  const summary = {
    files: files.length,
    contacts: groups.size,
    records: {
      new: [...pending.values()].filter((t) => CONTACT_TYPES.includes(t.meta.type) && !original.has(t.meta.slug)).length,
      orgs_new: [...pending.values()].filter((t) => t.meta.type === "orgs" && !original.has(t.meta.slug)).length,
      updated: [...pending.keys()].filter((k) => original.has(k)).length,
    },
    matched_existing: [...groups.values()].filter((g) => !plan.get(g.key)!.created).map((g) => ({ contact: g.merged.name, contact_ref: g.ref, topic: plan.get(g.key)!.slug, via: plan.get(g.key)!.via })),
    ambiguous,
    // Several cards on one record: usually duplicates of one person in the address book.
    merged: [...bySlug].filter(([, gs]) => gs.length > 1).map(([topic, gs]) => ({ topic, contacts: gs.map((g) => g.merged.name) })),
    conflicts: conflicts.map(({ topic, field, ours, theirs }) => ({ topic, field, kept: ours, address_book: theirs })),
    private_notes: privatePatches.length,
  };
  if (opts.dry_run) return { dry_run: true, ...summary, notes_with_dates: notesWithDates.length };

  // 4. Write: records, base, private notes, conflict questions, ledger.
  for (const t of pending.values()) {
    t.meta.updated = now;
    await vault.saveTopic(t);
  }
  await atomicWrite(basePath(vault), JSON.stringify(nextBase, null, 1));
  const privateWrites = { sidecar: 0, pending: 0 };
  for (const patch of privatePatches) privateWrites[(await vault.updateContactPrivate(patch)).written]++;
  for (const x of conflicts) {
    await vault.todos.add({
      todo_type: "question",
      title: `Google Contacts has a different ${x.field.replace("_", " ")} for ${x.title}. Which is right?`,
      details: `The record has \`${show(x.ours)}\`; Google Contacts has \`${show(x.theirs)}\`. The record's value was kept. Update [[${x.topic}]] (upsert_topic) or Google Contacts so they agree.`,
      about_topics: [x.topic],
      options: [show(x.ours), show(x.theirs)],
      tags: ["contacts"],
    });
  }
  if (opts.run_id && !opts.contacts) {
    const { candidates } = await import("./contacts.ts").then((m) => m.scanContacts(vault, opts.paths));
    await research.record(opts.run_id, "contacts", candidates.map((c) => ({ ref: c.ref, outcome: "recorded" as const, note: plan.get(c.contact_ref.slice(9))?.slug })));
  }
  return { ...summary, private_notes: privateWrites, notes_with_dates: notesWithDates };
}

/**
 * One-time move from legacy contact cards (private/contacts, one encrypted file per
 * address-book contact) to contact records. Needs unlock. Each card's raw vCard is
 * imported like an export, merging into the record it was linked to; then the cards
 * and the old "Dates from Google Contacts" entries (now dates on the records) go to
 * .brain/trash.
 */
export async function migrateContactCards(vault: Vault, research: Research, opts: { dry_run?: boolean } = {}) {
  vault.session.key(); // throws a helpful error while locked
  await vault.refresh();
  const cards = vault.legacyContactCards();
  const contacts: { contact: Contact; file: string }[] = [];
  const links: Record<string, string> = {};
  const unreadable: string[] = [];
  for (const card of cards) {
    const raw = /```vcard\r?\n([\s\S]*?)\r?\n```/.exec(card.body)?.[1];
    const parsed = raw ? parseVcards(raw) : [];
    if (!parsed.length) { unreadable.push(card.path); continue; }
    for (const contact of parsed) contacts.push({ contact, file: card.meta.sources?.[0]?.title ?? card.path });
    if (card.meta.topic && vault.getTopic(card.meta.topic)) links[card.meta.contact_ref] = card.meta.topic;
  }
  const dateEntries = vault.allEntries()
    .filter((e) => e.meta.type === "import" && (e.meta.sources ?? []).some((s) => s.ref === "contacts:import"))
    .map((e) => ({ id: e.meta.id, title: e.meta.title, private: !!e.meta.private }));
  if (!contacts.length) return { legacy_cards: cards.length, unreadable, advice: cards.length ? "No card held a raw vCard; nothing to migrate." : "No legacy contact cards: nothing to migrate." };
  const res: any = await importContacts(vault, research, { paths: [], contacts, links, dry_run: opts.dry_run });
  if (opts.dry_run) return { ...res, legacy_cards: cards.length, unreadable, date_entries_to_trash: dateEntries };
  for (const e of dateEntries) await vault.trashEntry(e.id);
  const trashed = unreadable.length ? 0 : await vault.trashLegacyContactCards();
  return {
    ...res, legacy_cards: cards.length, unreadable, cards_trashed: trashed, date_entries_trashed: dateEntries.length,
    note: unreadable.length ? "Some cards had no raw vCard, so no card was moved to the trash. Check `unreadable`." : undefined,
  };
}
