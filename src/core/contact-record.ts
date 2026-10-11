import { createHash } from "node:crypto";
import type { Contact } from "./contacts.ts";
import type { ContactPrivate, ContactPrivatePatch, Labeled, PostalAddress } from "./types.ts";
import { uniq } from "./util.ts";

/**
 * A contact record is the topic note of a person, organization or pet. Everything
 * about them is public frontmatter except ID numbers and private notes, which live
 * in an encrypted sidecar next to the note (<slug>.private.md.age).
 *
 * Imports merge three ways: the record as it is now (edited by hand, by research or
 * by earlier imports), what the address book says now, and fingerprints of what it
 * said at the last import. Only values the address book changed are applied; a value
 * changed on both sides is kept and reported as a conflict.
 */

export type Gender = "female" | "male";

/** "female" or "male" from how it's written ("F", "Male", "woman", "she/her"); anything else is undefined. */
export function normalizeGender(v: unknown): Gender | undefined {
  const t = String(v ?? "").toLowerCase().trim();
  if (/^(f|female|woman|girl|she(\/her)?)$/.test(t)) return "female";
  if (/^(m|male|man|boy|he(\/him)?)$/.test(t)) return "male";
  return undefined;
}

/** Contact fields from an address book. Titles, aliases and relations are handled by the importer. */
export interface ContactFields {
  name?: NameParts;
  gender?: Gender;
  birthday?: string;
  photo?: string;
  job_title?: string;
  department?: string;
  starred?: boolean;
  dates?: { label: string; date: string }[];
  emails?: Labeled[];
  phones?: Labeled[];
  addresses?: PostalAddress[];
  websites?: Labeled[];
  handles?: Labeled[];
  custom?: Labeled[];
}

export interface NameParts {
  prefix?: string;
  given?: string;
  middle?: string;
  family?: string;
  suffix?: string;
  phonetic_given?: string;
  phonetic_family?: string;
  file_as?: string;
}

export const SCALAR_FIELDS = ["name", "gender", "birthday", "photo", "job_title", "department", "starred"] as const;
export const LIST_FIELDS = ["dates", "emails", "phones", "addresses", "websites", "handles", "custom"] as const;
type Scalar = (typeof SCALAR_FIELDS)[number];
type List = (typeof LIST_FIELDS)[number];

/** Fingerprints of the address-book values at the last import (no values are stored). */
export interface MergeBase {
  scalars: Partial<Record<Scalar, string>>;
  lists: Partial<Record<List, { keys: string[]; items: string[] }>>;
}

export interface Conflict { field: string; ours: unknown; theirs: unknown }

const compact = <T extends object>(o: T): T | undefined => {
  const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && v !== false && !(Array.isArray(v) && !v.length)));
  return Object.keys(out).length ? (out as T) : undefined;
};

/** The record fields an address-book contact provides. */
export function contactFields(c: Contact): ContactFields {
  const dates = [...(c.anniversary ? [{ label: "anniversary", date: c.anniversary }] : []), ...c.dates];
  return compact<ContactFields>({
    name: compact<NameParts>({
      prefix: c.prefix, given: c.given, middle: c.middle, family: c.family, suffix: c.suffix,
      phonetic_given: c.phonetic_given, phonetic_family: c.phonetic_family, file_as: c.file_as,
    }),
    gender: normalizeGender(c.gender),
    birthday: c.birthday,
    photo: c.photo,
    job_title: c.job_title,
    department: c.department,
    starred: c.groups.some((g) => g.toLowerCase() === "starred") || undefined,
    dates,
    emails: c.emails,
    phones: c.phones,
    addresses: c.addresses,
    websites: c.websites,
    handles: c.handles,
    custom: c.custom,
  }) ?? {};
}

const fingerprint = (v: unknown): string | undefined =>
  v === undefined ? undefined : createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 12);

/** What makes two list items "the same" value, so a relabeled or reformatted value is not added twice. */
function itemKey(field: List, item: any): string {
  const lower = (s?: string) => (s ?? "").toLowerCase().trim();
  switch (field) {
    case "phones": return item.value.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    case "addresses": return [item.po_box, item.street, item.city, item.postal].map(lower).join("|");
    case "dates": return `${lower(item.label)}|${item.date}`;
    case "custom": return `${lower(item.label)}|${lower(item.value)}`;
    default: return lower(item.value);
  }
}

/** Fingerprints of `fields`, saved after an import to merge the next one. */
export function mergeBase(fields: ContactFields): MergeBase {
  const base: MergeBase = { scalars: {}, lists: {} };
  for (const f of SCALAR_FIELDS) if (fields[f] !== undefined) base.scalars[f] = fingerprint(fields[f]);
  for (const f of LIST_FIELDS) {
    const list = (fields[f] ?? []) as any[];
    if (list.length) base.lists[f] = { keys: list.map((x) => itemKey(f, x)), items: list.map((x) => fingerprint(x)!) };
  }
  return base;
}

/** A birthday with a year and one without are the same birthday when the month and day agree. */
function sameBirthday(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  return a === b || (a.startsWith("--") && b.endsWith(a.slice(1))) || (b.startsWith("--") && a.endsWith(b.slice(1)));
}

/**
 * Merges address-book `theirs` into the record `meta` (mutated) against `base` from the
 * last import (undefined on the first). Returns the conflicts, where the record's value was kept.
 * `appendOnly` (an older or secondary address book) only fills empty fields and adds list
 * values: nothing on the record is replaced or removed, and every disagreement is a conflict.
 */
