import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { normName, slugify, toPosix } from "./util.ts";
import { CONTACT_TYPES, type Labeled, type PostalAddress } from "./types.ts";
import type { LocalVault } from "./vault.ts";

/** One contact from a vCard export, with every field a contact record keeps. */
export interface Contact {
  uid?: string;
  name?: string;
  nickname?: string;
  prefix?: string;
  given?: string; // from N, to tell people from organizations
  middle?: string;
  family?: string;
  suffix?: string;
  phonetic_given?: string;
  phonetic_family?: string;
  file_as?: string;
  gender?: string;
  emails: Labeled[];
  phones: Labeled[];
  addresses: PostalAddress[];
  websites: Labeled[];
  handles: Labeled[]; // chat, SIP and social profiles
  custom: Labeled[]; // Google custom fields
  photo?: string;
  org?: string;
  department?: string;
  job_title?: string;
  birthday?: string; // YYYY-MM-DD, or --MM-DD when the year is unknown
  anniversary?: string;
  dates: { label: string; date: string }[];
  related: { label: string; name: string }[];
  places: string[]; // "City, Region, Country" from addresses
  note?: string;
  groups: string[];
  rev?: string;
  props: Prop[];
  raw: string;
}

// --- vCard parsing ------------------------------------------------------------------------

function unescape(v: string): string {
  return v.replace(/\\([nN,;:\\])/g, (_, c) => (c === "n" || c === "N" ? "\n" : c));
}

/** Splits on unescaped separators (";" between components, "," between values). */
function split(v: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < v.length; i++) {
    if (v[i] === "\\" && i + 1 < v.length) { cur += v[i] + v[i + 1]; i++; continue; }
    if (v[i] === sep) { out.push(cur); cur = ""; continue; }
    cur += v[i];
  }
  out.push(cur);
  return out;
}

function decodeQuotedPrintable(v: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === "=" && /^[0-9A-F]{2}$/i.test(v.slice(i + 1, i + 3))) { bytes.push(parseInt(v.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(...Buffer.from(v[i]));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Normalizes vCard dates: 1980-05-12, 19800512, --05-12, --0512, 1980-05-12T00:00:00Z. */
export function vcardDate(v: string): string | undefined {
  const s = v.trim();
  let m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^--(\d{2})-?(\d{2})$/.exec(s);
  if (m) return `--${m[1]}-${m[2]}`;
  return undefined;
}

/** Apple/Google labels look like "_$!<Spouse>!$_"; custom ones are plain text. */
function cleanLabel(v: string | undefined): string {
  return (v ?? "").replace(/^_\$!<(.*)>!\$_$/, "$1").trim().toLowerCase();
}

export interface Prop { group?: string; name: string; params: Record<string, string>; value: string }

function parseLine(line: string): Prop | undefined {
  const colon = (() => {
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') quoted = !quoted;
      else if (line[i] === ":" && !quoted) return i;
    }
    return -1;
  })();
  if (colon < 0) return undefined;
  const [head, ...rawParams] = line.slice(0, colon).split(";");
  const dot = head.lastIndexOf(".");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq < 0) params.TYPE = [params.TYPE, p].filter(Boolean).join(",");
    else params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  let value = line.slice(colon + 1);
  if (params.ENCODING?.toUpperCase() === "QUOTED-PRINTABLE") value = decodeQuotedPrintable(value);
  return { group: dot > 0 ? head.slice(0, dot).toLowerCase() : undefined, name: head.slice(dot + 1).toUpperCase(), params, value };
}

/** Parses a vCard (2.1 / 3.0 / 4.0) file into contacts. */
export function parseVcards(text: string): Contact[] {
  // Unfold: a line starting with a space or tab continues the previous one.
  // Quoted-printable soft breaks ("=" at end of line) also continue it.
  const lines: string[] = [];
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    if (/^[ \t]/.test(raw) && lines.length) lines[lines.length - 1] += raw.slice(1);
    else if (lines.length && /QUOTED-PRINTABLE/i.test(lines[lines.length - 1]) && lines[lines.length - 1].endsWith("=")) lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + raw;
    else lines.push(raw);
  }
  const out: Contact[] = [];
  let props: Prop[] | undefined;
  let raw: string[] = [];
  for (const line of lines) {
    if (/^BEGIN:VCARD$/i.test(line.trim())) { props = []; raw = [line]; continue; }
    if (/^END:VCARD$/i.test(line.trim())) {
      if (props) out.push(toContact(props, [...raw, line].join("\n")));
      props = undefined;
      continue;
    }
    if (props) raw.push(line);
    const p = props && line.trim() ? parseLine(line) : undefined;
    if (p) props!.push(p);
  }
  return out;
}

