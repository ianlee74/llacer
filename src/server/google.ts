// Reads a connected Google account for research (src/server/research.ts): threads and events by
// dates, one thread's text, and the address book. It only reads, through the pinned addresses of
// account-api.ts, and makes what it read safe to pass on: plain text, no web addresses (a sign-in or
// reset link never leaves the PC), cut to size, no attachments.
import type { Candidate } from "../core/research.ts";
import { localIso } from "../core/time.ts";
import { oneLine, uniq } from "../core/util.ts";
import type { AccountSourceId, ConnectorId } from "../shared/api.ts";
import { AccountApiError } from "./account-api.ts";
import { noLinks } from "./research-mcp.ts";

/** Reads one address with the account's token. */
export type Get = (address: string) => Promise<any>;

/** Something in a stretch of dates, before it's looked at. */
export interface Found {
  ref: string;
  /** Every ref it may be in the ledger under: a repeating event can be there as the series or the one event, dated in either time zone. */
  forms: string[];
  id: string;
  event?: any;
}

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/threads";
const CALENDAR = "https://www.googleapis.com/calendar/v3";
const PEOPLE = "https://people.googleapis.com/v1";

const MESSAGES = 10;
const MESSAGE_CHARS = 6_000;
const THREAD_CHARS = 12_000;
const DESCRIPTION_CHARS = 1_000;
const NAMES = 20;
/** Requests at once, for a batch of threads. */
const AT_ONCE = 5;
/** Pages of old events to look through for one that counts. */
const OLDER_PAGES = 8;

const url = (base: string, q: Record<string, string | number | boolean | undefined>) =>
  `${base}?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`;

const missing = (err: unknown) => err instanceof AccountApiError && (err.status === 404 || err.status === 410);

export class GoogleReader {
  private get: Get;
  constructor(get: Get) { this.get = get; }

  /** Every page's items, until `enough`. */
  private async *pages(base: string, q: Record<string, string | number | boolean>, list: string): AsyncGenerator<any[]> {
    let pageToken: string | undefined;
    do {
      const page = await this.get(url(base, { ...q, pageToken }));
      yield Array.isArray(page?.[list]) ? page[list] : [];
      pageToken = page?.nextPageToken || undefined;
    } while (pageToken);
  }

  /** One small read, to see whether it works. */
  async check(source: AccountSourceId): Promise<void> {
    if (source === "gmail") await this.get(url(GMAIL, { maxResults: 1 }));
    else if (source === "calendar") await this.get(url(`${CALENDAR}/users/me/calendarList`, { maxResults: 1 }));
    else await this.get(url(`${PEOPLE}/people/me/connections`, { pageSize: 1, personFields: "names" }));
  }

  /** Everything between two times, newest first. `prefix` goes in the refs of an account that isn't the ledger's first. */
  async list(source: ConnectorId, from: string, to: string, prefix = ""): Promise<Found[]> {
    if (source === "gmail") {
      const ids = new Set<string>();
      for await (const threads of this.pages(GMAIL, { q: `after:${seconds(from)} before:${seconds(to)} ${NOT_MAIL}`, maxResults: 500 }, "threads")) for (const t of threads) ids.add(String(t.id));
      return [...ids].map((id) => ({ id, ref: `gmail:${prefix}${id}`, forms: [`gmail:${prefix}${id}`] }));
    }
    const found = new Map<string, Found>();
    for (const calendar of await this.calendars()) {
      for await (const events of this.events(calendar, { timeMin: utc(from), timeMax: utc(to) })) {
        for (const e of events) {
          const f = eventFound(e, prefix);
          if (Date.parse(startOf(e)) < Date.parse(to) && !found.has(f.ref)) found.set(f.ref, f); // one in two of the user's calendars is there once
        }
      }
    }
    return [...found.values()].sort((a, b) => Date.parse(startOf(b.event)) - Date.parse(startOf(a.event)));
  }

  /** Whether there's anything at all before a time. */
  async older(source: ConnectorId, before: string): Promise<boolean> {
    if (source === "gmail") {
      for await (const threads of this.pages(GMAIL, { q: `before:${seconds(before)} ${NOT_MAIL}`, maxResults: 1 }, "threads")) if (threads.length) return true;
      return false;
    }
    for (const calendar of await this.calendars()) {
      let pages = 0;
      for await (const events of this.events(calendar, { timeMax: utc(before) })) if (events.length || ++pages >= OLDER_PAGES) return true;
    }
    return false;
  }

