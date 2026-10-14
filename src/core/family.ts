// Family: kin worked out from the people records' family relations (parent, child, spouse,
// sibling...), however far the links reach, and named the way people say them ("grandmother",
// "first cousin once removed", "sister-in-law", "stepson").
//
// Every family link is a short walk of steps: P (up to a parent), C (down to a child), S (across
// to a spouse or partner) and X (to an ex-spouse). A sibling is PC, a grandparent PP. A relative
// is the shortest walk from the person that reads as kinship: S? P* S? C* S? with at most one S
// (a spouse's parent, a parent's sibling's child, a sibling's spouse), or CP (a child's other
// parent). The walk's ups and downs name it; an S at the start makes an in-law ("mother-in-law",
// "stepson"), at the end a relative by marriage ("son-in-law", "stepmother"), in the middle a
// step-relative ("stepsister").
import type { Relation } from "./connections.ts";
import { normalizeGender, type Gender } from "./contact-record.ts";
import { nonPersonReason } from "./contacts-classify.ts";
import type { Topic } from "./types.ts";
import { localIso } from "./time.ts";
import type { LocalVault } from "./vault.ts";
import type { VaultReader } from "./union.ts";

export type { Gender };

/** Relation kinds that are family, as the steps from the record's person to the other. */
const KIND_STEPS: Record<string, { steps: string; mod?: "step" | "half"; gender?: Gender }> = {
  parent: { steps: "P" }, mother: { steps: "P", gender: "female" }, father: { steps: "P", gender: "male" },
  child: { steps: "C" }, son: { steps: "C", gender: "male" }, daughter: { steps: "C", gender: "female" },
  spouse: { steps: "S" }, husband: { steps: "S", gender: "male" }, wife: { steps: "S", gender: "female" }, partner: { steps: "S" },
  "ex-spouse": { steps: "X" },
  sibling: { steps: "PC" }, brother: { steps: "PC", gender: "male" }, sister: { steps: "PC", gender: "female" },
  "half-sibling": { steps: "PC", mod: "half" }, "step-sibling": { steps: "PC", mod: "step" },
  grandparent: { steps: "PP" }, grandchild: { steps: "CC" },
  "step-parent": { steps: "P", mod: "step" }, "step-child": { steps: "C", mod: "step" },
};

/** The family kinds a record can state (the editor's choices). */
export const FAMILY_KINDS = ["parent", "step-parent", "child", "step-child", "spouse", "partner", "ex-spouse", "sibling", "half-sibling", "step-sibling", "grandparent", "grandchild"] as const;
export type FamilyKind = (typeof FAMILY_KINDS)[number];

export function isFamilyKind(kind: string): boolean {
  return kind in KIND_STEPS;
}

/** The walk back: reversed, with ups and downs swapped (a parent's link to its child is C). */
const invert = (steps: string) => [...steps].reverse().map((s) => (s === "P" ? "C" : s === "C" ? "P" : s)).join("");

/** A person's `relationship` to the vault owner ("son", "grandmother (maternal)", "stepdaughter") as steps from the owner. */
function relationshipSteps(text: string): { steps: string; mod?: "step"; gender?: Gender } | undefined {
  const t = text.toLowerCase().replace(/\(.*?\)/g, "").replace(/^(my|birth|biological|adoptive)\s+/, "").trim();
  const step = /^step[- ]?/.test(t);
  const w = t.replace(/^step[- ]?/, "");
  const g = (f: string, m: string): Gender | undefined => (w === f ? "female" : w === m ? "male" : undefined);
  const as = (steps: string, gender?: Gender) => ({ steps, mod: step ? ("step" as const) : undefined, gender });
  if (/^(mother|father|mom|dad|parent)$/.test(w)) return as("P", /^(mother|mom)$/.test(w) ? "female" : w === "parent" ? undefined : "male");
  if (/^(son|daughter|child)$/.test(w)) return as("C", g("daughter", "son"));
  if (!step && /^(wife|husband|spouse|partner)$/.test(w)) return as("S", g("wife", "husband"));
  if (/^(brother|sister|sibling)$/.test(w)) return as("PC", g("sister", "brother"));
  if (!step && /^(grandmother|grandfather|grandparent)$/.test(w)) return as("PP", g("grandmother", "grandfather"));
  if (!step && /^(granddaughter|grandson|grandchild)$/.test(w)) return as("CC", g("granddaughter", "grandson"));
  return undefined;
}

/**
 * Gender words in a label or relationship ("Mother", "brother-in-law", "Mrs"): the first one that
 * names the person, so "Cameron's mother's husband" is male (possessives name someone else).
 */
