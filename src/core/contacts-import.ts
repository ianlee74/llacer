import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { contactKey, findVcards, maskIds, parseVcards, type Contact } from "./contacts.ts";
import { relationKind, type Relation } from "./connections.ts";
import { contactFields, mergeBase, mergeFields, type Conflict, type MergeBase } from "./contact-record.ts";
import { classifyContact, classifyLabel, classifyOrganization, isRealName, readContactsMap, updateContactsMap, type ContactsMap } from "./contacts-classify.ts";
import { localIso } from "./time.ts";
import { atomicWrite, normName, safeSlug, slugify, toPosix, ulid, uniq } from "./util.ts";
import { CONTACT_TYPES, type ContactPrivatePatch, type Topic, type TopicMeta } from "./types.ts";
import type { Research } from "./research.ts";
import type { LocalVault } from "./vault.ts";

/**
 * Imports an address book into contact records: one topic note per person or
 * organization holding every field, merged field by field with what is already
 * there (edits by hand or by research win over the address book; disagreements
 * become To Do questions). The address book's notes go to the encrypted private
 * notes. Dates live on the record and show on the timeline from there.
 *
 * Not everything becomes a person or an organization (contacts-classify.ts): labels for a kind
 * of person (Developers) and organization values that are trades (Plumber) become tags, alert
 * senders become orgs, nameless contacts are skipped, and unclear labels become questions.
 * Cleanups survive the next import: a relation or tag the import added and the user removed,
 * and a record or organization the import created and the user deleted, stay gone.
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
  /** Answers saved to contacts-map.yaml before importing (a dry run only tries them). */
  classify?: Partial<ContactsMap>;
  /**
   * For an older or secondary address book: records that already exist only gain values
   * (empty fields filled, new list values, relations and tags added); nothing on them is
   * replaced or removed, and the merge base of the main address book is left as it was.
   */
  append_only?: boolean;
  /** What the address book is called, in summaries, source titles, private notes and to-dos. Default: Google Contacts. */
  book?: string;
}

interface Group { key: string; ref: string; cards: Contact[]; files: Set<string>; merged: Contact }

/**
 * Fingerprints of each record's address-book values at the last import, by slug, plus the
 * relations ("kind|with") and tags the address book offered then: one of those missing from the
 * record now was removed by hand, and isn't added back.
 */
type BaseFile = Record<string, MergeBase & { refs: string[]; imported: string; relations?: string[]; tags?: string[] }>;
const basePath = (vault: LocalVault) => vault.p(".llacer", "contacts-base.json");
/** Organizations the import created (from labels and organization values), so a deleted one stays deleted. */
const orgsPath = (vault: LocalVault) => vault.p(".llacer", "contacts-orgs.json");

async function readJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return undefined; }
}
const readBase = async (vault: LocalVault): Promise<BaseFile> => (await readJson<BaseFile>(basePath(vault))) ?? {};

/** Summaries the import gives the organizations it creates. */
const LABEL_SUMMARY = (label: string, book: string) => `Contact group "${label}" in ${book}.`;
const ORG_SUMMARY = (book: string) => `Organization from ${book}.`;
/** Whichever address book it came from ("Google Contacts"). */
const importedOrg = (t: Topic) => t.meta.type === "orgs" && (t.body.startsWith('Contact group "') || /^Organization from \w+ contacts\./i.test(t.body));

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

export { isRealName };

const isOrg = (c: Contact) => !!c.org && !c.given && !c.family && (!c.name || normName(c.name) === normName(c.org));

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