  /** The items as the model sees them; `gone`: refs of what was deleted since it was listed. */
  async preview(source: ConnectorId, found: Found[], window: { from: string; to: string }): Promise<{ items: Candidate[]; gone: string[] }> {
    if (source === "calendar") return { items: found.map((f) => eventItem(f)), gone: [] };
    const items: (Candidate | null)[] = [];
    for (let i = 0; i < found.length; i += AT_ONCE) items.push(...await Promise.all(found.slice(i, i + AT_ONCE).map((f) => this.threadItem(f, window))));
    return { items: items.filter((x) => x !== null), gone: found.filter((_, i) => !items[i]).map((f) => f.ref) };
  }

  private async threadItem(f: Found, window: { from: string; to: string }): Promise<Candidate | null> {
    const q = new URLSearchParams({ format: "metadata", fields: "messages(id,internalDate,labelIds,snippet,payload/headers)" });
    for (const h of ["From", "To", "Cc", "Subject"]) q.append("metadataHeaders", h);
    const thread = await this.get(`${GMAIL}/${f.id}?${q}`).catch((err) => { if (missing(err)) return null; throw err; });
    const messages = sent(thread);
    if (!messages.length) return null;
    const m = messages.find((x) => at(x) >= Date.parse(window.from) && at(x) < Date.parse(window.to) && !isDraft(x)) ?? messages[0];
    return {
      ref: f.ref, date: localIso(new Date(at(m))), title: line(header(m, "Subject")) || "(no subject)", from: names(header(m, "From")).join(", "),
      to: names([header(m, "To"), header(m, "Cc")].filter(Boolean).join(", ")), messages: messages.length,
      ...(isDraft(m) ? { draft: true } : {}), preview: line(entities(String(m.snippet ?? ""))),
    };
  }

  /** One thread's text: its newest messages, newest first. */
  async open(id: string): Promise<string> {
    const thread = await this.get(url(`${GMAIL}/${id}`, { format: "full" })).catch((err) => { if (missing(err)) throw new Error("This email isn't there any more."); throw err; });
    const messages = sent(thread);
    if (!messages.length) return "(empty)";
    const parts = messages.slice(0, MESSAGES).map((m) => [
      `--- ${localIso(new Date(at(m))).slice(0, 16).replace("T", " ")}, from ${names(header(m, "From")).join(", ") || "unknown"} to ${names(header(m, "To")).join(", ") || "unknown"}${isDraft(m) ? " (a draft, not sent)" : ""}`,
      cut(prose(bodyOf(m.payload)), MESSAGE_CHARS) || "(no text)",
    ].join("\n"));
    const head = `${line(header(messages[0], "Subject")) || "(no subject)"}: ${messages.length > MESSAGES ? `the newest ${MESSAGES} of ${messages.length} messages` : messages.length === 1 ? "1 message" : `${messages.length} messages`}, newest first.`;
    return cut([head, ...parts].join("\n\n"), THREAD_CHARS);
  }

  /**
   * Whether refs that research noted before are from this account. Thread ids belong to one mailbox, so
   * one is enough. An invitation has the same id in every guest's calendar, so there it takes more than half.
   */
  async knows(source: ConnectorId, refs: string[]): Promise<boolean> {
    const ids = uniq(refs.map((r) => (source === "gmail" ? /^gmail:([\w-]+)$/ : /^calendar:([^\s:]+):\d{4}-\d\d-\d\d$/).exec(r)?.[1]).filter((x): x is string => !!x));
    const isThere = (address: string) => this.get(address).then(() => true, (err) => {
      if (missing(err) || (err instanceof AccountApiError && err.status === 400)) return false; // 400: not an id of its
      throw err;
    });
    const calendars = source === "calendar" ? await this.calendars() : [];
    let known = 0;
    for (const id of ids) {
      if (source === "gmail") {
        if (await isThere(url(`${GMAIL}/${id}`, { format: "minimal", fields: "id" }))) return true;
        continue;
      }
      for (const c of calendars) if (await isThere(url(`${CALENDAR}/calendars/${encodeURIComponent(c)}/events/${encodeURIComponent(id)}`, { fields: "id" }))) { known++; break; }
    }
    return known > ids.length / 2;
  }

