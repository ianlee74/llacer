// The contact card: a contact record's address-book data (emails, phones, websites, handles,
// addresses, employer, birthday, dates, relations…) as the record panel shows it, and the edits
// the panel makes (PUT /api/contacts/<slug>). The record's name, aliases and public notes are
// edited here too. All of that is public frontmatter on the topic note; ID numbers and private
// notes go through the encrypted sidecar, which the card edits only while the private tier is
// unlocked.
import type { Relation } from "../core/connections.ts";
import { isFamilyKind } from "../core/family.ts";
import { localIso, today } from "../core/time.ts";
import { CONTACT_TYPES, type ContactId, type Topic } from "../core/types.ts";
import type { VaultReader } from "../core/union.ts";
import { slugify, uniq } from "../core/util.ts";
import type { LocalVault } from "../core/vault.ts";
import type { ContactAddress, ContactCard, ContactDate, ContactIdNumber, ContactPatch, ContactRelation, ContactUpdate, ContactValue, Employment } from "../shared/api.ts";

export class ContactError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const LISTS = ["emails", "phones", "websites", "handles", "custom"] as const;
/** The scalar fields each contact type carries. */
const SCALARS: Record<string, readonly string[]> = {
  people: ["birthday", "pronouns", "relationship", "met", "job_title", "department"],
  pets: ["birthday", "species", "breed", "vet", "trainer"],
  orgs: ["role", "start", "end"],
};
const ALL_SCALARS = ["birthday", "pronouns", "relationship", "met", "job_title", "department", "species", "breed", "vet", "trainer", "role", "start", "end"] as const;
const NOUN: Record<string, string> = { people: "person", pets: "pet", orgs: "organization" };
const ADDRESS_PARTS = ["street", "extended", "po_box", "city", "region", "postal", "country"] as const;
const MAX_ITEMS = 50;
const MAX_LEN = 300;
const MAX_NOTES = 200_000;

const str = (v: unknown, max = MAX_LEN) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isWorkStint = (r: Relation) => r.kind === "works-at";
/** A relation the card edits: not family (the Family lens's) and not works-at (the employer's). */
const isOther = (r: Relation) => !isWorkStint(r) && !isFamilyKind(r.kind);

/** What reading a card needs: a vault, or a view across vaults. */
type Reader = Pick<VaultReader, "getTopic">;

/** What a works-at relation says, with the organization's current name. */
function employment(vault: Reader, r: Relation): Employment {
  return {
    slug: r.with, title: vault.getTopic(r.with)?.meta.title ?? r.with,
    job_title: r.label ?? r.title ?? undefined, from: r.from, to: r.to,
  };
}

/** A contact record's card; undefined for topics that aren't contact records. */
export function contactCard(vault: Reader, t: Topic): ContactCard | undefined {
  const m = t.meta;
  if (!CONTACT_TYPES.includes(m.type)) return undefined;
  const list = (k: string): ContactValue[] => (Array.isArray(m[k]) ? m[k] : []).filter((x: any) => x && typeof x.value === "string" && x.value.trim())
    .map((x: any) => (typeof x.label === "string" && x.label.trim() ? { value: x.value, label: x.label } : { value: x.value }));
  const relations = (Array.isArray(m.relations) ? m.relations : []) as Relation[];
  const card: ContactCard = {
    emails: list("emails"), phones: list("phones"), websites: list("websites"), handles: list("handles"), custom: list("custom"),
    addresses: (Array.isArray(m.addresses) ? m.addresses : []).map((a: any) => cleanAddress(a)).filter((a): a is ContactAddress => !!a),
    dates: (Array.isArray(m.dates) ? m.dates : []).filter((d: any) => d && typeof d.label === "string" && d.date !== undefined).map((d: any) => ({ label: d.label, date: String(d.date) })),
    others: relations.filter((r) => r && r.kind && r.with && isOther(r)).map((r) => {
      const other = vault.getTopic(r.with);
      return { kind: r.kind, with: r.with, title: other?.meta.title ?? r.with, type: other?.meta.type, label: r.label ?? r.title, from: r.from, to: r.to };
    }),
  };
  for (const k of SCALARS[m.type] ?? []) if (typeof m[k] === "string" && m[k].trim()) (card as any)[k] = m[k];
  if (m.type === "people") {
    const stints = relations.filter(isWorkStint);
    const open = stints.filter((r) => !r.to);
    if (open.length) card.employer = employment(vault, open[open.length - 1]);
    const past = stints.filter((r) => r.to).sort((a, b) => (b.to ?? "").localeCompare(a.to ?? "")).map((r) => employment(vault, r));
    if (past.length) card.past_employers = past;
  }
  return card;
}

