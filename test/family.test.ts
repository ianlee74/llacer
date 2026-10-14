import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { FamilyGraph, genders, kinName } from "../src/core/family.ts";
import { normalizeGender } from "../src/core/contact-record.ts";
import { addFamilyLink, familyTree, removeFamilyLink, setGender } from "../src/server/family.ts";
import type { LocalVault } from "../src/core/vault.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { LlacerServer } from "../src/server/server.ts";

/** Four generations: the grandparents, their children (Mom and Uncle Bob), their children, and on down. */
async function seedFamily(v: LocalVault) {
  const person = (slug: string, title: string, fields: Record<string, any> = {}) => v.upsertTopic({ type: "people", slug, title, fields });
  const rel = (kind: string, slug: string, label?: string) => ({ kind, with: slug, ...(label ? { label } : {}) });
  await person("gggm", "Great-great-grandma Ada", { gender: "female" });
  await person("ggm", "Great-grandma Bea", { gender: "female", relations: [rel("parent", "gggm")] });
  await person("gm", "Grandma Cora", { relations: [rel("parent", "ggm")] });
  await person("gp", "Grandpa Dan", { gender: "male", relations: [rel("spouse", "gm", "Wife")] });
  await person("mom", "Mom", { relations: [rel("parent", "gm", "Mother"), rel("parent", "gp", "Father")] });
  await person("bob", "Uncle Bob", { gender: "male", relations: [rel("parent", "gp")] });
  await person("bobs-wife", "Aunt Liz", { gender: "female", relations: [rel("spouse", "bob")] });
  await person("cousin", "Cousin Cal", { gender: "male", relations: [rel("parent", "bob")] });
  await person("cousin-kid", "Cal's kid Dee", { gender: "female", relations: [rel("parent", "cousin")] });
  await person("dad", "Dad", { gender: "male", relations: [rel("spouse", "mom")] });
  await person("me", "Alex", { relationship: "self", gender: "male", relations: [rel("parent", "mom", "Mother"), rel("parent", "dad")] });
  await person("sis", "Sis", { gender: "female", relations: [rel("parent", "mom")] });
  await person("sis-husband", "Sam", { gender: "male", relations: [rel("spouse", "sis")] });
  await person("wife", "Nina", { gender: "female", relations: [rel("spouse", "me")] });
  await person("mil", "Nina's mom", { gender: "female", relations: [rel("child", "wife")] });
  await person("stepdaughter", "Stella", { gender: "female", relations: [rel("parent", "wife")] });
  await person("son", "Owen", { relationship: "son" });
  await person("dil", "Owen's wife", { gender: "female", relations: [rel("spouse", "son")] });
  await person("grandkid", "Grandkid", { relations: [rel("parent", "son")] });
  await person("ex", "Ex", { gender: "female", relations: [rel("ex-spouse", "me")] });
  await v.upsertTopic({ type: "orgs", slug: "acme", title: "Acme", fields: {} });
}

test("kinName: walks named the way people say them", () => {
  assert.equal(kinName("P", { gender: "female" }), "mother");
  assert.equal(kinName("PPP"), "great-grandparent");
  assert.equal(kinName("PPC", { gender: "male" }), "uncle");
  assert.equal(kinName("PPPC", { gender: "female" }), "great-aunt");
  assert.equal(kinName("PCC", { gender: "female" }), "niece");
  assert.equal(kinName("PPCC"), "first cousin");
  assert.equal(kinName("PPCCC"), "first cousin once removed");
  assert.equal(kinName("PPPCCC"), "second cousin");
  assert.equal(kinName("PPPCC"), "first cousin once removed");
  assert.equal(kinName("P".repeat(22) + "C".repeat(22)), "21st cousin", "every generation, named");
  assert.equal(kinName("SP", { gender: "female" }), "mother-in-law");
  assert.equal(kinName("SPC", { gender: "male" }), "brother-in-law");
  assert.equal(kinName("PCS", { gender: "male" }), "brother-in-law");
  assert.equal(kinName("CS", { gender: "female" }), "daughter-in-law");
  assert.equal(kinName("SC", { gender: "female" }), "stepdaughter");
  assert.equal(kinName("PS", { gender: "female" }), "stepmother");
  assert.equal(kinName("PSC", { gender: "male" }), "stepbrother");
  assert.equal(kinName("PPCS", { gender: "female" }), "aunt by marriage");
  assert.equal(kinName("SPP", { gender: "male", viaGender: ["female"] }), "wife's grandfather");
  assert.equal(kinName("X", { gender: "female" }), "ex-wife");
  assert.equal(kinName("PC", { half: true }), "half-sibling");
  assert.equal(kinName("C", { step: true, gender: "male" }), "stepson");
  assert.equal(kinName("CP"), "co-parent");
});