function genderOf(text?: string): Gender | undefined {
  const t = (text ?? "").toLowerCase().replace(/\b[\w-]+(?:'s|s')(?=\W|$)/g, " ");
  const m = /\b(female|woman|mother|mom|wife|daughter|sister|aunt|niece|grandmother|granddaughter|mrs|ms|miss|male|man|father|dad|husband|son|brother|uncle|nephew|grandfather|grandson|mr)\b/.exec(t);
  if (!m) return undefined;
  return /^(female|woman|mother|mom|wife|daughter|sister|aunt|niece|grandmother|granddaughter|mrs|ms|miss)$/.test(m[1]) ? "female" : "male";
}

/** A family link between two people, from `from`'s side. */
export interface FamilyLink {
  to: string;
  steps: string;
  mod?: "step" | "half";
  /** The record that states it (removing it edits that record), unless it follows from a `relationship`. */
  on?: string;
  /** The stored relation's kind, as `on` states it. */
  kind: string;
  /** Follows from a person's `relationship` to the vault owner. */
  derived?: boolean;
}

export interface Kin {
  slug: string;
  title: string;
  /** "grandmother", "first cousin once removed", "sister-in-law"… */
  relation: string;
  /** Generations above the person (negative: below). */
  generation: number;
  /** The walk, in steps (P, C, S, X). */
  steps: string;
  /** The people the walk goes through, nearest first. */
  via: { slug: string; title: string }[];
  /** A recorded (or derived) link straight to the person. */
  direct: boolean;
  gender?: Gender;
}

export class FamilyGraph {
  readonly links = new Map<string, FamilyLink[]>();
  readonly people = new Map<string, Topic>();
  readonly gender = new Map<string, Gender>();
  /** People whose gender isn't recorded but follows from a name prefix, relation label or `relationship`. */
  readonly guessed = new Set<string>();
  /** The vault owner: the record with `relationship: self`. */
  readonly self?: string;

  constructor(topics: Topic[]) {
    for (const t of topics) if (t.meta.type === "people") this.people.set(t.meta.slug, t);
    const guess = new Map<string, Gender>();
    const hint = (slug: string, g?: Gender) => { if (g && !guess.has(slug)) guess.set(slug, g); };
    this.self = [...this.people.values()].find((t) => (t.meta as any).relationship === "self")?.meta.slug;
    for (const t of this.people.values()) {
      const slug = t.meta.slug;
      for (const r of (t.meta.relations ?? []) as Relation[]) {
        const k = KIND_STEPS[r?.kind];
        if (!k || !r.with || r.with === slug || !this.people.has(r.with)) continue;
        this.link(slug, { to: r.with, steps: k.steps, mod: k.mod, on: slug, kind: r.kind });
        hint(r.with, k.gender ?? genderOf(r.label));
      }
      const rel = (t.meta as any).relationship;
      if (this.self && slug !== this.self && typeof rel === "string") {
        const k = relationshipSteps(rel);
        if (k) this.link(this.self, { to: slug, steps: k.steps, mod: k.mod, kind: rel, derived: true });
        hint(slug, k?.gender ?? genderOf(rel));
      }
    }
    for (const t of this.people.values()) {
      const m: any = t.meta;
      const stated = normalizeGender(m.gender);
      const g = stated ?? normalizeGender(m.pronouns) ?? genderOf(m.name?.prefix) ?? guess.get(t.meta.slug);
      if (g) this.gender.set(t.meta.slug, g);
      if (g && !stated) this.guessed.add(t.meta.slug);
    }
  }

  /** Adds a link and its other side, unless the pair already has one with these steps. */
  private link(from: string, l: FamilyLink) {
    const back: FamilyLink = { ...l, to: from, steps: invert(l.steps) };
    if ((this.links.get(from) ?? []).some((x) => x.to === l.to && x.steps === l.steps)) return;
    if (!this.links.has(from)) this.links.set(from, []);
    if (!this.links.has(l.to)) this.links.set(l.to, []);
    this.links.get(from)!.push(l);
    this.links.get(l.to)!.push(back);
  }

  title(slug: string) {
    return this.people.get(slug)?.meta.title ?? slug;
  }