const NOT_CUSTOM = new Set(["X-ABLABEL", "X-ABDATE", "X-ABRELATEDNAMES", "X-EVENT", "X-ANNIVERSARY", "X-PHONETIC-FIRST-NAME", "X-PHONETIC-LAST-NAME", "X-FILE-AS", "X-GENDER"]);

function toContact(props: Prop[], raw: string): Contact {
  const labels = new Map<string, string>();
  for (const p of props) if (p.name === "X-ABLABEL" && p.group) labels.set(p.group, cleanLabel(unescape(p.value)));
  const label = (p: Prop, fallback: string) => (p.group && labels.get(p.group)) || cleanLabel(p.params.TYPE?.split(",")[0]) || fallback;

  const c: Contact = { emails: [], phones: [], addresses: [], websites: [], handles: [], custom: [], dates: [], related: [], places: [], groups: [], props, raw };
  // "internet", "pref" and "voice" say nothing about whose number or address it is.
  const typeLabel = (p: Prop) => {
    const generic = /^(internet|pref|voice|x400)$/;
    const custom = p.group && labels.get(p.group);
    if (custom) return custom;
    return (p.params.TYPE ?? "").split(",").map(cleanLabel).find((l) => l && !generic.test(l));
  };
  const add = (list: Labeled[], value: string, l?: string) => {
    if (!list.some((x) => x.value === value)) list.push(l ? { value, label: l } : { value });
  };
  let structured: string[] | undefined;
  for (const p of props) {
    const v = p.value.trim();
    if (!v) continue;
    switch (p.name) {
      case "UID": c.uid = v; break;
      case "FN": c.name = unescape(v).trim(); break;
      case "N": structured = split(v, ";").map(unescape).map((s) => s.trim()); break;
      case "NICKNAME": c.nickname = unescape(v); break;
      case "X-PHONETIC-FIRST-NAME": c.phonetic_given = unescape(v); break;
      case "X-PHONETIC-LAST-NAME": c.phonetic_family = unescape(v); break;
      case "X-FILE-AS": case "SORT-STRING": c.file_as = unescape(v); break;
      case "GENDER": case "X-GENDER": c.gender = unescape(split(v, ";")[0]).trim() || undefined; break;
      case "EMAIL": add(c.emails, unescape(v).toLowerCase(), typeLabel(p)); break;
      case "TEL": add(c.phones, unescape(v), typeLabel(p)); break;
      case "URL": add(c.websites, unescape(v), typeLabel(p)); break;
      case "CALURI": case "FBURL": add(c.websites, unescape(v), "calendar"); break;
      case "IMPP": case "X-SIP": case "X-SOCIALPROFILE": case "X-AIM": case "X-JABBER": case "X-MSN": case "X-YAHOO":
      case "X-ICQ": case "X-SKYPE": case "X-GOOGLE-TALK": case "X-QQ": case "X-TWITTER":
        add(c.handles, unescape(v), typeLabel(p) ?? p.name.replace(/^X-/, "").toLowerCase());
        break;
      case "PHOTO": if (/^https?:/i.test(v)) c.photo = v; break;
      case "ORG": {
        const [org, ...dept] = split(v, ";").map(unescape).map((s) => s.trim());
        c.org = org || undefined;
        c.department = dept.filter(Boolean).join(", ") || undefined;
        break;
      }
      case "TITLE": c.job_title = unescape(v); break;
      case "DEATHDATE": { const d = vcardDate(v); if (d) c.dates.push({ label: "death", date: d }); break; }
      case "BDAY": c.birthday = vcardDate(v) ?? c.birthday; break;
      case "ANNIVERSARY": case "X-ANNIVERSARY": c.anniversary = vcardDate(v) ?? c.anniversary; break;
      case "X-ABDATE": case "X-EVENT": {
        const date = vcardDate(v);
        if (!date) break;
        const l = label(p, "date");
        if (l === "anniversary" && !c.anniversary) c.anniversary = date;
        else c.dates.push({ label: l, date });
        break;
      }
      case "RELATED": case "X-ABRELATEDNAMES":
        c.related.push({ label: label(p, "related"), name: unescape(v).replace(/^urn:uuid:/, "") });
        break;
      case "ADR": {
        const [po_box, extended, street, city, region, postal, country] = split(v, ";").map(unescape).map((s) => s.trim());
        const parts = { po_box, extended, street, city, region, postal, country };
        if (Object.values(parts).some(Boolean)) {
          const a = Object.fromEntries(Object.entries({ label: typeLabel(p), ...parts }).filter(([, x]) => x)) as PostalAddress;
          if (!c.addresses.some((x) => JSON.stringify(x) === JSON.stringify(a))) c.addresses.push(a);
        }
        const place = [city, region, country].filter(Boolean).join(", ");
        if (place && !c.places.includes(place)) c.places.push(place);
        break;
      }
      case "NOTE": c.note = unescape(v).trim(); break;
      case "CATEGORIES": c.groups.push(...split(v, ",").map(unescape).map((s) => s.trim()).filter(Boolean)); break;
      case "REV": c.rev = v; break;
      default:
        // Google custom fields: a labeled X- property ("item1.X-CUSTOM:value" + "item1.X-ABLabel:Shoe size").
        if (p.name.startsWith("X-") && p.group && labels.has(p.group) && !NOT_CUSTOM.has(p.name)) add(c.custom, unescape(v), labels.get(p.group));
    }
  }
  if (structured) {
    const [family, given, middle, prefix, suffix] = structured;
    c.family = family || undefined;
    c.given = given || undefined;
    c.middle = middle || undefined;
    c.prefix = prefix || undefined;
    c.suffix = suffix || undefined;
  }
  if (!c.name && structured) {
    const [family, given, middle, prefix, suffix] = structured;
    c.name = [prefix, given, middle, family, suffix].filter(Boolean).join(" ") || undefined;
  }
  c.groups = [...new Set(c.groups)];
  return c;
}