test("family: every relative, from recorded links, shared parents and relationship", async () => {
  const v = await tempVault();
  try {
    await seedFamily(v);
    const kin = new FamilyGraph(v.allTopics()).kin("me");
    const rel = Object.fromEntries(kin.map((k) => [k.slug, k.relation]));
    assert.equal(rel.mom, "mother", "a Mother label genders her");
    assert.equal(rel.dad, "father");
    assert.equal(rel.gm, "grandmother");
    assert.equal(rel.gp, "grandfather");
    assert.equal(rel.ggm, "great-grandmother");
    assert.equal(rel.gggm, "great-great-grandmother", "every generation");
    assert.equal(rel.bob, "uncle", "a sibling through a shared parent");
    assert.equal(rel["bobs-wife"], "aunt by marriage");
    assert.equal(rel.cousin, "first cousin");
    assert.equal(rel["cousin-kid"], "first cousin once removed");
    assert.equal(rel.sis, "sister");
    assert.equal(rel["sis-husband"], "brother-in-law");
    assert.equal(rel.wife, "wife");
    assert.equal(rel.mil, "mother-in-law");
    assert.equal(rel.stepdaughter, "stepdaughter");
    assert.equal(rel.son, "son", "from relationship: son");
    assert.equal(rel.dil, "daughter-in-law");
    assert.equal(rel.grandkid, "grandchild");
    assert.equal(rel.ex, "ex-wife");
    assert.equal(rel.acme, undefined, "only people");
    const uncle = kin.find((k) => k.slug === "bob")!;
    assert.equal(uncle.generation, 1);
    assert.deepEqual(uncle.via.map((x) => x.slug), ["mom", "gp"]);
    assert.ok(kin.find((k) => k.slug === "mom")!.direct);

    assert.equal(new FamilyGraph(v.allTopics()).kin("me", 3).find((k) => k.slug === "gggm"), undefined, "a depth limits it (the MCP tool's option)");

    // Recorded only as Sis's sibling, a brother still gets their parents and grandparents.
    await v.upsertTopic({ type: "people", slug: "bro", title: "Bro", fields: { gender: "male", relations: [{ kind: "sibling", with: "sis" }] } });
    const bro = Object.fromEntries(new FamilyGraph(v.allTopics()).kin("bro").map((k) => [k.slug, k.relation]));
    assert.equal(bro.mom, "mother");
    assert.equal(bro.gm, "grandmother");
    assert.equal(bro.me, "brother");
    assert.equal(bro.cousin, "first cousin");

    // From the cousin's side, I'm a first cousin too, and Mom is an aunt.
    const cal = Object.fromEntries(new FamilyGraph(v.allTopics()).kin("cousin").map((k) => [k.slug, k.relation]));
    assert.equal(cal.me, "first cousin");
    assert.equal(cal.mom, "aunt");
  } finally {
    v.close();
  }
});

