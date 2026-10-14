import { readFile } from "node:fs/promises";
import YAML from "yaml";
import type { Contact } from "./contacts.ts";
import { atomicWrite, normName, slugify } from "./util.ts";
import type { LocalVault } from "./vault.ts";

/**
 * What an address book's labels, organization values and contacts really are, so the importer
 * doesn't turn everything into people and organizations:
 * - a label is an organization (Troop 158 → an orgs topic, members linked with member-of), a
 *   kind of person (Developers → a tag on each member), or unclear (→ a question, no guess);
 * - an organization value can be a trade or role rather than a company ("Plumber", "Attorney
 *   at Law") → a tag on the contact, not an orgs topic;
 * - a contact can be a business or an alert sender (→ orgs), or have no name at all (skipped).
 * The user's answers live in .llacer/research/contacts-map.yaml and always win.
 */

export type GroupKind = { as: "org" } | { as: "tag"; tag: string } | { as: "ignore" };
export type ContactKind = "people" | "orgs" | "skip";

export interface ContactsMap {
  /** Google Contacts label → org | tag | tag:<slug> | ignore */
  labels: Record<string, string>;
  /** A contact's organization value → org | tag | tag:<slug> | ignore */
  organizations: Record<string, string>;
  /** contact_ref or contact name → people | orgs | skip */
  contacts: Record<string, string>;
}

const mapPath = (vault: LocalVault) => vault.p(".llacer", "research", "contacts-map.yaml");

const HEADER = `# How import_contacts reads Google Contacts. Edit by hand, or pass \`classify\` to import_contacts.
# labels / organizations: org (an organization topic), tag (a tag on the contact; tag:<slug> names it), ignore.
# contacts (by contact_ref or name): people, orgs, or skip (never imported).
`;

export async function readContactsMap(vault: LocalVault): Promise<ContactsMap> {
  let raw: any = {};
  try { raw = YAML.parse(await readFile(mapPath(vault), "utf8")) ?? {}; } catch { /* none yet */ }
  const section = (x: unknown) => (x && typeof x === "object" ? Object.fromEntries(Object.entries(x as object).map(([k, v]) => [k, String(v)])) : {});
  return { labels: section(raw.labels), organizations: section(raw.organizations), contacts: section(raw.contacts) };
}

/** Adds answers to the map (validated), keeping the user's other entries. */
export async function updateContactsMap(vault: LocalVault, patch: Partial<ContactsMap>): Promise<ContactsMap> {
  const map = await readContactsMap(vault);
  for (const section of ["labels", "organizations"] as const) {
    for (const [k, v] of Object.entries(patch[section] ?? {})) {
      if (!parseGroupKind(v, k)) throw new Error(`${section}."${k}": use org, tag, tag:<slug> or ignore (got "${v}").`);
      map[section][k] = v;
    }
  }
  for (const [k, v] of Object.entries(patch.contacts ?? {})) {
    if (!["people", "orgs", "skip"].includes(v)) throw new Error(`contacts."${k}": use people, orgs or skip (got "${v}").`);
    map.contacts[k] = v;
  }
  await atomicWrite(mapPath(vault), HEADER + YAML.stringify(map));
  return map;
}

function parseGroupKind(v: string, name: string): GroupKind | undefined {
  const t = v.trim().toLowerCase();
  if (t === "org" || t === "orgs" || t === "organization") return { as: "org" };
  if (t === "ignore" || t === "skip") return { as: "ignore" };
  if (t === "tag") return { as: "tag", tag: slugify(name) };
  if (t.startsWith("tag:") && slugify(t.slice(4))) return { as: "tag", tag: t.slice(4).trim() };
  return undefined;
}

/** Case- and punctuation-insensitive lookup in a map section. */
function lookup(section: Record<string, string>, key: string): string | undefined {
  const n = normName(key);
  return Object.entries(section).find(([k]) => normName(k) === n)?.[1];
}

// --- Vocabulary -------------------------------------------------------------------------------

/** Words that make a label or organization value an organization. */
const ORG_MARKERS = /\b(troop|pack|crew|post|den|team|club|church|parish|ministry|congregation|school|elementary|academy|college|university|class of|scouts?|council|association|society|league|band|choir|orchestra|chapter|lodge|guild|union|committee|board|inc|llc|ltd|corp|corporation|company|co|group|foundation|hospital|clinic|department|dept|agency|firm|bank)\b|&|'s\b|\d/i;

/** Trades, professions and roles: a label or organization value made of these is a kind of person. */
const ROLES = new Set(`
  developer engineer programmer coder architect designer tester analyst administrator admin devops
  recruiter headhunter manager executive consultant contractor subcontractor freelancer
  plumber plumbing electrician electrical carpenter carpentry roofer roofing painter painting mason masonry
  landscaper landscaping gardener lawn handyman mechanic hvac welder welding paver pavers paving concrete
  flooring cleaner cleaning maid housekeeper exterminator pest inspector surveyor builder construction remodeling
  doctor physician dentist dental orthodontist surgeon nurse therapist chiropractor optometrist pharmacist
  vet veterinarian veterinary groomer trainer
  lawyer attorney paralegal notary accountant cpa bookkeeper tax advisor planner broker realtor agent
  insurance banker lender teacher tutor coach instructor professor babysitter nanny sitter caregiver
  photographer videographer musician dj caterer florist baker barber stylist hairdresser
  vendor supplier client customer neighbor coworker colleague classmate volunteer
`.trim().split(/\s+/));