// --- Scanning ---------------------------------------------------------------------------------

/** Stable identity of a contact across exports (Google exports often carry no UID). */
export function contactKey(c: Contact): string {
  if (c.uid) return `uid-${slugify(c.uid, 80)}`;
  const basis = c.name || c.emails[0]?.value;
  if (basis) return slugify(basis, 80);
  // Nothing but phone numbers etc.: identify by content.
  const body = c.raw.split("\n").filter((l) => !/^(REV|PHOTO|VERSION)[;:]/i.test(l)).join("\n");
  return `anon-${createHash("sha1").update(body).digest("hex").slice(0, 12)}`;
}

/** Hash of the fields worth remembering, so a changed contact is offered again. */
function contactHash(c: Contact): string {
  const { rev, props, raw, ...meaningful } = c;
  return createHash("sha1").update(JSON.stringify(meaningful)).digest("hex").slice(0, 10);
}

/** A contact's refs: `contact_ref` stays the same, `ref` changes when the contact does. */
export function contactRefs(c: Contact): { ref: string; contact_ref: string } {
  const contact_ref = `contacts:${contactKey(c)}`;
  return { ref: `${contact_ref}@${contactHash(c)}`, contact_ref };
}

/** Rough "is this someone in the user's life" score, used to review the best contacts first. */
function significance(c: Contact, topic: boolean): number {
  let s = 0;
  const groups = c.groups.map((g) => g.toLowerCase());
  if (groups.includes("starred")) s += 3;
  if (topic) s += 3;
  if (c.birthday) s += 2;
  if (c.anniversary) s += 2;
  if (c.related.length) s += 2;
  if (c.note) s += 2;
  s += Math.min(c.dates.length, 2);
  if (c.nickname) s += 1;
  if (c.places.length) s += 1;
  if (c.org || c.job_title) s += 1;
  if (groups.some((g) => g !== "mycontacts" && g !== "starred")) s += 1;
  if (!c.name) s -= 2;
  return s;
}

