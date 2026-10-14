// The family tree behind Explore's Family lens (/api/family/*): a person's relatives a few
// generations out with how each is related, the links between them to draw, and the editor's
// writes (add or remove a parent, spouse, sibling or child; a new person; a person's gender).
// A link is stored once, on the record the editor was working from; the other side follows.
import type { Relation } from "../core/connections.ts";
import { FAMILY_KINDS, FamilyGraph, isFamilyKind, type FamilyKind } from "../core/family.ts";
import { localIso } from "../core/time.ts";
import type { Topic } from "../core/types.ts";
import { slugify } from "../core/util.ts";
import type { LocalVault } from "../core/vault.ts";
import type { VaultReader } from "../core/union.ts";
import type { FamilyLinkView, FamilyPerson, FamilyTreeResponse } from "../shared/api.ts";

export class FamilyError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const year = (d: unknown) => (typeof d === "string" && /^\d{4}/.test(d) ? d.slice(0, 4) : undefined);

function lifespan(t: Topic): Pick<FamilyPerson, "born" | "died"> {
  const m: any = t.meta;
  const dates = (m.dates ?? []) as { label?: string; date?: string }[];
  return {
    born: year(m.birthday) ?? year(dates.find((d) => /birth|born/i.test(d.label ?? ""))?.date),
    died: year(dates.find((d) => /death|died|passed/i.test(d.label ?? ""))?.date),
  };
}

/** How a link's steps draw: a = the elder for parent and grandparent links. */
function linkView(from: string, l: { to: string; steps: string; mod?: string; on?: string; kind: string; derived?: boolean }): FamilyLinkView | undefined {
  const base = { on: l.on, kind: l.kind, derived: l.derived || undefined, mod: l.mod as FamilyLinkView["mod"] };
  switch (l.steps) {
    case "P": return { a: l.to, b: from, type: "parent", ...base };
    case "C": return { a: from, b: l.to, type: "parent", ...base };
    case "PP": return { a: l.to, b: from, type: "grandparent", ...base };
    case "CC": return { a: from, b: l.to, type: "grandparent", ...base };
    case "S": return { a: from, b: l.to, type: "spouse", ...base };
    case "X": return { a: from, b: l.to, type: "ex-spouse", ...base };
    case "PC": return { a: from, b: l.to, type: "sibling", ...base };
  }
  return undefined;
}

/** The vault owner's record (relationship: self), if any. */
export function selfSlug(vault: VaultReader): string | undefined {
  return vault.allTopics().find((t) => t.meta.type === "people" && (t.meta as any).relationship === "self")?.meta.slug;
}