/** Words that qualify a role ("Senior Software Developer", "Attorney at Law", "Brick Pavers"). */
const QUALIFIERS = new Set(`
  senior junior lead principal staff chief head assistant software web mobile it computer data
  real estate home building brick tile tree pool auto car general legal tax financial private personal
  services service repair supply at law and the of my for
`.trim().split(/\s+/));

const singular = (w: string) => (w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.endsWith("ses") || w.endsWith("xes") || w.endsWith("ches") ? w.slice(0, -2) : w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const isRole = (w: string) => ROLES.has(w) || ROLES.has(singular(w));

/**
 * The role words of a value that names a trade or a kind of person, or undefined when it reads
 * like a name. All words are roles or qualifiers, except that a place may follow ("Building
 * Inspector Tullahoma").
 */
function roleWords(value: string): string[] | undefined {
  if (ORG_MARKERS.test(value)) return undefined;
  const words = normName(value).split(" ").filter(Boolean);
  if (!words.length) return undefined;
  const known = (w: string) => isRole(w) || QUALIFIERS.has(w);
  const body = words.length >= 3 && !known(words.at(-1)!) ? words.slice(0, -1) : words;
  return body.every(known) && body.some(isRole) ? body : undefined;
}

/** A tag slug for a role value: its role words without a trailing place ("building-inspector"). */
const roleTag = (value: string) => slugify(roleWords(value)!.join(" "));

// --- Classification ---------------------------------------------------------------------------

/**
 * How a contact label is treated. `known_org`: an orgs topic for it already exists (an earlier
 * import or the user made it), which settles unclear labels in favor of the organization.
 */
export function classifyLabel(label: string, map: ContactsMap, knownOrg: boolean): GroupKind | { as: "ask" } {
  const answer = lookup(map.labels, label);
  if (answer) return parseGroupKind(answer, label) ?? { as: "ask" };
  if (roleWords(label)) return { as: "tag", tag: slugify(label) };
  if (ORG_MARKERS.test(label) || knownOrg) return { as: "org" };
  return { as: "ask" };
}

/** How a contact's organization value is treated: a company (org) or a trade/role (tag). */
export function classifyOrganization(value: string, map: ContactsMap): GroupKind {
  const answer = lookup(map.organizations, value);
  if (answer) return parseGroupKind(answer, value) ?? { as: "org" };
  return roleWords(value) ? { as: "tag", tag: roleTag(value) } : { as: "org" };
}

/** Names of senders and services that aren't people ("Home Depot Text Alerts", "Microsoft 2-Factor Authentication"). */
const SERVICE = /\b(alerts?|notifications?|support|help ?desk|customer (service|care)|service desk|2[- ]?factor|two[- ]factor|2fa|mfa|authentication|verification|verify|security codes?|one[- ]time|otp|no[- ]?reply|do not reply|billing|account services|text (alerts|messages)|hotline|reservations|appointments|dispatch|pharmacy|voicemail)\b/i;

/** A display name that is really an email address or phone number is no name: it must not become a title. */
export function isRealName(name: string | undefined): name is string {
  if (!name?.trim()) return false;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(name)) return false;
  // A phone number ("555-555-0100 ext 12") has no letters besides an extension marker.
  return /\p{L}/u.test(name.replace(/\b(ext|x)\b/gi, ""));
}

/** Why a name isn't a person's, or undefined when it may well be one. */
export function nonPersonReason(name: string | undefined): string | undefined {
  if (!isRealName(name)) return "no name, only a phone number or email";
  if (SERVICE.test(name)) return "a service or alert sender";
  return undefined;
}

/** Whether a contact is a person, an organization, or not worth a record. */
export function classifyContact(c: Contact, ref: string, map: ContactsMap, isOrgCard: boolean): { kind: ContactKind; reason?: string } {
  const answer = lookup(map.contacts, ref) ?? (c.name ? lookup(map.contacts, c.name) : undefined);
  if (answer === "people" || answer === "orgs" || answer === "skip") return { kind: answer, reason: "contacts-map.yaml" };
  if (isOrgCard) return { kind: "orgs" };
  const name = isRealName(c.name) ? c.name : undefined;
  if (!name) return isRealName(c.org) ? { kind: "orgs", reason: "named only by its organization" } : { kind: "skip", reason: "no name, only a phone number or email" };
  if (SERVICE.test(name)) return { kind: "orgs", reason: "a service or alert sender" };
  return { kind: "people" };
}