export function mergeFields(meta: Record<string, any>, theirs: ContactFields, base: MergeBase | undefined, appendOnly = false): Conflict[] {
  const conflicts: Conflict[] = [];
  for (const f of SCALAR_FIELDS) {
    const ours = meta[f];
    const next = theirs[f];
    const [o, t, b] = [fingerprint(ours), fingerprint(next), appendOnly ? undefined : base?.scalars[f]];
    if (o === t) continue;
    if (f === "birthday" && sameBirthday(ours as string, next as string)) {
      if (next && !(next as string).startsWith("--")) meta[f] = next; // learn the year
      continue;
    }
    if (appendOnly) {
      if (ours === undefined) meta[f] = next;
      else if (next !== undefined) conflicts.push({ field: f, ours, theirs: next });
      continue;
    }
    if (ours === undefined && b === undefined) meta[f] = next; // new information
    else if (o === b) { if (next === undefined) delete meta[f]; else meta[f] = next; } // only the address book changed it
    else if (t === b) continue; // only the record changed it
    else if (next !== undefined) conflicts.push({ field: f, ours, theirs: next });
  }
  for (const f of LIST_FIELDS) {
    const ours = (meta[f] ?? []) as any[];
    const next = (theirs[f] ?? []) as any[];
    const b = base?.lists[f] ?? { keys: [], items: [] };
    const nextByKey = new Map(next.map((x) => [itemKey(f, x), x]));
    // Append-only never drops or relabels a value on the record.
    const baseKeys = new Set(appendOnly ? [] : b.keys);
    const baseItems = new Set(appendOnly ? [] : b.items);
    const out: any[] = [];
    for (const item of ours) {
      const k = itemKey(f, item);
      const fresh = nextByKey.get(k);
      if (!fresh) {
        if (baseKeys.has(k)) continue; // the address book removed a value it had supplied
        out.push(item);
      } else if (baseItems.has(fingerprint(item)!)) out.push(fresh); // unchanged here: take the new label or format
      else out.push(item);
    }
    const have = new Set(out.map((x) => itemKey(f, x)));
    const oursKeys = new Set(ours.map((x) => itemKey(f, x)));
    const removedHere = new Set(b.keys.filter((k) => !oursKeys.has(k))); // deleted from the record since the last import
    for (const [k, item] of nextByKey) if (!have.has(k) && !removedHere.has(k)) { out.push(item); have.add(k); }
    if (out.length) meta[f] = out;
    else delete meta[f];
  }
  return conflicts;
}

/** Timeline kind for a labeled date on a contact record. */
export function dateKind(label: string): string {
  const l = label.toLowerCase();
  return /anniversary|married|wedding/.test(l) ? "marriage" : /divorc/.test(l) ? "divorce" : /death|died|passed/.test(l) ? "death"
    : /birth/.test(l) ? "birth" : /graduat/.test(l) ? "graduation" : /adopt/.test(l) ? "adoption" : "milestone";
}

// --- Sidecar --------------------------------------------------------------------------------

export function emptyPrivate(topic: string, now: string): ContactPrivate {
  return { topic, ids: [], notes: "", imported_note_lines: [], updated: now };
}

const lineHash = (line: string) => createHash("sha1").update(line.trim().replace(/\s+/g, " ")).digest("hex").slice(0, 16);

/** Applies one change to a sidecar. Google note lines merged before are never re-added. */
export function applyPrivatePatch(cur: ContactPrivate, patch: ContactPrivatePatch, now: string): ContactPrivate {
  const next: ContactPrivate = { ...cur, ids: [...cur.ids], imported_note_lines: [...cur.imported_note_lines], updated: now };
  const appendNotes = (text: string) => {
    next.notes = next.notes.trim() ? `${next.notes.trimEnd()}\n\n${text.trim()}\n` : `${text.trim()}\n`;
  };
  if (patch.replace_notes !== undefined) next.notes = patch.replace_notes.trim() ? `${patch.replace_notes.trim()}\n` : "";
  if (patch.notes?.trim()) appendNotes(patch.notes);
  if (patch.google_note?.trim()) {
    const seen = new Set(next.imported_note_lines);
    const fresh = patch.google_note.split(/\r?\n/).filter((l) => l.trim() && !seen.has(lineHash(l)));
    if (fresh.length) appendNotes(`${patch.google_note_label ?? "From Google Contacts"}:\n\n${fresh.join("\n")}`);
    next.imported_note_lines = uniq([...next.imported_note_lines, ...fresh.map(lineHash)]);
  }
  const remove = new Set((patch.remove_ids ?? []).map((v) => v.trim()));
  if (remove.size) next.ids = next.ids.filter((x) => !remove.has(x.value.trim()));
  for (const id of patch.ids ?? []) {
    const i = next.ids.findIndex((x) => x.kind.toLowerCase() === id.kind.toLowerCase() && x.value.trim() === id.value.trim());
    if (i >= 0) next.ids[i] = { ...next.ids[i], ...id };
    else next.ids.push(id);
  }
  return next;
}

/** Text indexed for private search. */
export function privateSearchText(p: ContactPrivate): string {
  return [p.notes, ...p.ids.map((x) => [x.kind, x.value, x.note].filter(Boolean).join(" "))].join("\n");
}