  /**
   * Everyone related to `slug` (every generation up and down, cousins and in-laws included, or
   * only within `depth` generations), by the shortest kinship walk, nearest first. A person is
   * walked from at most once per place in the grammar, so it's linear in the family's size.
   */
  kin(slug: string, depth = Infinity): Kin[] {
    if (!this.people.has(slug)) return [];
    // `sib`: the walk's last step was a full sibling, whose parents are the same people.
    type State = { at: string; steps: string; mods: Set<string>; via: string[]; first?: FamilyLink; sib?: boolean };
    const found = new Map<string, State>();
    const seen = new Set<string>();
    // A walk costs its steps; walks of equal cost go in the order they were found.
    const buckets: State[][] = [[{ at: slug, steps: "", mods: new Set(), via: [] }]];
    for (let cost = 0; cost < buckets.length; cost++) {
      for (const s of buckets[cost] ?? []) {
        const key = `${s.at}|${shape(s.steps)}${s.sib ? "b" : ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (s.at !== slug && !found.has(s.at)) found.set(s.at, s);
        for (const l of this.links.get(s.at) ?? []) {
          if (l.to === slug || s.via.includes(l.to)) continue;
          // A full sibling's parent (or sibling) is one's own: up then down then up is just up.
          const steps = s.sib && l.steps.startsWith("P") ? s.steps.slice(0, -1) + l.steps.slice(1) : s.steps + l.steps;
          if (!kinship(steps)) continue;
          const ups = count(steps, "P"), downs = count(steps, "C");
          if (ups > depth || downs > depth || (steps.includes("X") && steps !== "X")) continue;
          const mods = l.mod ? new Set([...s.mods, l.mod]) : s.mods;
          // A sibling's shortcut can come out shorter than the walk so far: it goes in the current bucket.
          (buckets[Math.max(steps.length, cost)] ??= []).push({ at: l.to, steps, mods, via: s.at === slug ? [] : [...s.via, s.at], first: s.first ?? l, sib: l.steps === "PC" && !l.mod });
        }
      }
    }
    const out: Kin[] = [];
    for (const [to, s] of found) {
      const direct = s.via.length === 0;
      const first = direct ? s.first : undefined;
      out.push({
        slug: to, title: this.title(to),
        relation: kinName(s.steps, {
          gender: this.gender.get(to),
          viaGender: s.via.map((v) => this.gender.get(v)),
          step: s.mods.has("step"), half: s.mods.has("half"),
          partner: direct && first?.kind === "partner",
        }),
        generation: count(s.steps, "P") - count(s.steps, "C"),
        steps: s.steps,
        via: s.via.map((v) => ({ slug: v, title: this.title(v) })),
        direct,
        gender: this.gender.get(to),
      });
    }
    return out.sort((a, b) => a.steps.length - b.steps.length || b.generation - a.generation || a.title.localeCompare(b.title));
  }
}

const count = (s: string, c: string) => [...s].filter((x) => x === c).length;
/** A walk's shape, for "been here this way already": where it is in the grammar. */
const shape = (steps: string) => `${steps.includes("C") ? "D" : "U"}${count(steps, "S")}${steps.startsWith("S") ? "s" : ""}${steps === "C" ? "c" : ""}`;
/** Walks that read as kinship. */
const kinship = (steps: string) => steps === "X" || steps === "CP" || (/^S?P*S?C*S?$/.test(steps) && count(steps, "S") <= 1);

const ORD = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
/** 11th, 21st, 22nd, 23rd… */
const ordinal = (n: number) => ORD[n] ?? `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const TIMES = ["", "once", "twice", "three times", "four times", "five times", "six times"];

/** One word in three genders: (neutral, female, male). */
function w(g: Gender | undefined, neutral: string, female: string, male: string) {
  return g === "female" ? female : g === "male" ? male : neutral;
}
const greats = (n: number) => "great-".repeat(Math.max(0, n));

/** The blood relative `ups` generations up and `downs` back down. */
function blood(ups: number, downs: number, g?: Gender): string {
  if (!ups && !downs) return "self";
  if (!downs) return ups === 1 ? w(g, "parent", "mother", "father") : `${greats(ups - 2)}${w(g, "grandparent", "grandmother", "grandfather")}`;
  if (!ups) return downs === 1 ? w(g, "child", "daughter", "son") : `${greats(downs - 2)}${w(g, "grandchild", "granddaughter", "grandson")}`;
  if (ups === 1 && downs === 1) return w(g, "sibling", "sister", "brother");
  if (downs === 1) return `${greats(ups - 2)}${w(g, "aunt or uncle", "aunt", "uncle")}`;
  if (ups === 1) return `${greats(downs - 2)}${w(g, "niece or nephew", "niece", "nephew")}`;
  const degree = Math.min(ups, downs) - 1, removed = Math.abs(ups - downs);
  return `${ordinal(degree)} cousin${removed ? ` ${TIMES[removed] ?? `${removed} times`} removed` : ""}`;
}

/** Names a kinship walk ("PPC" → aunt, "SP" → mother-in-law, "CS" → son-in-law). */
export function kinName(steps: string, o: { gender?: Gender; viaGender?: (Gender | undefined)[]; step?: boolean; half?: boolean; partner?: boolean } = {}): string {
  const g = o.gender;
  const spouse = (x?: Gender) => (o.partner ? "partner" : w(x, "spouse", "wife", "husband"));
  if (steps === "X") return `ex-${w(g, "spouse", "wife", "husband")}`;
  if (steps === "S") return spouse(g);
  if (steps === "CP") return "co-parent";
  const lead = steps.startsWith("S"), trail = steps.length > 1 && steps.endsWith("S");
  const core = steps.slice(lead ? 1 : 0, trail ? -1 : undefined);
  const mid = core.includes("S");
  const ups = count(core, "P"), downs = count(core, "C");
  const stepped = (name: string) => (o.step && !name.startsWith("step") ? `step${name}` : name);

  if (mid) return `step${blood(ups, downs, g).replace(/^step/, "")}`; // a parent's spouse's child
  if (lead) {
    if (ups === 1 && !downs) return `${w(g, "parent", "mother", "father")}-in-law`;
    if (ups === 1 && downs === 1) return `${w(g, "sibling", "sister", "brother")}-in-law`;
    if (!ups && downs) return `step${blood(0, downs, g)}`; // a spouse's child
    return `${spouse(o.viaGender?.[0])}'s ${blood(ups, downs, g)}`;
  }
  if (trail) {
    if (!ups && downs === 1) return `${w(g, "child", "daughter", "son")}-in-law`;
    if (ups === 1 && downs === 1) return `${w(g, "sibling", "sister", "brother")}-in-law`;
    if (ups && !downs) return `step${blood(ups, 0, g)}`; // a parent's spouse
    if (ups >= 2 && downs === 1) return `${blood(ups, 1, g)} by marriage`;
    return `${blood(ups, downs, o.viaGender?.at(-1))}'s ${spouse(g)}`;
  }
  const name = blood(ups, downs, g);
  if (o.half && ups === 1 && downs === 1) return `half-${name}`;
  return stepped(name);
}

/** The family graph of a vault's people. */
export function familyGraph(vault: VaultReader): FamilyGraph {
  return new FamilyGraph(vault.allTopics());
}

export interface GenderClue {
  slug: string;
  title: string;
  given?: string;
  prefix?: string;
  relationship?: string;
  /** What the family relations, name prefix or `relationship` suggest. */
  guess?: Gender;
}

/**
 * Records people's genders (`set`; a null gender clears one), then lists the people records
 * without one, with what might tell: their given name, name prefix, relationship and a guess
 * from family relations ("Mother", "brother", "Mrs").
 */
export async function genders(vault: LocalVault, o: { set?: { slug: string; gender: string | null }[]; limit?: number; offset?: number } = {}) {
  await vault.refresh();
  const set: { slug: string; gender: Gender | null; error?: string }[] = [];
  for (const s of o.set ?? []) {
    const t = vault.getTopic(s.slug);
    const g = normalizeGender(s.gender);
    if (!t || t.meta.type !== "people") { set.push({ slug: s.slug, gender: null, error: "not a person" }); continue; }
    if (!g && s.gender !== null && s.gender !== "") { set.push({ slug: s.slug, gender: null, error: `gender is "female" or "male" (got "${s.gender}")` }); continue; }
    const meta: any = { ...t.meta, updated: localIso() };
    if (g) meta.gender = g;
    else delete meta.gender;
    await vault.saveTopic({ ...t, meta });
    set.push({ slug: s.slug, gender: g ?? null });
  }
  const graph = new FamilyGraph(vault.allTopics());
  const people = [...graph.people.values()];
  // Records filed as people that aren't: no gender to guess, and a record to retype.
  const notPeople = people.map((t) => ({ slug: t.meta.slug, title: t.meta.title, reason: nonPersonReason(t.meta.title) })).filter((x) => x.reason);
  const skip = new Set(notPeople.map((x) => x.slug));
  const misfiled = vault.allTopics()
    .filter((t) => t.meta.type !== "people" && t.meta.type !== "pets" && (t.meta as any).gender !== undefined)
    .map((t) => ({ slug: t.meta.slug, type: t.meta.type, gender: (t.meta as any).gender }));
  const missing: GenderClue[] = people
    .filter((t) => !normalizeGender((t.meta as any).gender) && !skip.has(t.meta.slug))
    .sort((a, b) => a.meta.title.localeCompare(b.meta.title))
    .map((t) => {
      const m: any = t.meta;
      return {
        slug: m.slug, title: m.title, given: m.name?.given, prefix: m.name?.prefix,
        relationship: typeof m.relationship === "string" ? m.relationship : undefined,
        guess: graph.gender.get(m.slug),
      };
    });
  const offset = o.offset ?? 0;
  return {
    set: set.length ? set : undefined,
    people: people.length,
    recorded: people.length - missing.length,
    missing_total: missing.length,
    missing: missing.slice(offset, offset + (o.limit ?? 200)),
    not_people: notPeople.length ? notPeople : undefined,
    misfiled: misfiled.length ? misfiled : undefined,
    advice: notPeople.length || misfiled.length ? "not_people and misfiled look like records that aren't people: don't set a gender on them; retype_topic them (e.g. to orgs) and clear a gender on a non-person with upsert_topic fields.gender: null." : undefined,
  };
}