// --- Import ---------------------------------------------------------------------------------
export async function importContacts(vault: LocalVault, research: Research, opts: ImportOptions) {
  await vault.refresh();
  const book = opts.book ?? "Google Contacts";
  const files = opts.contacts ? uniq(opts.contacts.map((c) => c.file)) : uniq((await Promise.all(opts.paths.filter((p) => existsSync(p)).map((p) => findVcards(p)))).flat());
  if (!files.length) {
    return { files, advice: "No vCard export found. Export from contacts.google.com (Export → vCard) or Google Takeout (Contacts), then list its folder under contacts.paths in .llacer/research/sources.yaml." };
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

  // The user's answers about what labels, organization values and contacts are.
  const map = opts.classify && !opts.dry_run ? await updateContactsMap(vault, opts.classify) : await readContactsMap(vault);
  if (opts.classify && opts.dry_run) for (const k of ["labels", "organizations", "contacts"] as const) Object.assign(map[k], opts.classify[k] ?? {});
  const redirects = await vault.topicRedirects();
  const trashed = (slug: string) => existsSync(vault.p(".llacer", "trash", "topics", `${slug}.md`));
  const base = await readBase(vault);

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

  // Records an earlier import wrote, by contact_ref: one that is gone now was deleted (or merged).
  const importedRef = new Map<string, string>();
  for (const [slug, b] of Object.entries(base)) for (const ref of b.refs ?? []) importedRef.set(ref, slug);

  const plan = new Map<string, { slug: string; type: string; title: string; via: string; created: boolean }>();
  const claimed = new Set<string>(); // slugs created in this import
  const ambiguous: { contact: string; contact_ref: string; candidates: string }[] = [];
  const skipped: { contact: string; contact_ref: string; reason: string; record?: string }[] = [];
  const reclassify: { topic: string; type: string; suggested: string; reason: string }[] = [];
  for (const g of [...groups.values()].sort((a, b) => (b.merged.groups.includes("starred") ? 1 : 0) - (a.merged.groups.includes("starred") ? 1 : 0))) {
    const c = g.merged;
    // A company card often has only ORG: the organization is its name.
    const name = isRealName(c.name) ? c.name : isRealName(c.org) ? c.org : undefined;
    const kind = classifyContact(c, g.ref, map, isOrg(c));
    const shown = name ?? c.emails[0]?.value ?? c.phones[0]?.value ?? g.ref;
    const forced = opts.links?.[g.ref];
    if (kind.kind === "skip" && !forced) {
      skipped.push({ contact: shown, contact_ref: g.ref, reason: kind.reason!, record: byRef.get(g.ref) });
      continue;
    }
    const type = kind.kind === "orgs" ? "orgs" : "people";
    let slug: string | undefined, via = "";
    const gone = !forced && !byRef.has(g.ref) ? importedRef.get(g.ref) : undefined;
    if (gone && !topics.has(gone)) {
      const to = redirects[gone];
      if (to && topics.has(to)) { slug = to; via = "merged"; }
      else { skipped.push({ contact: shown, contact_ref: g.ref, reason: `its record "${gone}" was deleted` }); continue; }
    }
    if (slug) { /* followed a merge */ }
    else if (forced && forced !== "new") { slug = forced; via = "link"; }
    else if (!forced && byRef.has(g.ref)) { slug = byRef.get(g.ref); via = "contact_ref"; }
    else if (!forced && name) {
      const hit = lookup(name);
      // A sender now read as an org may already have a people record: that's the one (flagged below).
      const hitType = hit.slug ? topics.get(hit.slug)?.meta.type : undefined;
      if (hit.slug && (hitType === type || (kind.reason && type === "orgs" && hitType === "people"))) { slug = hit.slug; via = hit.via!; }
      else if (hit.via?.startsWith("ambiguous")) ambiguous.push({ contact: name, contact_ref: g.ref, candidates: hit.via.slice(11) });
    }
    // No name: a record titled by its email or phone, kept out of name matching.
    const title = name ?? c.emails[0]?.value ?? c.phones[0]?.value ?? "Unnamed contact";
    let created = false;
    if (!slug) {
      const base = name ? safeSlug(slugify(name, 80)) : `contact-${slugify(g.key, 70)}`;
      slug = base;
      for (let n = 2; topics.has(slug) || claimed.has(slug); n++) slug = `${base}-${n}`;
      via = "new";
      created = true;
      claimed.add(slug);
      if (name) indexName(slug, name);
    }
    const has = topics.get(slug)?.meta.type ?? type;
    if (has !== type && has === "people") reclassify.push({ topic: slug, type: has, suggested: type, reason: kind.reason ?? "an organization card" });
    plan.set(g.key, { slug, type: has, title, via, created });
  }

  // Cards for one record merge into one view of what the address book says about it.
  const bySlug = new Map<string, Group[]>();
  for (const g of groups.values()) {
    if (!plan.has(g.key)) continue;
    const slug = plan.get(g.key)!.slug;
    bySlug.set(slug, [...(bySlug.get(slug) ?? []), g]);
  }

  // 3. Build record updates.
  const now = localIso();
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
  const createdOrgs: Record<string, string> = (await readJson<Record<string, string>>(orgsPath(vault))) ?? {};
  const suppressed = { relations: [] as string[], tags: [] as string[], orgs: [] as string[] };
  /** The org topic for a name; undefined when the import made it before and the user deleted it. */
  const orgTopic = (name: string, summary: string): string | undefined => {
    const hit = lookup(name);
    if (hit.slug && topics.get(hit.slug)?.meta.type === "orgs") return hit.slug;
    let slug = safeSlug(slugify(name, 80));
    if (topics.get(slug) && topics.get(slug)!.meta.type !== "orgs") slug = `${slug}-org`;
    if (!topics.has(slug)) {
      const to = redirects[slug];
      if (to && topics.has(to)) return to;
      if (createdOrgs[slug] || trashed(slug)) {
        if (!suppressed.orgs.includes(slug)) suppressed.orgs.push(slug);
        return undefined;
      }
      getTopic(slug, "orgs", name, summary);
      indexName(slug, name);
      createdOrgs[slug] = name;
    }
    return slug;
  };
  // Relations the address book supplies this time, by record; older address-book relations not in it are dropped.
  const fresh = new Map<string, Set<string>>();
  const offered = new Map<string, { relations: Set<string>; tags: Set<string> }>();
  const offer = (slug: string) => {
    if (!offered.has(slug)) offered.set(slug, { relations: new Set(), tags: new Set() });
    return offered.get(slug)!;
  };
  const addRelation = (t: Topic, r: Relation) => {
    const key = `${r.kind}|${r.with}`;
    offer(t.meta.slug).relations.add(key);
    // Offered last time but missing from the record now: the user removed it.
    const before = (topics.get(t.meta.slug)?.meta.relations ?? []) as Relation[];
    if (original.has(t.meta.slug) && base[t.meta.slug]?.relations?.includes(key) && !before.some((x) => `${x.kind}|${x.with}` === key)) {
      suppressed.relations.push(`${t.meta.slug} ${r.kind} ${r.with}`);
      return;
    }
    const list: Relation[] = [...(t.meta.relations ?? [])];
    const same = list.find((x) => x.kind === r.kind && x.with === r.with);
    if (!same) list.push(r);
    else if (!opts.append_only && (!same.source || same.source.startsWith("contacts:"))) Object.assign(same, r);
    t.meta.relations = list;
    if (!fresh.has(t.meta.slug)) fresh.set(t.meta.slug, new Set());
    fresh.get(t.meta.slug)!.add(key);
  };
  const newTags = new Set<string>();
  const addTag = (t: Topic, tag: string) => {
    offer(t.meta.slug).tags.add(tag);
    const before = topics.get(t.meta.slug)?.meta.tags ?? [];
    if (original.has(t.meta.slug) && base[t.meta.slug]?.tags?.includes(tag) && !before.includes(tag)) {
      suppressed.tags.push(`${t.meta.slug} ${tag}`);
      return;
    }
    if (!(t.meta.tags ?? []).includes(tag)) t.meta.tags = [...(t.meta.tags ?? []), tag];
    newTags.add(tag);
  };
  // Labels that may or may not be organizations: asked about, members not linked meanwhile.
  const askLabels = new Map<string, string[]>();
  const labelKinds = { orgs: new Set<string>(), tags: new Set<string>(), ignored: new Set<string>() };
  const conflicts: (Conflict & { topic: string; title: string })[] = [];
  const privatePatches: ContactPrivatePatch[] = [];

  for (const [slug, gs] of bySlug) {
    const p = plan.get(gs[0].key)!;
    const c = mergeContacts(gs.flatMap((g) => g.cards));
    const refs = gs.map((g) => g.ref);
    const labels = c.groups.filter((x) => !SYSTEM_GROUPS.test(x));
    const t = getTopic(slug, p.type, p.title, `In ${book}${labels.length ? ` (labels: ${labels.join(", ")})` : ""}.`);
    const m = t.meta;
    const sources = [...(m.sources ?? [])] as { type: string; ref: string; title?: string }[];
    for (const ref of refs) if (!sources.some((s) => s.ref === ref)) sources.push({ type: "contacts", ref, title: book });
    m.sources = sources;
    delete m.contact_refs;
    if (isRealName(c.name)) {
      m.aliases = uniq([...(m.aliases ?? []), ...[c.name, c.nickname, c.given && c.family ? `${c.given} ${c.family}` : undefined].filter((x): x is string => !!x && x !== m.title)]);
    }
    const theirs = contactFields(c);
    // Only people and pets have a gender; on anything else it's a sign the record is misfiled.
    if ((p.type !== "people" && p.type !== "pets") || reclassify.some((x) => x.topic === slug)) delete theirs.gender;
    const appendOnly = !!opts.append_only && original.has(slug);
    for (const x of mergeFields(m, theirs, base[slug], appendOnly)) conflicts.push({ ...x, topic: slug, title: m.title });
    nextBase[slug] = appendOnly && base[slug]
      ? { ...base[slug], refs: uniq([...(base[slug].refs ?? []), ...refs]) }
      : { ...mergeBase(theirs), refs, imported: now };
    if (c.note) privatePatches.push({ topic: slug, google_note: c.note, google_note_label: `From ${book} (${now.slice(0, 10)})` });
    if (p.type === "people" && !reclassify.some((x) => x.topic === slug)) {
      if (c.org) {
        // A trade or role in the organization field ("Plumber") is a tag, not a company.
        const k = classifyOrganization(c.org, map);
        if (k.as === "tag") addTag(t, k.tag);
        const org = k.as === "org" ? orgTopic(c.org, ORG_SUMMARY(book)) : undefined;
        if (org) addRelation(t, { kind: "works-at", with: org, title: c.job_title, source: refs[0] });
      }
      for (const label of labels) {
        const existingOrg = topics.get(lookup(label).slug ?? safeSlug(slugify(label, 80)))?.meta.type === "orgs";
        const k = classifyLabel(label, map, existingOrg);
        if (k.as === "ask") { askLabels.set(label, [...(askLabels.get(label) ?? []), slug]); continue; }
        if (k.as === "ignore") { labelKinds.ignored.add(label); continue; }
        if (k.as === "tag") { labelKinds.tags.add(label); addTag(t, k.tag); continue; }
        labelKinds.orgs.add(label);
        const org = orgTopic(label, LABEL_SUMMARY(label, book));
        if (org) addRelation(t, { kind: "member-of", with: org, source: refs[0] });
      }
    }
    // Relationships named on cards ("Spouse: Jane Doe").
    for (const r of c.related) {
      if (!isRealName(r.name) || /^[0-9a-f-]{20,}$/i.test(r.name)) continue;
      let other = lookup(r.name).slug;
      if (!other) {
        other = safeSlug(slugify(r.name, 80));
        for (let n = 2; topics.has(other) && topics.get(other)!.meta.type !== "people"; n++) other = `${safeSlug(slugify(r.name, 80))}-${n}`;
        if (!topics.has(other)) indexName(other, r.name);
        getTopic(other, "people", r.name, `Named as ${r.label} of [[${slug}]] in ${book}.`);
      }
      addRelation(t, { kind: relationKind(r.label), with: other, label: r.label, source: refs[0] });
    }
    // Relations from an earlier import that the address book no longer has.
    const keep = fresh.get(slug) ?? new Set<string>();
    const rels = ((m.relations ?? []) as Relation[]).filter((r) => appendOnly || !r.source || !refs.includes(r.source) || keep.has(`${r.kind}|${r.with}`));
    if (rels.length) m.relations = rels;
    else delete m.relations;
    const o = offered.get(slug);
    if (appendOnly && base[slug]) {
      // Keep the main address book's offers; what this one adds counts as added by hand.
    } else {
      if (o?.relations.size) nextBase[slug].relations = [...o.relations];
      if (o?.tags.size) nextBase[slug].tags = [...o.tags];
    }
  }

  // Organizations an import made that nothing points at any more (e.g. a label now read as a tag).
  const view = new Map(topics);
  for (const [k, t] of pending) view.set(k, t);
  const pointed = new Set<string>();
  for (const t of view.values()) for (const r of (t.meta.relations ?? []) as Relation[]) pointed.add(r.with);
  for (const e of vault.allEntries(false)) for (const s of [...(e.meta.topics ?? []), ...(e.meta.people ?? [])]) pointed.add(s);
  const orphanedOrgs = [...view.values()].filter((t) => importedOrg(t) && !pointed.has(t.meta.slug) && !(t.meta.sources ?? []).length).map((t) => t.meta.slug).sort();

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
      // Records this import creates, for the research-contact / research-company skills to fill in.
      new_slugs: [...pending.values()].filter((t) => CONTACT_TYPES.includes(t.meta.type) && !original.has(t.meta.slug)).map((t) => ({ slug: t.meta.slug, type: t.meta.type })),
    },
    matched_existing: [...groups.values()].filter((g) => plan.has(g.key) && !plan.get(g.key)!.created).map((g) => ({ contact: g.merged.name, contact_ref: g.ref, topic: plan.get(g.key)!.slug, via: plan.get(g.key)!.via })),
    ambiguous,
    // How labels were read: organizations (member-of), tags on their members, ignored, or unclear (asked).
    labels: {
      orgs: [...labelKinds.orgs].sort(), tags: [...labelKinds.tags].sort(), ignored: [...labelKinds.ignored].sort(),
      unclear: [...askLabels].map(([label, members]) => ({ label, members: members.length })),
    },
    // Contacts with no record written: nameless ones, those classified "skip", those whose record was deleted.
    skipped,
    // Records of the wrong type for what the contact is: retype_topic them (or classify the contact as people).
    reclassify,
    // What the user removed or deleted since the last import, and so not added back.
    suppressed,
    // Organizations an import made that nothing points at any more: delete_topic them if they're junk.
    orphaned_orgs: orphanedOrgs,
    // Several cards on one record: usually duplicates of one person in the address book.
    merged: [...bySlug].filter(([, gs]) => gs.length > 1).map(([topic, gs]) => ({ topic, contacts: gs.map((g) => g.merged.name) })),
    conflicts: conflicts.map(({ topic, field, ours, theirs }) => ({ topic, field, kept: ours, address_book: theirs })),
    private_notes: privatePatches.length,
  };
  if (opts.dry_run) return { dry_run: true, ...summary, notes_with_dates: notesWithDates.length };

  // 4. Write: tags, records, base, private notes, questions, ledger.
  if (newTags.size) {
    vault.tags.ensure([...newTags]);
    await vault.saveTags();
  }
  for (const t of pending.values()) {
    t.meta.updated = now;
    await vault.saveTopic(t);
  }
  await atomicWrite(basePath(vault), JSON.stringify(nextBase, null, 1));
  await atomicWrite(orgsPath(vault), JSON.stringify(createdOrgs, null, 1));
  const privateWrites = { sidecar: 0, pending: 0 };
  for (const patch of privatePatches) privateWrites[(await vault.updateContactPrivate(patch)).written]++;
  for (const x of conflicts) {
    await vault.todos.add({
      todo_type: "question",
      title: `${book} has a different ${x.field.replace("_", " ")} for ${x.title}. Which is right?`,
      details: `The record has \`${show(x.ours)}\`; ${book} has \`${show(x.theirs)}\`. The record's value was kept. Update [[${x.topic}]] (upsert_topic) or ${book} so they agree.`,
      about_topics: [x.topic],
      options: [show(x.ours), show(x.theirs)],
      tags: ["contacts"],
    });
  }
  for (const [label, members] of askLabels) {
    await vault.todos.add({
      todo_type: "question",
      title: `Is the ${book} label "${label}" an organization, or a kind of person?`,
      details: `${members.length} contact(s) carry it, e.g. ${members.slice(0, 5).map((s) => `[[${s}]]`).join(", ")}. An organization (a troop, a team, a club, a company) becomes an orgs topic its members are linked to with member-of; a kind of person (a role like "Developers", an interest) becomes a tag on each member; or the label can be ignored. Until then the members aren't linked. Apply the answer with import_contacts({classify: {labels: {"${label}": "org" | "tag" | "ignore"}}}); it's kept in .llacer/research/contacts-map.yaml.`,
      options: ["org", "tag", "ignore"],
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
 * .llacer/trash.
 */
export async function migrateContactCards(vault: LocalVault, research: Research, opts: { dry_run?: boolean } = {}) {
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