export async function findVcards(p: string, depth = 3): Promise<string[]> {
  let st;
  try { st = await stat(p); } catch { return []; }
  if (st.isFile()) return /\.vcf$/i.test(p) ? [p] : [];
  if (!st.isDirectory() || depth < 0) return [];
  let items;
  try { items = await readdir(p, { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const i of items) {
    if (i.name.startsWith(".") || i.name === "node_modules") continue;
    if (i.isFile() && /\.vcf$/i.test(i.name)) out.push(path.join(p, i.name));
    else if (i.isDirectory()) out.push(...(await findVcards(path.join(p, i.name), depth - 1)));
  }
  return out;
}

export interface ContactCandidate {
  ref: string; // contacts:<key>@<hash>, changes when the contact changes
  contact_ref: string; // contacts:<key>, stable: the contact record lists it in `sources`
  date: string;
  title: string;
  score: number;
  [key: string]: any;
}

/** Reads every vCard export under `paths` and returns one candidate per distinct contact. */
export async function scanContacts(vault: LocalVault, paths: string[]): Promise<{ files: string[]; candidates: ContactCandidate[] }> {
  const files = [...new Set((await Promise.all(paths.filter((p) => existsSync(p)).map((p) => findVcards(p)))).flat())];
  const byRef = new Map<string, ContactCandidate>();
  const records = vault.allTopics().filter((t) => CONTACT_TYPES.includes(t.meta.type));
  for (const file of files) {
    const [text, st] = await Promise.all([readFile(file, "utf8"), stat(file)]);
    for (const c of parseVcards(text)) {
      const { ref, contact_ref: contactRef } = contactRefs(c);
      if (byRef.has(ref)) continue;
      // An existing contact record: linked by its sources, or an exact name/alias match.
      const linked = records.find((t) => (t.meta.sources ?? []).some((s: { ref: string }) => s.ref === contactRef))
        ?? (c.name ? records.find((t) => [t.meta.title, t.meta.slug, ...(t.meta.aliases ?? [])].some((n) => normName(n) === normName(c.name!))) : undefined);
      const { uid, rev, note: rawNote, props, raw, ...fields } = c;
      const note = rawNote ? maskIds(rawNote) : undefined;
      byRef.set(ref, {
        ref,
        contact_ref: contactRef,
        date: vcardDate(rev ?? "") ?? st.mtime.toISOString().slice(0, 10),
        title: c.name ?? c.emails[0]?.value ?? c.phones[0]?.value ?? "Unnamed contact",
        score: significance(c, !!linked),
        ...fields,
        note: note && note.length > 500 ? note.slice(0, 500) + "…" : note,
        topic: linked?.meta.slug,
        export_file: toPosix(file),
      });
    }
  }
  return { files, candidates: [...byRef.values()] };
}

/**
 * Masks ID numbers, account numbers and codes in note text shown to the agent
 * (SSNs, licenses, passports, KTNs...). Dates are kept. The encrypted private
 * notes keep the original.
 */
export function maskIds(text: string): string {
  return text
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[id]")
    .replace(/\*{3}-\*{2}-\d{4}/g, "[id]")
    .split("\n")
    // Secrets that can be words (an alarm code like "Smith"): hide the whole value.
    .map((line) => line.replace(/\b(code|password|passcode|passphrase|pin|combo|combination)(\s*(#|number)?\s*[:=])\s*\S.*$/i, "$1$2 [secret]"))
    .map((line) => {
      const sensitive = /\b(ssn|social security|license|licence|passport|ktn|pre-?check|account|acct|pin|password|passcode|code|routing)\b|#/i.test(line);
      // Number-like tokens: dates and years stay; IDs and codes go.
      return line.replace(/\b(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,}\b/gi, (m) => {
        if (/^(19|20)\d{2}$/.test(m) || /^\d{4}-\d{2}-\d{2}$/.test(m)) return m;
        return sensitive || /\d{5,}/.test(m) ? "[id]" : m;
      });
    })
    .join("\n");
}