test("family: the tree and the editor's writes", async () => {
  const v = await tempVault();
  try {
    await seedFamily(v);
    const tree = familyTree(v, "me")!;
    assert.equal(tree.people[0].slug, "me");
    assert.ok(tree.people.some((p) => p.slug === "gm" && p.generation === 2));
    assert.ok(tree.people.some((p) => p.slug === "gggm" && p.generation === 4), "every generation");
    assert.ok(tree.links.some((l) => l.type === "parent" && l.a === "mom" && l.b === "me" && l.on === "me"));
    assert.ok(tree.links.some((l) => l.type === "parent" && l.a === "me" && l.b === "son" && l.derived), "relationship: son");
    assert.ok(tree.links.some((l) => l.type === "spouse" && [l.a, l.b].sort().join() === "me,wife"));
    assert.equal(familyTree(v, "acme"), null, "only people have a family tree");

    // A new person as Sis's daughter: Alex's niece.
    const added = await addFamilyLink(v, { person: "sis", kind: "child", new_person: { title: "Nora", gender: "female" } });
    assert.equal(added.other, "nora");
    assert.equal(new FamilyGraph(v.allTopics()).kin("me").find((k) => k.slug === "nora")?.relation, "niece");
    await assert.rejects(addFamilyLink(v, { person: "sis", kind: "child", other: "nora" }), /already linked/);
    await assert.rejects(addFamilyLink(v, { person: "me", kind: "parent", other: "grandkid" }), /descendant/);
    await assert.rejects(addFamilyLink(v, { person: "me", kind: "boss", other: "dad" }), /Pick one of/);
    await assert.rejects(addFamilyLink(v, { person: "me", kind: "parent", other: "acme" }), /isn't a person/);
    assert.equal((await addFamilyLink(v, { person: "dad", kind: "sibling", new_person: { title: "Nora" } })).other, "nora-2", "a new person never takes an existing slug");
    await removeFamilyLink(v, { on: "dad", kind: "sibling", with: "nora-2" });

    // Remove it again (stated on Sis's record).
    await removeFamilyLink(v, { on: "sis", kind: "child", with: "nora" });
    assert.equal(new FamilyGraph(v.allTopics()).kin("me").find((k) => k.slug === "nora"), undefined);
    assert.equal(v.getTopic("sis")!.meta.relations!.length, 1, "Sis's other relation is kept");

    // Gender picks the word.
    assert.equal(new FamilyGraph(v.allTopics()).kin("me").find((k) => k.slug === "grandkid")?.relation, "grandchild");
    await setGender(v, "grandkid", "female");
    assert.equal(new FamilyGraph(v.allTopics()).kin("me").find((k) => k.slug === "grandkid")?.relation, "granddaughter");
    await setGender(v, "grandkid", null);
    assert.equal((v.getTopic("grandkid")!.meta as any).gender, undefined);
  } finally {
    v.close();
  }
});

test("family: over HTTP, with the topic record's Family section", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  await seedFamily(v);
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, { context, webRoot: path.join(process.env.LLACER_DATA, "no-web"), log: () => {} });
  await server.start(0);
  try {
    const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
    const call = async (method: string, p: string, body?: unknown) => {
      const res = await fetch(`${server.origin}${p}`, { method, headers: { cookie, "x-llacer": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, data: await res.json() as any };
    };
    const rec = (await call("GET", "/api/explore/topic/me")).data;
    assert.equal(rec.family.find((k: any) => k.slug === "cousin").relation, "first cousin");
    assert.ok(rec.relations.find((r: any) => r.with === "mom").family);

    const tree = await call("GET", "/api/family/me");
    assert.equal(tree.status, 200);
    assert.ok(tree.data.people.some((p: any) => p.slug === "gggm"));
    assert.equal((await call("GET", "/api/family/acme")).status, 404);

    const add = await call("POST", "/api/family/links", { person: "me", kind: "sibling", other: "cousin-kid" });
    assert.equal(add.status, 200);
    assert.equal((await call("POST", "/api/family/links", { person: "me", kind: "sibling", other: "cousin-kid" })).status, 409);
    assert.equal((await call("DELETE", "/api/family/links", { on: "me", kind: "sibling", with: "cousin-kid" })).status, 200);
    assert.equal((await call("PUT", "/api/family/grandkid/gender", { gender: "male" })).data.gender, "male");
    const csrf = await fetch(`${server.origin}/api/family/links`, { method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(csrf.status, 403, "writes need the CSRF header");
  } finally {
    await server.stop();
    v.close();
  }
});

test("gender: stored as female or male, guessed from family, listed and set in bulk", async () => {
  assert.equal(normalizeGender("F"), "female");
  assert.equal(normalizeGender(" Male "), "male");
  assert.equal(normalizeGender("she/her"), "female");
  assert.equal(normalizeGender("unknown"), undefined);
  const v = await tempVault();
  try {
    await v.upsertTopic({ type: "people", slug: "me", title: "Alex", fields: { relationship: "self", gender: "M" } });
    assert.equal((v.getTopic("me")!.meta as any).gender, "male", "normalized on write");
    await assert.rejects(v.upsertTopic({ type: "people", slug: "me", title: "Alex", fields: { gender: "sometimes" } }), /female" or "male/);
    await v.upsertTopic({ type: "people", slug: "me", title: "Alex", fields: { gender: null } });
    assert.equal((v.getTopic("me")!.meta as any).gender, undefined, "null clears it");
    await v.upsertTopic({ type: "people", slug: "mom", title: "Mom", fields: {} });
    await v.upsertTopic({ type: "people", slug: "pat", title: "Pat Kim", fields: { name: { given: "Pat", prefix: "Mrs" } } });
    await v.upsertTopic({ type: "people", slug: "me", title: "Alex", fields: { relations: [{ kind: "mother", with: "mom" }] } });

    const g = new FamilyGraph(v.allTopics());
    assert.equal(g.gender.get("mom"), "female");
    assert.ok(g.guessed.has("mom") && g.guessed.has("pat"));

    let r = await genders(v);
    assert.equal(r.people, 3);
    assert.equal(r.missing_total, 3);
    assert.deepEqual(r.missing.find((x) => x.slug === "pat"), { slug: "pat", title: "Pat Kim", given: "Pat", prefix: "Mrs", relationship: undefined, guess: "female" });

    r = await genders(v, { set: [{ slug: "mom", gender: "female" }, { slug: "me", gender: "male" }, { slug: "nobody", gender: "male" }] });
    assert.deepEqual(r.set!.map((x) => x.error ?? x.gender), ["female", "male", "not a person"]);
    assert.equal(r.recorded, 2);
    assert.deepEqual(r.missing.map((x) => x.slug), ["pat"]);
    assert.ok(!new FamilyGraph(v.allTopics()).guessed.has("mom"), "recorded now, not guessed");
  } finally {
    v.close();
  }
});

test("gender guess: a possessive names someone else", async () => {
  const v = await tempVault();
  try {
    await v.upsertTopic({ type: "people", slug: "me", title: "Alex", fields: { relationship: "self" } });
    await v.upsertTopic({ type: "people", slug: "glenn", title: "Glenn", fields: { relationship: "Cameron's mother's husband" } });
    await v.upsertTopic({ type: "people", slug: "jay", title: "Jay", fields: { relationship: "uncle (mother's brother)" } });
    await v.upsertTopic({ type: "people", slug: "doug", title: "Doug", fields: { relationship: "Russ kids' dad" } });
    await v.upsertTopic({ type: "people", slug: "beth", title: "Beth", fields: { relationship: "Chris's mom (Cub Scouts parent)" } });
    const g = new FamilyGraph(v.allTopics());
    assert.deepEqual(["glenn", "jay", "doug", "beth"].map((s) => g.gender.get(s)), ["male", "male", "male", "female"]);
  } finally {
    v.close();
  }
});
