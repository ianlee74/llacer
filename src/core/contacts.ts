import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { normName, slugify, toPosix } from "./util.ts";
import type { Vault } from "./vault.ts";

/** One contact from a vCard export, reduced to what matters for a second brain. */
export interface Contact {
  uid?: string;
  name?: string;
  nickname?: string;
  emails: string[];
  phones: number; // only counted: numbers never leave the export
  org?: string;
  job_title?: string;
  birthday?: string; // YYYY-MM-DD, or --MM-DD when the year is unknown
  anniversary?: string;
  dates: { label: string; date: string }[];
  related: { label: string; name: string }[];
  places: string[]; // "City, Region, Country" from addresses; streets are dropped
  note?: string;
  groups: string[];
  rev?: string;
  given?: string; // from N, to tell people from organizations
  family?: string;
  /** Every property, for the encrypted contact card. Never sent to the agent. */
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

function toContact(props: Prop[], raw: string): Contact {
  const labels = new Map<string, string>();
  for (const p of props) if (p.name === "X-ABLABEL" && p.group) labels.set(p.group, cleanLabel(unescape(p.value)));
  const label = (p: Prop, fallback: string) => (p.group && labels.get(p.group)) || cleanLabel(p.params.TYPE?.split(",")[0]) || fallback;

  const c: Contact = { emails: [], phones: 0, dates: [], related: [], places: [], groups: [], props, raw };
  let structured: string[] | undefined;
  for (const p of props) {
    const v = p.value.trim();
    if (!v) continue;
    switch (p.name) {
      case "UID": c.uid = v; break;
      case "FN": c.name = unescape(v).trim(); break;
      case "N": structured = split(v, ";").map(unescape).map((s) => s.trim()); break;
      case "NICKNAME": c.nickname = unescape(v); break;
      case "EMAIL": { const e = unescape(v).toLowerCase(); if (!c.emails.includes(e)) c.emails.push(e); break; }
      case "TEL": c.phones++; break;
      case "ORG": c.org = split(v, ";").map(unescape).filter(Boolean).join(", "); break;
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
        const [, , , city, region, , country] = split(v, ";").map(unescape).map((s) => s.trim());
        const place = [city, region, country].filter(Boolean).join(", ");
        if (place && !c.places.includes(place)) c.places.push(place);
        break;
      }
      case "NOTE": c.note = unescape(v).trim(); break;
      case "CATEGORIES": c.groups.push(...split(v, ",").map(unescape).map((s) => s.trim()).filter(Boolean)); break;
      case "REV": c.rev = v; break;
    }
  }
  if (structured) {
    c.family = structured[0] || undefined;
    c.given = structured[1] || undefined;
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
  const basis = c.name || c.emails[0];
  if (basis) return slugify(basis, 80);
  // Nothing but phone numbers etc.: identify by content.
  const body = c.raw.split("\n").filter((l) => !/^(REV|PHOTO|VERSION)[;:]/i.test(l)).join("\n");
  return `anon-${createHash("sha1").update(body).digest("hex").slice(0, 12)}`;
}

/** Hash of the fields worth remembering, so a changed contact is offered again. */
function contactHash(c: Contact): string {
  const { phones, rev, props, raw, given, family, ...meaningful } = c;
  return createHash("sha1").update(JSON.stringify(meaningful)).digest("hex").slice(0, 10);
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
  contact_ref: string; // contacts:<key>, stable: store it on the person topic
  date: string;
  title: string;
  score: number;
  [key: string]: any;
}

/** Reads every vCard export under `paths` and returns one candidate per distinct contact. */
export async function scanContacts(vault: Vault, paths: string[]): Promise<{ files: string[]; candidates: ContactCandidate[] }> {
  const files = [...new Set((await Promise.all(paths.filter((p) => existsSync(p)).map((p) => findVcards(p)))).flat())];
  const byRef = new Map<string, ContactCandidate>();
  const people = vault.allTopics().filter((t) => t.meta.type === "people");
  for (const file of files) {
    const [text, st] = await Promise.all([readFile(file, "utf8"), stat(file)]);
    for (const c of parseVcards(text)) {
      const key = contactKey(c);
      const contactRef = `contacts:${key}`;
      const ref = `${contactRef}@${contactHash(c)}`;
      if (byRef.has(ref)) continue;
      // An existing person topic: linked by contact_ref, or an exact name/alias match.
      const linked = people.find((t) => t.meta.contact_ref === contactRef)
        ?? (c.name ? people.find((t) => [t.meta.title, t.meta.slug, ...(t.meta.aliases ?? [])].some((n) => normName(n) === normName(c.name!))) : undefined);
      const { uid, rev, note: rawNote, props, raw, given, family, ...fields } = c;
      const note = rawNote ? maskIds(rawNote) : undefined;
      byRef.set(ref, {
        ref,
        contact_ref: contactRef,
        date: vcardDate(rev ?? "") ?? st.mtime.toISOString().slice(0, 10),
        title: c.name ?? c.emails[0],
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
 * (SSNs, licenses, passports, KTNs...). Dates are kept. The encrypted contact
 * card keeps the original.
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