function cleanAddress(a: unknown): ContactAddress | undefined {
  if (!a || typeof a !== "object") return undefined;
  const out: ContactAddress = {};
  const label = str((a as any).label);
  if (label) out.label = label;
  for (const k of ADDRESS_PARTS) {
    const v = str((a as any)[k]);
    if (v) out[k] = v;
  }
  return ADDRESS_PARTS.some((k) => out[k]) ? out : undefined;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** YYYY-MM-DD, or --MM-DD without the year. */
const DAY = /^(\d{4}|-)-(\d{2})-(\d{2})$/;
/** YYYY, YYYY-MM, YYYY-MM-DD, or --MM-DD. */
const DATE = /^(\d{4}(-\d{2}(-\d{2})?)?|--\d{2}-\d{2})$/;

/** A list field from the body, checked: emails look like emails, websites get a scheme, phones have digits. */
function cleanList(field: (typeof LISTS)[number], raw: unknown): ContactValue[] {
  if (!Array.isArray(raw)) throw new ContactError(400, `${field} must be a list.`);
  if (raw.length > MAX_ITEMS) throw new ContactError(400, `At most ${MAX_ITEMS} ${field}.`);
  const out: ContactValue[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    let value = str(item?.value);
    const label = str(item?.label);
    if (!value) continue; // an empty row in the form
    if (field === "emails" && !EMAIL.test(value)) throw new ContactError(400, `“${value}” doesn't look like an email address.`);
    if (field === "phones" && !/\d{3}/.test(value)) throw new ContactError(400, `“${value}” doesn't look like a phone number.`);
    if (field === "websites") {
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
      try { new URL(value); } catch { throw new ContactError(400, `“${value}” isn't a web address.`); }
    }
    if (field === "custom" && !label) throw new ContactError(400, `Give “${value}” a label (what it is).`);
    const key = `${label.toLowerCase()}|${field === "phones" ? value.replace(/\D/g, "") : value.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label ? { value, label } : { value });
  }
  return out;
}

function cleanDay(v: string, what = "A birthday"): string {
  const m = DAY.exec(v);
  if (!m) throw new ContactError(400, `${what} is YYYY-MM-DD, or --MM-DD without the year (got “${v}”).`);
  const month = Number(m[2]), day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new ContactError(400, `“${v}” isn't a date.`);
  return v;
}

function cleanDate(v: string, what: string): string {
  if (!DATE.test(v)) throw new ContactError(400, `${what} is a date: YYYY, YYYY-MM, YYYY-MM-DD, or --MM-DD (got “${v}”).`);
  const month = Number(v.replace(/^--/, "0000-").split("-")[1] ?? 1), day = Number(v.replace(/^--/, "0000-").split("-")[2] ?? 1);
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new ContactError(400, `“${v}” isn't a date.`);
  return v;
}

function cleanDates(raw: unknown): ContactDate[] {
  if (!Array.isArray(raw)) throw new ContactError(400, "dates must be a list.");
  if (raw.length > MAX_ITEMS) throw new ContactError(400, `At most ${MAX_ITEMS} dates.`);
  const out: ContactDate[] = [];
  for (const d of raw) {
    const label = str(d?.label), date = str(d?.date);
    if (!label && !date) continue;
    if (!label) throw new ContactError(400, `Say what ${date} is (anniversary, graduation…).`);
    if (!date) throw new ContactError(400, `Give “${label}” a date.`);
    out.push({ label, date: cleanDate(date, `“${label}”`) });
  }
  return out;
}

function cleanIds(raw: unknown): ContactId[] {
  if (!Array.isArray(raw)) throw new ContactError(400, "ids must be a list.");
  if (raw.length > MAX_ITEMS) throw new ContactError(400, `At most ${MAX_ITEMS} ID numbers.`);
  const out: ContactId[] = [];
  for (const x of raw) {
    const kind = str(x?.kind), value = str(x?.value);
    if (!kind && !value) continue;
    if (!kind) throw new ContactError(400, `Say what kind of ID ${value} is (passport, license…).`);
    if (!value) throw new ContactError(400, `Give the ${kind} its number.`);
    const id: ContactId = { kind, value };
    for (const k of ["issued", "expires", "note"] as const) {
      const v = str(x?.[k]);
      if (v) id[k] = v;
    }
    if (out.some((o) => o.kind.toLowerCase() === kind.toLowerCase() && o.value === value)) continue;
    out.push(id);
  }
  return out;
}

function contact(vault: LocalVault, slug: string): Topic {
  const t = vault.getTopic(slug);
  if (!t) throw new ContactError(404, `There's no record “${slug}”.`);
  if (!CONTACT_TYPES.includes(t.meta.type)) throw new ContactError(400, `${t.meta.title} isn't a contact record (a person, organization or pet).`);
  return t;
}

/**
 * Applies a ContactPatch to a contact record. Lists replace, scalars set or clear, the employer
 * is one open works-at stint (changing it closes the previous one today), and the private part
 * replaces the sidecar's ID numbers and notes while unlocked.
 */
export async function updateContact(vault: LocalVault, slug: string, body: ContactPatch): Promise<ContactUpdate> {
  await vault.refresh();
  if (!body || typeof body !== "object") throw new ContactError(400, "Send the fields to change.");
  const t = contact(vault, slug);
  const type = t.meta.type;
  const next: Record<string, any> = { ...t.meta };
  let text = t.body;
  const set = (k: string, v: unknown) => { if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) delete next[k]; else next[k] = v; };

  // Everything private is checked first, so a locked tier refuses the whole change.
  if (body.private !== undefined) {
    if (!body.private || typeof body.private !== "object") throw new ContactError(400, "private is {ids, notes}.");
    if (!vault.config.recipient) throw new ContactError(400, "The private tier isn't set up (llacer init), so there's nowhere encrypted to keep ID numbers and private notes.");
    if (!vault.session.unlocked) throw new ContactError(423, "Unlock the private tier to change ID numbers and private notes.");
    if (body.private.notes !== undefined && typeof body.private.notes !== "string") throw new ContactError(400, "private.notes must be text.");
    if (typeof body.private.notes === "string" && body.private.notes.length > MAX_NOTES) throw new ContactError(400, "The private notes are too long.");
  }

  if (body.title !== undefined) {
    const title = str(body.title, 120);
    if (!title) throw new ContactError(400, "The name can't be empty.");
    next.title = title;
  }
  if (body.aliases !== undefined) {
    if (!Array.isArray(body.aliases)) throw new ContactError(400, "aliases must be a list.");
    set("aliases", uniq(body.aliases.map((a) => str(a, 120)).filter((a) => a && a !== next.title)));
  }
  if (body.summary !== undefined) {
    if (typeof body.summary !== "string") throw new ContactError(400, "summary must be text.");
    if (body.summary.length > MAX_NOTES) throw new ContactError(400, "The notes are too long.");
    text = body.summary.trim() ? `${body.summary.trim()}\n` : "";
  }
  for (const f of LISTS) if (body[f] !== undefined) set(f, cleanList(f, body[f]));
  if (body.addresses !== undefined) {
    if (!Array.isArray(body.addresses)) throw new ContactError(400, "addresses must be a list.");
    if (body.addresses.length > MAX_ITEMS) throw new ContactError(400, `At most ${MAX_ITEMS} addresses.`);
    set("addresses", body.addresses.map(cleanAddress).filter(Boolean));
  }
  if (body.dates !== undefined) set("dates", cleanDates(body.dates));
  for (const k of ALL_SCALARS) {
    if (body[k] === undefined) continue;
    if (!SCALARS[type].includes(k)) throw new ContactError(400, `A ${NOUN[type]} has no ${k.replace("_", " ")}.`);
    if (body[k] !== null && typeof body[k] !== "string") throw new ContactError(400, `${k} must be text.`);
    const v = str(body[k]);
    set(k, !v ? v : k === "birthday" ? cleanDay(v) : k === "start" || k === "end" ? cleanDate(v, k === "start" ? "The start" : "The end") : v);
  }

  if (body.relations !== undefined) {
    if (!Array.isArray(body.relations)) throw new ContactError(400, "relations must be a list.");
    if (body.relations.length > 200) throw new ContactError(400, "At most 200 relations.");
    const kept = ((next.relations ?? []) as Relation[]).filter((r) => !isOther(r));
    const added: Relation[] = [];
    for (const r of body.relations as ContactRelation[]) {
      const kind = str(r?.kind, 60).toLowerCase(), other = str(r?.with, 120);
      if (!kind && !other) continue;
      if (!kind) throw new ContactError(400, `Say what ${vault.getTopic(other)?.meta.title ?? other} is to ${next.title} (friend, manager…).`);
      if (!other) throw new ContactError(400, `Pick who “${kind}” points at.`);
      if (isFamilyKind(kind)) throw new ContactError(400, `Family (${kind}) is edited in the Family lens.`);
      if (kind === "works-at") throw new ContactError(400, "Employers are edited under Work.");
      if (other === slug) throw new ContactError(400, "A record can't relate to itself.");
      if (!vault.getTopic(other)) throw new ContactError(400, `There's no record “${other}”.`);
      const rel: Relation = { kind, with: other };
      const label = str(r.label);
      if (label) rel.label = label;
      for (const k of ["from", "to"] as const) {
        const v = str(r[k]);
        if (v) rel[k] = cleanDate(v, `The ${k === "from" ? "start" : "end"} of “${kind}”`);
      }
      if (!added.some((a) => a.kind === kind && a.with === other && (a.label ?? "") === (rel.label ?? "") && (a.from ?? "") === (rel.from ?? ""))) added.push(rel);
    }
    set("relations", [...kept, ...added]);
  }

  let createdOrg: string | undefined;
  if (body.employer !== undefined) {
    if (type !== "people") throw new ContactError(400, "Only a person has an employer.");
    const relations = ((next.relations ?? []) as Relation[]).map((r) => ({ ...r }));
    const open = relations.filter((r) => isWorkStint(r) && !r.to);
    const close = () => { for (const r of open) r.to = today(); };
    if (body.employer === null) close();
    else {
      if (typeof body.employer !== "object") throw new ContactError(400, "employer is {org} or {new_org}, or null.");
      const since = str(body.employer.since);
      if (since) cleanDate(since, "The start");
      let org = str(body.employer.org);
      const name = str(body.employer.new_org);
      if (!org && name) {
        const existing = vault.getTopic(slugify(name, 80));
        if (existing && existing.meta.type !== "orgs") throw new ContactError(409, `“${name}” is already a ${existing.meta.type} record, not an organization.`);
        if (existing) org = existing.meta.slug;
        else {
          const made = await vault.upsertTopic({ type: "orgs", title: name, summary: `Where ${next.title} works.` });
          org = createdOrg = made.slug;
        }
      }
      if (!org) throw new ContactError(400, "Name the employer.");
      const orgTopic = vault.getTopic(org);
      if (!orgTopic) throw new ContactError(404, `There's no organization “${org}”.`);
      if (orgTopic.meta.type !== "orgs") throw new ContactError(400, `${orgTopic.meta.title} isn't an organization.`);
      const current = open.find((r) => r.with === org);
      if (current) {
        if (since) current.from = since;
      } else {
        close();
        relations.push({ kind: "works-at", with: org, ...(since ? { from: since } : {}) });
      }
    }
    set("relations", relations);
  }
  // The current title is also the open stint's title.
  if (body.job_title !== undefined && Array.isArray(next.relations)) {
    for (const r of next.relations as Relation[]) {
      if (!isWorkStint(r) || r.to) continue;
      delete r.title;
      if (next.job_title) r.label = next.job_title;
      else delete r.label;
    }
  }

  next.updated = localIso();
  await vault.saveTopic({ ...t, meta: next as Topic["meta"], body: text });

  if (body.private !== undefined) {
    const ids = body.private.ids !== undefined ? cleanIds(body.private.ids) : undefined;
    const cur = vault.readTopic(slug, 0).private;
    const existing = cur && !("locked" in cur) ? (cur as { ids: ContactId[] }).ids : [];
    await vault.updateContactPrivate({
      topic: slug,
      ...(ids ? { remove_ids: existing.map((x) => x.value), ids } : {}),
      ...(body.private.notes !== undefined ? { replace_notes: body.private.notes } : {}),
    });
  }

  const fresh = vault.getTopic(slug)!;
  return { slug, contact: contactCard(vault, fresh)!, created_org: createdOrg };
}