  /** The calendars the user owns. */
  private async calendars(): Promise<string[]> {
    const ids: string[] = [];
    for await (const list of this.pages(`${CALENDAR}/users/me/calendarList`, { minAccessRole: "owner", maxResults: 250 }, "items")) {
      for (const c of list) if (c.accessRole === "owner" && !c.deleted) ids.push(String(c.id));
    }
    return ids;
  }

  /** A calendar's events, each of a repeating one by itself, without what didn't happen or isn't one. */
  private async *events(calendar: string, span: { timeMin?: string; timeMax: string }): AsyncGenerator<any[]> {
    for await (const events of this.pages(`${CALENDAR}/calendars/${encodeURIComponent(calendar)}/events`, { ...span, singleEvents: true, orderBy: "startTime", maxResults: 250 }, "items")) {
      yield events.filter((e) => startOf(e) && e.status !== "cancelled" && e.eventType !== "birthday" && e.eventType !== "workingLocation" && answerOf(e) !== "declined");
    }
  }

  /** The address book ("My contacts"), each person as the vCard Google would export. */
  async vcards(): Promise<string[]> {
    const groups = new Map<string, string>();
    for await (const list of this.pages(`${PEOPLE}/contactGroups`, { pageSize: 1000 }, "contactGroups")) for (const g of list) groups.set(g.resourceName, g.name);
    const cards: string[] = [];
    for await (const list of this.pages(`${PEOPLE}/people/me/connections`, { personFields: PERSON_FIELDS, sources: "READ_SOURCE_TYPE_CONTACT", pageSize: 1000 }, "connections")) {
      for (const p of list) cards.push(personVcard(p, groups));
    }
    return cards;
  }
}

// --- Gmail ------------------------------------------------------------------------------------------
const NOT_MAIL = "-category:promotions -category:social -in:spam -in:trash";
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const utc = (iso: string) => new Date(Date.parse(iso)).toISOString();
const at = (m: any) => Number(m.internalDate) || 0;
const isDraft = (m: any) => !!m.labelIds?.includes("DRAFT");
const sent = (thread: any): any[] => (Array.isArray(thread?.messages) ? [...thread.messages].filter((m) => !m.labelIds?.some((l: string) => l === "TRASH" || l === "SPAM")).sort((a, b) => at(b) - at(a)) : []);
const header = (m: any, name: string): string => String(m.payload?.headers?.find((h: any) => String(h.name).toLowerCase() === name.toLowerCase())?.value ?? "");

/** Who's in an address header: their names, or the address of one without. */
export function names(value: string): string[] {
  const out: string[] = [];
  let name = "", address = "", quoted = false, inside = false;
  const add = () => {
    const who = line(name).replace(/^'|'$/g, "") || line(address);
    if (who && !out.includes(who)) out.push(who);
    name = address = "";
    inside = false;
  };
  for (const ch of value.slice(0, 5_000)) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) add();
    else if (ch === "<" && !quoted) inside = true;
    else if (ch === ">" && !quoted) inside = false;
    else if (inside) address += ch;
    else name += ch;
  }
  add();
  return out.length > NAMES ? [...out.slice(0, NAMES), `and ${out.length - NAMES} more`] : out;
}

/** A message's words: its plain text, else its HTML as text. Attachments aren't looked at. */
function bodyOf(payload: any): string {
  const plain: string[] = [], html: string[] = [];
  const walk = (p: any, depth: number) => {
    if (!p || p.filename || depth > 20 || p.mimeType === "message/rfc822") return;
    if (p.body?.data && p.mimeType === "text/plain") plain.push(decode(p));
    else if (p.body?.data && p.mimeType === "text/html") html.push(decode(p));
    for (const x of p.parts ?? []) walk(x, depth + 1);
  };
  walk(payload, 0);
  return plain.some((t) => t.trim()) ? plain.join("\n\n") : html.map(htmlText).join("\n\n");
}