/** `slug`'s family tree: every relative, however many generations away, and the links between them. */
export function familyTree(vault: VaultReader, slug: string): FamilyTreeResponse | null {
  const t = vault.getTopic(slug);
  if (!t || t.meta.type !== "people") return null;
  const g = new FamilyGraph(vault.allTopics());
  const kin = g.kin(slug);
  const people: FamilyPerson[] = [
    { slug, title: t.meta.title, relation: "self", generation: 0, gender: g.gender.get(slug), focus: true, ...lifespan(t) },
    ...kin.map((k) => ({
      slug: k.slug, title: k.title, relation: k.relation, generation: k.generation, gender: k.gender,
      via: k.via.length ? k.via.map((v) => v.title) : undefined, ...lifespan(g.people.get(k.slug)!),
    })),
  ];
  const inTree = new Set(people.map((p) => p.slug));
  const links: FamilyLinkView[] = [];
  const seen = new Set<string>();
  for (const p of inTree) {
    for (const l of g.links.get(p) ?? []) {
      if (!inTree.has(l.to)) continue;
      const v = linkView(p, l);
      if (!v) continue;
      const key = v.type === "parent" || v.type === "grandparent" ? `${v.type}|${v.a}|${v.b}` : `${v.type}|${[v.a, v.b].sort().join("|")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push(v);
    }
  }
  return { focus: slug, self: g.self, people, links, kinds: [...FAMILY_KINDS] };
}

/** `slug`'s ancestors (up) or descendants (down), through recorded links. */
function lineage(g: FamilyGraph, slug: string, dir: "P" | "C"): Set<string> {
  const out = new Set<string>();
  const queue = [slug];
  while (queue.length) {
    const at = queue.shift()!;
    for (const l of g.links.get(at) ?? []) {
      if (l.steps.length && [...l.steps].every((s) => s === dir) && !out.has(l.to)) {
        out.add(l.to);
        queue.push(l.to);
      }
    }
  }
  return out;
}

function person(vault: LocalVault, slug: string): Topic {
  const t = vault.getTopic(slug);
  if (!t) throw new FamilyError(404, `There's no record "${slug}".`);
  if (t.meta.type !== "people") throw new FamilyError(400, `${t.meta.title} isn't a person.`);
  return t;
}

async function save(vault: LocalVault, t: Topic, meta: Record<string, any>) {
  const next: Record<string, any> = { ...t.meta, ...meta, updated: localIso() };
  for (const k of Object.keys(meta)) if (next[k] === undefined) delete next[k];
  await vault.saveTopic({ ...t, meta: next as Topic["meta"] });
}

/** A new person's record, under a slug no other record has. */
async function newPerson(vault: LocalVault, p: { title?: unknown; gender?: unknown }): Promise<string> {
  const title = typeof p.title === "string" ? p.title.trim().slice(0, 120) : "";
  if (!title) throw new FamilyError(400, "Give the new person a name.");
  const base = slugify(title, 80);
  let slug = base;
  for (let i = 2; vault.getTopic(slug); i++) slug = `${base}-${i}`;
  const gender = p.gender === "female" || p.gender === "male" ? p.gender : undefined;
  await vault.upsertTopic({ type: "people", slug, title, fields: gender ? { gender } : {} });
  return slug;
}

/**
 * Records that `other` is `person`'s <kind> (or a new person is), on `person`'s record. Refuses
 * a link the pair already has and one that would make someone their own ancestor.
 */
export async function addFamilyLink(vault: LocalVault, b: { person?: unknown; kind?: unknown; other?: unknown; new_person?: { title?: unknown; gender?: unknown } }) {
  await vault.refresh();
  const kind = String(b.kind ?? "") as FamilyKind;
  if (!FAMILY_KINDS.includes(kind)) throw new FamilyError(400, `Pick one of: ${FAMILY_KINDS.join(", ")}.`);
  const me = person(vault, String(b.person ?? ""));
  let other: string;
  if (b.new_person) other = await newPerson(vault, b.new_person);
  else other = person(vault, String(b.other ?? "")).meta.slug;
  if (other === me.meta.slug) throw new FamilyError(400, "Someone can't be their own relative.");

  const g = new FamilyGraph(vault.allTopics());
  const steps = { parent: "P", "step-parent": "P", grandparent: "PP", child: "C", "step-child": "C", grandchild: "CC" }[kind as string];
  const existing = (g.links.get(me.meta.slug) ?? []).find((l) => l.to === other && !l.derived);
  if (existing) throw new FamilyError(409, `${g.title(other)} is already linked to ${me.meta.title} (${existing.kind}). Remove that first to change it.`);
  if (steps?.startsWith("P") && lineage(g, me.meta.slug, "C").has(other)) throw new FamilyError(400, `${g.title(other)} is ${me.meta.title}'s descendant, so can't be their ${kind}.`);
  if (steps?.startsWith("C") && lineage(g, me.meta.slug, "P").has(other)) throw new FamilyError(400, `${g.title(other)} is ${me.meta.title}'s ancestor, so can't be their ${kind}.`);

  const fresh = vault.getTopic(me.meta.slug)!;
  const relations: Relation[] = [...((fresh.meta.relations ?? []) as Relation[]), { kind, with: other }];
  await save(vault, fresh, { relations });
  return { person: me.meta.slug, kind, other, created: !!b.new_person };
}

/** Removes the family relation `on`'s record states about `with`. */
export async function removeFamilyLink(vault: LocalVault, b: { on?: unknown; kind?: unknown; with?: unknown }) {
  await vault.refresh();
  const t = person(vault, String(b.on ?? ""));
  const kind = String(b.kind ?? ""), other = String(b.with ?? "");
  if (!isFamilyKind(kind)) throw new FamilyError(400, "Only family relations are edited here.");
  const relations = (t.meta.relations ?? []) as Relation[];
  const keep = relations.filter((r) => !(r.kind === kind && r.with === other));
  if (keep.length === relations.length) throw new FamilyError(404, `${t.meta.title}'s record doesn't name ${other} as ${kind}.`);
  await save(vault, t, { relations: keep.length ? keep : undefined });
  return { on: t.meta.slug, kind, with: other, removed: relations.length - keep.length };
}

/** Sets (or, with none, clears) a person's gender: it picks "mother" over "parent". */
export async function setGender(vault: LocalVault, slug: string, gender: unknown) {
  await vault.refresh();
  const t = person(vault, slug);
  const g = gender === "female" || gender === "male" ? gender : undefined;
  await save(vault, t, { gender: g });
  return { slug, gender: g ?? null };
}