/** A part's text: UTF-8, else what its header says it is. */
function decode(part: any): string {
  const bytes = Buffer.from(String(part.body.data), "base64url");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
  const type = String(part.headers?.find((h: any) => String(h.name).toLowerCase() === "content-type")?.value ?? "");
  try { return new TextDecoder(/charset="?([\w.:-]+)/i.exec(type)?.[1] ?? "windows-1252").decode(bytes); } catch { return bytes.toString("latin1"); }
}

const HIDDEN = new Set(["script", "style", "head", "title", "template", "noscript"]);
const BREAKS = new Set(["br", "p", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "ul", "ol", "blockquote", "hr"]);

/** HTML as text. It goes through it once, whatever is in it: the sender chose it. */
export function htmlText(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  for (let i = 0; i < html.length;) {
    const lt = html.indexOf("<", i);
    out += html.slice(i, lt < 0 ? undefined : lt);
    if (lt < 0) break;
    if (lower.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (!/[a-z/!?]/.test(lower[lt + 1] ?? "")) { out += "<"; i = lt + 1; continue; } // "a < b"
    const gt = html.indexOf(">", lt);
    if (gt < 0) break;
    const tag = /^<\/?([a-z0-9]+)/.exec(lower.slice(lt, lt + 14))?.[1] ?? "";
    i = gt + 1;
    if (HIDDEN.has(tag) && lower[lt + 1] !== "/") {
      const end = lower.indexOf(`</${tag}`, i);
      if (end < 0) break;
      i = end;
    } else if (BREAKS.has(tag)) out += "\n";
    else if (tag === "td" || tag === "th") out += " ";
  }
  return entities(out);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", euro: "€", zwnj: "" };
const entities = (text: string) => text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, dec, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
});

/** Text without web addresses: also one in angle brackets over several lines, and one without its https://. */
const unlinked = (text: string) => noLinks(text.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "").replace(/<\s*[a-z][a-z0-9+.-]{1,20}:\/\/[^<>]{0,2000}>/gi, "(link left out)"))
  .replace(/\b(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}(?::\d{1,5})?[/?#]\S*/gi, "(link left out)");
/** Cut well before the links go, so a long text isn't gone through whole; the callers cut it to size. */
const prose = (text: string) => unlinked(text.slice(0, 3 * MESSAGE_CHARS)).replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
const line = (text: string, max = 300) => oneLine(unlinked(text.slice(0, 4 * max)), max);
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}\n(cut here)` : text);

// --- Google Calendar --------------------------------------------------------------------------------
const startOf = (e: any): string => String(e?.start?.dateTime ?? (e?.start?.date ? `${e.start.date}T00:00:00` : ""));
const answerOf = (e: any): string | undefined => e.attendees?.find((a: any) => a.self)?.responseStatus;

function eventFound(e: any, prefix: string): Found {
  const start = startOf(e), t = new Date(Date.parse(start));
  const days = e.start.date ? [e.start.date] : uniq([start.slice(0, 10), t.toISOString().slice(0, 10), localIso(t).slice(0, 10)]);
  const ids = uniq([e.id, e.recurringEventId].filter(Boolean).map(String));
  const forms = ids.flatMap((id) => days.map((day) => `calendar:${prefix}${id}:${day}`));
  return { id: String(e.id), ref: forms[0], forms, event: e };
}

function eventItem({ ref, event: e }: Found): Candidate {
  const people = (e.attendees ?? []).filter((a: any) => !a.self && !a.resource).map((a: any) => line(String(a.displayName ?? a.email ?? "")));
  const answer = answerOf(e);
  const description = cut(prose(htmlText(String(e.description ?? "").slice(0, 20_000))), DESCRIPTION_CHARS);
  return {
    ref, date: startOf(e).slice(0, e.start.date ? 10 : undefined), title: line(String(e.summary ?? "")) || "(no title)", end: e.end?.dateTime ?? e.end?.date,
    ...(e.start.date ? { all_day: true } : {}), ...(e.location ? { place: line(String(e.location)) } : {}),
    ...(people.length ? { with: people.length > NAMES ? [...people.slice(0, NAMES), `and ${people.length - NAMES} more`] : people } : {}),
    ...(answer ? { answer: answer === "needsAction" ? "not answered" : answer } : {}), ...(e.recurringEventId ? { repeats: true } : {}), ...(description ? { description } : {}),
  };
}

// --- Google Contacts --------------------------------------------------------------------------------
const PERSON_FIELDS = "names,nicknames,emailAddresses,phoneNumbers,addresses,organizations,birthdays,events,relations,biographies,urls,imClients,sipAddresses,userDefined,memberships,photos,fileAses";
const PHONE_TYPES: Record<string, string[]> = { home: ["HOME"], work: ["WORK"], mobile: ["CELL"], main: ["MAIN"], pager: ["PAGER"], homeFax: ["HOME", "FAX"], workFax: ["WORK", "FAX"] };

const escape = (v: unknown) => String(v ?? "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");

/**
 * A person from the People API as the vCard Google Contacts would export, so the importer
 * (src/core/contacts-import.ts) finds the same keys, labels and values either way. No UID: an
 * export has none, and with one the records made from an export wouldn't match.
 */
export function personVcard(p: any, groups: Map<string, string>): string {
  const all = (field: string): any[] => (Array.isArray(p[field]) ? p[field] : []).filter((x: any) => !x.metadata?.source?.type || x.metadata.source.type === "CONTACT");
  const lines = ["BEGIN:VCARD", "VERSION:3.0"];
  let item = 0;
  const labeled = (prop: string, value: string, label: string) => { item++; lines.push(`item${item}.${prop}:${value}`, `item${item}.X-ABLabel:${escape(label)}`); };
  /** One with a type of Google's own, or a label the user typed. */
  const typed = (prop: string, value: string, type: string | undefined, known = PHONE_TYPES) => {
    const types = known[type ?? ""];
    if (type && !types && type !== "other") return labeled(prop, value, type);
    lines.push(`${[prop, ...(types ?? []).map((t) => `TYPE=${t}`)].join(";")}:${value}`);
  };
  /** Google's own labels as an export writes them. */
  const builtIn = (x: any) => (x.type && x.formattedType && x.type.toLowerCase() === x.formattedType.toLowerCase() ? `_$!<${x.formattedType}>!$_` : x.formattedType ?? x.type ?? "");
  const date = (d: any) => (d?.month && d.day ? `${d.year ? String(d.year).padStart(4, "0") : "-"}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}` : undefined);

  const [n] = all("names");
  if (n?.displayName) lines.push(`FN:${escape(n.displayName)}`);
  if (n) lines.push(`N:${[n.familyName, n.givenName, n.middleName, n.honorificPrefix, n.honorificSuffix].map(escape).join(";")}`);
  if (n?.phoneticGivenName) lines.push(`X-PHONETIC-FIRST-NAME:${escape(n.phoneticGivenName)}`);
  if (n?.phoneticFamilyName) lines.push(`X-PHONETIC-LAST-NAME:${escape(n.phoneticFamilyName)}`);
  for (const x of all("fileAses").slice(0, 1)) lines.push(`X-FILE-AS:${escape(x.value)}`);
  for (const x of all("nicknames").slice(0, 1)) lines.push(`NICKNAME:${escape(x.value)}`);
  for (const x of all("emailAddresses")) typed("EMAIL;TYPE=INTERNET", escape(x.value), x.type);
  for (const x of all("phoneNumbers")) typed("TEL", escape(x.value), x.type);
  for (const x of all("addresses")) typed("ADR", [x.poBox, x.extendedAddress, x.streetAddress, x.city, x.region, x.postalCode, x.country ?? x.countryCode].map(escape).join(";"), x.type);
  for (const x of all("organizations").slice(0, 1)) {
    if (x.name || x.department) lines.push(`ORG:${[x.name, x.department].filter((v, i) => i === 0 || v).map(escape).join(";")}`);
    if (x.title) lines.push(`TITLE:${escape(x.title)}`);
  }
  for (const x of all("birthdays").slice(0, 1)) { const d = date(x.date); if (d) lines.push(`BDAY:${d}`); }
  for (const x of all("events")) { const d = date(x.date); if (d) labeled("X-ABDATE", d, builtIn(x)); }
  for (const x of all("relations")) labeled("X-ABRELATEDNAMES", escape(x.person), builtIn(x));
  for (const x of all("urls")) typed("URL", escape(x.value), x.type);
  for (const x of all("imClients")) lines.push(`IMPP${x.protocol ? `;TYPE=${String(x.protocol).replace(/[^\w-]/g, "")}` : ""}:${escape(x.username)}`);
  for (const x of all("sipAddresses")) lines.push(`X-SIP:${escape(x.value)}`);
  for (const x of all("userDefined")) labeled("X-CUSTOM", escape(x.value), String(x.key ?? ""));
  for (const x of all("photos").slice(0, 1)) if (x.url && !x.default) lines.push(`PHOTO:${x.url}`);
  for (const x of all("biographies").slice(0, 1)) lines.push(`NOTE:${escape(x.value)}`);
  const labels = all("memberships").map((m) => groups.get(m.contactGroupMembership?.contactGroupResourceName)).filter((g): g is string => !!g);
  if (labels.length) lines.push(`CATEGORIES:${labels.map(escape).join(",")}`);
  return [...lines, "END:VCARD"].join("\r\n");
}
