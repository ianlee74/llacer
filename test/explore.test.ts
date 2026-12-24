import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { SECRET, seedExplore } from "./fixtures/explore-seed.ts";
import { generateKeypair, protectIdentity } from "../src/core/crypto.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { LlacerServer } from "../src/server/server.ts";
import { spine } from "../src/server/explore.ts";
import { mapTiles } from "../src/server/settings.ts";
import type { MapTiles } from "../src/shared/api.ts";

const PASSPHRASE = "correct horse battery";

/** The seeded household with a private tier, served, with a signed-in browser. */
async function setup(opts: { webRoot?: string; mapTiles?: MapTiles } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  await seedExplore(v);
  v.session.lock(); // seeding with a recipient leaves nothing unlocked, but be sure
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, { context, webRoot: opts.webRoot ?? path.join(process.env.LLACER_DATA, "no-web"), log: () => {}, mapTiles: opts.mapTiles });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const get = async (p: string) => {
    const res = await fetch(`${server.origin}${p}`, { headers: { cookie } });
    return { status: res.status, data: await res.json() as any, text: "" };
  };
  const unlock = async () => {
    const res = await fetch(`${server.origin}/api/unlock`, { method: "POST", headers: { cookie, "x-llacer": "1", "Content-Type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) });
    assert.equal(res.status, 200);
  };
  return { v, server, get, unlock, cookie, close: async () => { await server.stop(); v.close(); } };
}

/** Every Explore read a locked browser could make, as one string. */
async function everything(get: (p: string) => Promise<{ status: number; data: any }>, ids: string[]) {
  const paths = [
    "/api/explore/river", "/api/explore/spine", "/api/explore/river/2023", "/api/explore/river/2026", "/api/explore/graph",
    "/api/explore/path?from=theo&to=aldo-ferretti", "/api/explore/path?from=maya-ortiz&to=aldo-ferretti",
    "/api/explore/topic/maya-ortiz", "/api/explore/topic/aldo-ferretti", "/api/explore/topic/pine-lake-lodge",
    "/api/explore/date?d=2026-04-12", "/api/explore/date?d=2023",
    "/api/explore/timeline", "/api/explore/timeline?from=2023&to=2026-04", "/api/explore/timeline?people=aldo-ferretti", "/api/explore/places", "/api/explore/tags", "/api/explore/people", `/api/explore/search?q=${SECRET}`, "/api/explore/search?q=surprise",
    `/api/explore/mentions?q=${SECRET}`, `/api/explore/mentions?q=what about ${SECRET} and maya`,
    ...ids.map((id) => `/api/explore/entry/${id}`),
  ];
  const out: Record<string, any> = {};
  for (const p of paths) out[p] = (await get(p)).data;
  return out;
}

test("Explore: the river counts entries and events by year, month and topic type", async () => {
  const { get, unlock, close } = await setup();
  try {
    const r = (await get("/api/explore/river")).data;
    assert.deepEqual(r.years.map((y: any) => y.year), [2024, 2025, 2026], "locked: the private 2023 entry doesn't stretch the river");
    assert.equal(r.hidden_private, 2);
    const y2024 = r.years[0];
    assert.equal(y2024.items, 4);
    assert.deepEqual(y2024.counts, { people: 4, orgs: 2, places: 1, pets: 1 }, "an item counts once per stream it involves");
    const y2025 = r.years[1];
    assert.equal(y2025.counts.other, 1, "an entry with no topics is 'other'");

    const year = (await get("/api/explore/river/2026")).data;
    assert.equal(year.months.length, 12);
    assert.equal(year.months[5].items, 2, "June: the entry and its event");
    assert.equal(year.months[3].items, 0, "April's private entry is left out");
    assert.ok(year.items.some((i: any) => i.kind === "event" && i.title === "Last coat of varnish" && i.streams.includes("people")));
    const y25 = (await get("/api/explore/river/2025")).data;
    assert.equal(y25.undated.items, 1, "a year-precision entry has no month");
    assert.ok(y25.items.find((i: any) => i.title === "Quiet year notes").fuzzy);
    assert.equal((await get("/api/explore/river/1999")).data.total, 0);

    await unlock();
    const open = (await get("/api/explore/river")).data;
    assert.deepEqual(open.years.map((y: any) => y.year), [2023, 2024, 2025, 2026]);
    assert.equal(open.hidden_private, 0);
    const april = (await get("/api/explore/river/2026")).data;
    assert.equal(april.months[3].items, 1);
    assert.ok(april.items.find((i: any) => i.title.startsWith(SECRET)).private);
  } finally {
    await close();
  }
});

test("Explore: the spine counts entries by month through this year, and leaves private ones out while locked", async () => {
  const { v, get, unlock, close } = await setup();
  try {
    const locked = (await get("/api/explore/spine")).data;
    const thisYear = new Date().getFullYear();
    assert.equal(locked.years[0].year, 2024, "the private 2023 entry doesn't stretch it");
    assert.equal(locked.years.at(-1).year, Math.max(2026, thisYear), "it runs through this year");
    assert.equal(locked.hidden_private, 2);
    const y = (r: any, year: number) => r.years.find((x: any) => x.year === year);
    assert.deepEqual(y(locked, 2024).months, [0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 0], "a month-precision entry is in its month");
    assert.equal(y(locked, 2025).undated, 1, "a year-precision entry has no month");
    assert.equal(y(locked, 2026).months[3], 0, "April's private entry isn't counted");
    assert.equal(y(locked, 2026).months[5], 1, "entries only, not their events");
    await v.createEntry({ title: "Growing up by the river", occurred: "1990", occurred_precision: "decade", body: "Those years." });
    const long = (await get("/api/explore/spine")).data;
    assert.equal(long.years[0].year, 1990);
    assert.equal(long.years[0].undated, 1);
    assert.deepEqual(y(long, 1995), { year: 1995, months: Array(12).fill(0), undated: 0 }, "empty years are there");
    await unlock();
    const open = (await get("/api/explore/spine")).data;
    assert.equal(open.hidden_private, 0);
    assert.equal(y(open, 2023).months[7], 1);
    assert.equal(y(open, 2026).months[3], 1);
  } finally {
    await close();
  }
});

test("Explore: the spine of an empty vault is empty", async () => {
  const v = await tempVault();
  try {
    assert.deepEqual(await spine(v), { years: [], hidden_private: 0 });
  } finally {
    v.close();
  }
});

test("Explore: the river's milestones, rough-date spans and gap to-dos", async () => {
  const { v, get, close } = await setup();
  try {
    // Before anyone is the owner: only unnamed entry events and role starts are pins.
    let r = (await get("/api/explore/river")).data;
    const lodge = r.milestones.filter((m: any) => m.what === "move" && m.start.startsWith("2024-03"));
    assert.equal(lodge.length, 1);
    assert.equal(lodge[0].title, "Moved to Pine Lake lodge", "a home role's start is a move");
    assert.equal(lodge[0].id, "role:pine-lake-lodge:2024-03");
    assert.equal(lodge[0].topic, "pine-lake-lodge");
    assert.equal(lodge[0].fuzzy, true, "a month-precision start is rough");
    assert.deepEqual(lodge[0].streams, ["places"]);
    assert.equal(lodge[0].who, undefined, "roles are the owner's");
    const cedar = r.milestones.find((m: any) => m.topic === "cedar-street");
    assert.equal(cedar?.title, "Moved to 12 Cedar St");
    assert.deepEqual([cedar.start, cedar.end], ["2019-01-01", "2019-12-31"]);
    assert.equal(r.years[0].year, 2024, "pins never stretch the river");
    assert.ok(!r.milestones.some((m: any) => m.title === "Last coat of varnish"), "a generic milestone event isn't a pin");

    // The owner, their child, and someone unrelated.
    await v.upsertTopic({ type: "people", slug: "lena-ortiz", title: "Lena Ortiz", summary: "Maya's daughter.", fields: { birthday: "2021-04-02" } });
    await v.upsertTopic({ type: "people", slug: "sam-okafor", title: "Sam Okafor", summary: "An old classmate.", fields: { birthday: "2025-06-15" } });
    await v.upsertTopic({ type: "people", slug: "maya-ortiz", title: "Maya Ortiz", summary: "Lives by Pine Lake.", fields: { relationship: "self", relations: [{ kind: "spouse", with: "theo" }, { kind: "child", with: "lena-ortiz" }] } });
    await v.createEntry({ title: "Settling in", occurred: "2024-03-09", body: "Boxes everywhere.", events: [{ date: "2024-03-08", summary: "Moved into the lodge", kind: "move" }] });
    await v.createEntry({ title: "First week", occurred: "2024-09-06", body: "New desk.", events: [{ date: "2024-09-02", summary: "First day at Northwind", kind: "new-job" }] });
    await v.createEntry({ title: "Growing up by the river", occurred: "2020", occurred_precision: "decade", body: "Those years." });
    // Entry events naming someone: family counts, others don't.
    await v.createEntry({ title: "Lena's first birthday", occurred: "2025-04-02", body: "Cake.", people: ["lena-ortiz"],
      events: [{ date: "2021-04-02", summary: "Lena arrived", kind: "birth", people: ["lena-ortiz", "maya-ortiz"] }] });
    await v.createEntry({ title: "Theo's news", occurred: "2025-05-10", body: "Good news.",
      events: [{ date: "2025-05-09", summary: "Theo started a new job", kind: "job", people: ["theo"] }] });
    await v.createEntry({ title: "Priya's news", occurred: "2025-05-12", body: "Congrats.",
      events: [{ date: "2025-05-11", summary: "Priya got married", kind: "marriage", people: ["priya-raman"] }] });
    await v.todos.add({ todo_type: "gap", title: "Write about 2021–2022", gap_from: "2021", gap_to: "2022", author: "me", origin: "manual" });
    const done = await v.todos.add({ todo_type: "gap", title: "Write about 2016", gap_from: "2016", author: "me", origin: "manual" });
    await v.todos.resolve(done.todo.id, { status: "done" });

    r = (await get("/api/explore/river")).data;
    const lena = r.milestones.find((m: any) => m.topic === "lena-ortiz");
    assert.equal(lena?.what, "birth", "the owner's child's birth is a pin");
    assert.equal(lena.who, "Lena Ortiz");
    assert.equal(lena.start, "2021-04-02");
    assert.ok(!r.milestones.some((m: any) => m.topic === "sam-okafor"), "an unrelated contact's birthday isn't a pin");
    const arrived = r.milestones.find((m: any) => m.title === "Lena arrived");
    assert.equal(arrived?.what, "birth", "an entry event naming the owner's child is a pin");
    assert.equal(arrived.who, undefined, "it names the owner too, so it's theirs");
    assert.equal(r.milestones.find((m: any) => m.title === "Theo started a new job")?.who, "Theo", "the spouse's");
    assert.ok(!r.milestones.some((m: any) => m.title === "Priya got married"), "a friend's event isn't a pin");
    const moves = r.milestones.filter((m: any) => m.what === "move" && m.start.startsWith("2024-03"));
    assert.equal(moves.length, 1, "a move event and a home role start in the same month are one pin");
    assert.equal(moves[0].title, "Moved into the lodge", "the event wins");
    assert.equal(moves[0].who, undefined, "an entry event naming nobody is the owner's");
    assert.equal(moves[0].kind, "event");
    assert.ok(moves[0].entry_id);
    assert.equal(r.milestones.find((m: any) => m.title === "First day at Northwind")?.what, "job", "new-job is a job");
    assert.ok(r.milestones.some((m: any) => m.topic === "cedar-street"));
    assert.ok(!r.milestones.some((m: any) => m.title === "Last coat of varnish"));
    assert.deepEqual(r.milestones.map((m: any) => m.start), [...r.milestones.map((m: any) => m.start)].sort(), "sorted by start");
    for (const m of r.milestones) assert.equal(m.people, undefined, "the internal people list doesn't leak");

    // Rough dates: spans over their whole interval.
    const quiet = r.spans.find((s: any) => s.title === "Quiet year notes");
    assert.deepEqual([quiet?.start, quiet?.end, quiet?.precision], ["2025-01-01", "2025-12-31", "year"]);
    const decade = r.spans.find((s: any) => s.title === "Growing up by the river");
    assert.deepEqual([decade?.start, decade?.end, decade?.precision], ["2020-01-01", "2029-12-31", "decade"]);
    assert.ok(!r.spans.some((s: any) => s.title === "June comes home"), "a day-precise date isn't a span");
    assert.ok(!r.spans.some((s: any) => s.title === "Moved to Pine Lake"), "nor is a month");

    // Counts are unchanged: the decade entry counts once, in its start year.
    assert.equal(r.years[0].year, 2020);
    assert.equal(r.years[0].items, 1);
    assert.equal(r.years.find((y: any) => y.year === 2022).items, 0, "the decade entry fills no other year");
    assert.equal(r.years.find((y: any) => y.year === 2024).items, 8, "the seed's four, the move and job entries and their events");

    // Open gap to-dos, by year; a resolved one is gone.
    assert.deepEqual(r.gap_todos.map((t: any) => [t.from, t.to, t.title]), [[2021, 2022, "Write about 2021–2022"]]);
  } finally {
    await close();
  }
});

test("Explore: the graph has relation and together edges, and paths between topics", async () => {
  const { get, unlock, close } = await setup();
  try {
    const g = (await get("/api/explore/graph")).data;
    const slugs = g.nodes.map((n: any) => n.slug).sort();
    assert.deepEqual(slugs, ["aldo-ferretti", "canoe-rebuild", "june", "maya-ortiz", "northwind-labs", "pine-lake-lodge", "priya-raman", "theo"]);
    const edge = (a: string, b: string, via: string) => g.edges.find((e: any) => e.via === via && ((e.a === a && e.b === b) || (e.a === b && e.b === a)));
    assert.equal(edge("maya-ortiz", "theo", "relation").kind, "spouse");
    assert.equal(edge("maya-ortiz", "northwind-labs", "relation").kind, "works-at");
    assert.equal(edge("maya-ortiz", "priya-raman", "together").count, 2);
    assert.equal(edge("maya-ortiz", "aldo-ferretti", "together"), undefined, "locked: only private entries put them together");
    assert.equal(g.hidden_private, 2);
    const top3 = (await get("/api/explore/graph?limit=3")).data;
    assert.equal(top3.nodes.length, 3);
    for (const n of top3.nodes) {
      const off = g.edges.filter((e: any) => (e.a === n.slug) !== (e.b === n.slug) && ![e.a, e.b].every((s: string) => top3.nodes.some((m: any) => m.slug === s))).length;
      assert.equal(n.hidden ?? 0, off, `${n.slug}'s links to topics left off the graph`);
    }
    assert.ok(g.nodes.every((n: any) => !n.hidden), "nothing cut: nothing hidden");
    const lonely = g.nodes.map((n: any) => n.slug).find((s: string) => !top3.nodes.some((n: any) => n.slug === s) && g.edges.some((e: any) => e.a === s || e.b === s));
    const focused = (await get(`/api/explore/graph?limit=3&focus=${lonely}`)).data;
    assert.ok(focused.nodes.some((n: any) => n.slug === lonely), "a selected topic is always on the graph");
    assert.ok(focused.edges.some((e: any) => e.a === lonely || e.b === lonely), "with what it links to");
    assert.equal(focused.omitted, g.nodes.length - focused.nodes.length);

    const p = (await get("/api/explore/path?from=theo&to=aldo-ferretti")).data;
    assert.equal(p.paths[0].hops, 1, "Theo and Aldo went boating");
    const far = (await get("/api/explore/path?from=june&to=aldo-ferretti")).data;
    assert.deepEqual(far.paths[0].path.map((s: any) => s.slug), ["june", "theo", "aldo-ferretti"], "June was home with Theo");
    assert.equal(far.paths[0].path[0].type, "pets");
    assert.equal(edge("june", "maya-ortiz", "relation").kind, "pet-of");
    assert.equal((await get("/api/explore/path?from=nobody&to=theo")).status, 404);

    await unlock();
    const open = (await get("/api/explore/graph")).data;
    assert.equal(open.edges.find((e: any) => e.via === "together" && [e.a, e.b].sort().join() === "aldo-ferretti,maya-ortiz").count, 2);
    assert.equal((await get("/api/explore/path?from=maya-ortiz&to=aldo-ferretti")).data.paths[0].hops, 1);
  } finally {
    await close();
  }
});

test("Explore: pets and places connect through owners, homes and addresses", async () => {
  const v = await tempVault();
  try {
    const topic = (type: string, slug: string, fields: Record<string, any> = {}) => v.upsertTopic({ type, slug, title: slug, fields });
    await topic("people", "me", { relationship: "self" });
    await topic("people", "sam", { addresses: [{ label: "home", street: "9 Elm Street", city: "Avon" }] });
    await topic("people", "ana", { relations: [{ kind: "works-at", with: "acme" }] });
    await topic("orgs", "acme", { addresses: [{ label: "work", street: "1 Main St.", city: "Avon" }] });
    await topic("places", "old-house", { roles: [{ name: "home", from: "2010", to: "2015-06-30" }] });
    await topic("places", "new-house", { roles: [{ name: "home", from: "2015-07-01" }] });
    await topic("places", "elm", { address: { street: "9 Elm St", city: "Avon" } });
    await topic("places", "acme-office", { address: { street: "1 Main Street Suite 300", city: "Avon" } });
    await v.upsertTopic({ type: "people", slug: "ethel", title: "Ethel", aliases: ["Mom"] });
    await topic("places", "moms-house", { roles: [{ name: "mom's home", aliases: ["moms"], from: "2019" }] });
    await topic("pets", "rex", { dates: [{ label: "death", date: "2016-01-01" }] });
    await topic("pets", "bo");
    await topic("pets", "kit", { relations: [{ kind: "pet-of", with: "sam" }] });
    const entry = (occurred: string, topics: string[]) => v.createEntry({ title: `t ${occurred}`, occurred, body: "x", topics });
    await entry("2012-05-01", ["rex"]);
    await entry("2014-05-01", ["bo"]);
    await entry("2018-05-01", ["rex"]); // a memory, after Rex died: doesn't stretch his life
    await entry("2019-05-01", ["bo"]);
    await entry("2020-01-01", ["kit"]);

    const g = await (await import("../src/server/explore.ts")).graph(v);
    const rel = (a: string, b: string) => g.edges.find((e) => e.via === "relation" && ((e.a === a && e.b === b) || (e.a === b && e.b === a)));
    assert.equal(rel("rex", "me")?.kind, "pet-of", "a pet without a recorded owner is the vault owner's");
    assert.equal(rel("kit", "sam")?.kind, "pet-of");
    assert.equal(rel("kit", "me"), undefined);
    assert.equal(rel("me", "old-house")?.kind, "lived-at", "the owner's home roles");
    assert.equal(rel("sam", "elm")?.kind, "lived-at", "a contact's address matches a place's");
    assert.equal(rel("ethel", "moms-house")?.kind, "lived-at", "\"mom's home\" is the home of the person called Mom");
    assert.equal(rel("acme", "acme-office")?.kind, "located-at");
    assert.equal(rel("ana", "acme-office")?.kind, "worked-at", "people who work at an org worked at its place");
    assert.equal(rel("rex", "old-house")?.kind, "lived-at");
    assert.equal(rel("rex", "new-house")?.kind, "lived-at", "Rex lived into 2016");
    assert.equal(rel("kit", "elm")?.kind, "lived-at", "Kit lived at Sam's");
    assert.equal(rel("rex", "bo")?.kind, "lived-with", "both at the old house in 2014");
    assert.equal(rel("bo", "kit"), undefined, "different homes");
    assert.ok(rel("rex", "bo")?.derived);
  } finally {
    v.close();
  }
});

test("Explore: records, entries, dates and search", async () => {
  const { v, get, close } = await setup();
  try {
    const maya = (await get("/api/explore/topic/maya-ortiz")).data;
    assert.equal(maya.title, "Maya Ortiz");
    assert.match(maya.summary, /Pine Lake/);
    assert.ok(maya.relations.some((r: any) => r.with === "theo" && r.kind === "spouse"));
    assert.ok(maya.relations.some((r: any) => r.with === "june"), "the other side of a relation is derived");
    assert.deepEqual(maya.together.map((t: any) => [t.with, t.count]), [["theo", 3], ["june", 2], ["priya-raman", 2]], "pets are company too");
    const work = maya.relations.find((r: any) => r.with === "northwind-labs");
    assert.deepEqual([work.title, work.label], ["Northwind Labs", "Designer"], "a job title is the relation's label");
    assert.equal(maya.timeline[0].title, "Canoe on the water", "newest first");
    assert.equal(maya.timeline_total, maya.timeline.length);
    assert.equal((await get("/api/explore/topic/nobody")).status, 404);

    const id = v.allEntries().find((e) => e.meta.title === "Northwind offsite at the lodge")!.meta.id;
    const e = (await get(`/api/explore/entry/${id}`)).data;
    assert.equal(e.title, "Northwind offsite at the lodge");
    assert.deepEqual(e.topics.map((t: any) => t.slug).sort(), ["maya-ortiz", "northwind-labs", "pine-lake-lodge", "priya-raman"]);
    assert.equal((await get("/api/explore/entry/nope")).status, 404);
    assert.equal((await get("/api/explore/topic/%E0%A4%A")).status, 400, "a malformed address isn't a server error");

    const day = (await get("/api/explore/date?d=2025-09-19")).data;
    assert.deepEqual(day.items.map((i: any) => [i.title, !!i.fuzzy]), [["Quiet year notes", true], ["Northwind offsite at the lodge", false]], "a fuzzy date overlaps the day");
    assert.equal((await get("/api/explore/date?d=2025-13")).status, 400);

    const s = (await get("/api/explore/search?q=maya")).data;
    assert.deepEqual(s.hits[0], { kind: "topic", id: "maya-ortiz", title: "Maya Ortiz", type: "people" });
    assert.ok((await get("/api/explore/search?q=varnish")).data.hits.some((h: any) => h.kind === "entry" && h.title === "Canoe on the water"));
    assert.deepEqual((await get("/api/explore/search?q=2025-09")).data.hits[0], { kind: "date", id: "2025-09", title: "2025-09", date: "2025-09" });

    // The ask box's jump-to list: what a sentence names, wherever it names it.
    const said = async (q: string) => (await get(`/api/explore/mentions?q=${encodeURIComponent(q)}`)).data.hits.map((h: any) => `${h.kind}/${h.id}`);
    const asked = await said("When did Maya's dog June last swim at Pine Lake lodge in 2025-09? ");
    for (const h of ["topic/maya-ortiz", "topic/june", "topic/pine-lake-lodge", "date/2025-09"]) assert.ok(asked.includes(h), `${h} in ${asked}`);
    assert.ok(!asked.includes("topic/theo"), "only what's named");
    assert.equal((await said("did I see the lake with "))[0], undefined, "common words alone name nothing");
    assert.equal((await said("what did Theo and pri"))[0], "topic/priya-raman", "the word being typed comes first");
    assert.ok((await said("varnish")).includes(`entry/${v.allEntries().find((e) => e.meta.title === "Canoe on the water")!.meta.id}`), "a few words also find entries");

    // The closer the match, the higher it ranks, and the name itself comes first.
    for (const [slug, title] of [["bob", "Bob"], ["bobs-auto-repair", "Bob's Auto Repair"], ["bob-auto-parts", "Bob Auto Parts"], ["repair-cafe", "Repair Cafe"], ["rex", "Rex"]]) {
      await v.upsertTopic({ type: slug === "bob" ? "people" : "orgs", slug, title });
    }
    assert.equal((await said("bob"))[0], "topic/bob", "the name itself");
    assert.equal((await said("bob auto"))[0], "topic/bob-auto-parts", "the words exactly, over a possessive");
    for (const q of ["bob's auto r", "bob's auto rep", "Bob's Auto Repair", "call Bob's Auto Re"]) assert.equal((await said(q))[0], "topic/bobs-auto-repair", q);
    assert.ok((await said("Bob's Auto Repair")).indexOf("topic/repair-cafe") > 0, "a name sharing one word ranks below");
    assert.equal((await get("/api/explore/search?q=bob's auto repair")).data.hits[0].id, "bobs-auto-repair");
    for (const q of ["bobs auto repair", "Bobs Auto Re", "bob’s auto", "bobs"]) assert.equal((await said(q))[0], "topic/bobs-auto-repair", `punctuation aside: ${q}`);
    assert.equal((await get("/api/explore/search?q=bobs auto")).data.hits[0].id, "bobs-auto-repair", "no apostrophe finds the one with it");
  } finally {
    await close();
  }
});

test("Explore: the zoomable timeline has a window, filters, extent, gaps and facets", async () => {
  const { get, unlock, close } = await setup();
  try {
    const all = (await get("/api/explore/timeline")).data;
    assert.equal(all.total, all.items.length);
    assert.deepEqual([all.first, all.last], ["2024-03-01", "2026-06-21"]);
    assert.deepEqual(all.years.map((y: any) => y.year), [2024, 2025, 2026]);
    const moved = all.items.find((i: any) => i.title === "Moved to Pine Lake");
    assert.deepEqual([moved.start, moved.end, moved.precision, moved.fuzzy], ["2024-03-01T00:00:00", "2024-03-31T23:59:59", "month", true], "a fuzzy date carries its whole interval");
    assert.equal(all.items.find((i: any) => i.title === "Last coat of varnish").kind, "event");
    assert.equal(all.hidden_private, 2);
    assert.deepEqual(all.facets.people.slice(0, 2).map((f: any) => f.slug), ["maya-ortiz", "theo"], "busiest first");
    assert.ok(all.facets.places.some((f: any) => f.slug === "pine-lake-lodge" && f.title === "Pine Lake lodge"));
    assert.ok(all.facets.tags.some((f: any) => f.slug === "offsite-2025" && f.title === "Offsite 2025"));

    const win = (await get("/api/explore/timeline?from=2025-07&to=2025-09")).data;
    assert.deepEqual(win.items.map((i: any) => i.title), ["Quiet year notes", "Boat day with Aldo Ferretti", "Northwind offsite at the lodge"], "a year-precision entry overlaps the window");
    assert.deepEqual([win.first, win.last], ["2024-03-01", "2026-06-21"], "the extent ignores the window");

    const lodge = (await get("/api/explore/timeline?places=pine-lake-lodge")).data;
    assert.deepEqual(lodge.items.map((i: any) => i.title),
      ["Moved to Pine Lake", "Boat day with Aldo Ferretti", "Northwind offsite at the lodge", "Last coat of varnish", "Canoe on the water"],
      "a place filter finds entries about it and the events inside them");
    const family = (await get("/api/explore/timeline?tags=family")).data;
    assert.deepEqual(family.items.map((i: any) => i.title), ["Moved to Pine Lake", "Boat day with Aldo Ferretti"], "a tag includes the tags under it");
    const both = (await get("/api/explore/timeline?people=theo&tags=family,work")).data;
    assert.deepEqual(both.items.map((i: any) => i.title), ["Moved to Pine Lake", "Boat day with Aldo Ferretti"], "AND across filters, OR within one");
    const thin = (await get("/api/explore/timeline?limit=3")).data;
    assert.equal(thin.items.length, 3);
    assert.equal(thin.sampled, true);
    assert.equal(thin.items[0].title, "Moved to Pine Lake", "an even sample keeps the start");
    assert.equal((await get("/api/explore/timeline?from=2025-13")).status, 400);

    await unlock();
    const open = (await get("/api/explore/timeline?people=aldo-ferretti")).data;
    assert.equal(open.first, "2023-08-30");
    assert.ok(open.items.some((i: any) => i.private));
    assert.deepEqual(open.years.map((y: any) => [y.year, y.items]), [[2023, 1], [2024, 0], [2025, 1], [2026, 1]], "empty years show as gaps");
  } finally {
    await close();
  }
});

test("Explore: places have coordinates and role history; map tiles only when set", async () => {
  const { get, close } = await setup();
  try {
    const r = (await get("/api/explore/places")).data;
    assert.equal(r.tiles, null, "no tile server unless one is set");
    const lodge = r.places.find((p: any) => p.slug === "pine-lake-lodge");
    assert.deepEqual(lodge.coords, { lat: 46.12, lon: -89.61 });
    assert.equal(lodge.address, "Pine Lake, US");
    assert.equal(lodge.entries, 4);
    assert.deepEqual([lodge.first, lodge.last], ["2024-03-01", "2026-06-21"]);
    assert.equal(r.places.find((p: any) => p.slug === "cedar-street").entries, 0);
    const home = r.roles.find((h: any) => h.role === "home");
    assert.deepEqual(home.spans.map((s: any) => [s.slug, s.from, s.to ?? null, !!s.from_fuzzy]),
      [["cedar-street", "2019", "2024-02-29", true], ["pine-lake-lodge", "2024-03", null, true]], "setRole closed the old home the day before");
    assert.equal(home.now, "pine-lake-lodge", "resolveRole: home today");
  } finally {
    await close();
  }
  const tiles = { url: "https://tiles.example.com/{z}/{x}/{y}.png", attribution: "© Example", max_zoom: 19 };
  const withTiles = await setup({ mapTiles: tiles });
  try {
    assert.deepEqual((await withTiles.get("/api/explore/places")).data.tiles, tiles);
  } finally {
    await withTiles.close();
  }
});

test("Explore: map tiles are an explicit, validated setting", () => {
  const osm = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  assert.equal(mapTiles({}, {}), null);
  assert.equal(mapTiles({ LLACER_MAP_TILES: "off" }, { map_tiles: osm }), null, "the variable wins");
  assert.deepEqual(mapTiles({}, { map_tiles: osm, map_tiles_attribution: "© OpenStreetMap contributors" }), { url: osm, attribution: "© OpenStreetMap contributors", max_zoom: 19 });
  assert.equal(mapTiles({ LLACER_MAP_TILES: "https://tiles.example.com/{z}/{x}/{y}.png" }, {})!.attribution, "Map tiles: tiles.example.com");
  assert.throws(() => mapTiles({ LLACER_MAP_TILES: "http://tiles.example.com/{z}/{x}/{y}.png" }, {}), /https/);
  assert.throws(() => mapTiles({ LLACER_MAP_TILES: "https://tiles.example.com/{z}/{x}.png" }, {}), /\{y\}/);
});

test("Explore: the tag tree counts entries, its children's too, with dates", async () => {
  const { get, unlock, close } = await setup();
  try {
    const t = (await get("/api/explore/tags")).data;
    const family = t.roots.find((n: any) => n.slug === "family");
    assert.deepEqual([family.kind, family.count, family.total, family.first, family.last], ["category", 1, 2, "2024-03-01", "2025-07-04"]);
    assert.deepEqual(family.children.map((c: any) => [c.slug, c.count, c.total]), [["lake", 1, 1]]);
    const offsite = t.roots.find((n: any) => n.slug === "work").children[0];
    assert.deepEqual([offsite.name, offsite.kind, offsite.start, offsite.end, offsite.total], ["Offsite 2025", "event", "2025-09-18", "2025-09-20", 1]);
    assert.equal(t.untagged, 7);
    assert.equal(t.hidden_private, 2);
    assert.ok(!t.roots.some((n: any) => /zephyrine/.test(n.slug)), "locked: a tag only a private entry uses is left out");

    await unlock();
    const open = (await get("/api/explore/tags")).data;
    assert.equal(open.roots.find((n: any) => /zephyrine/.test(n.slug)).total, 1);
    assert.equal(open.untagged, 8);
  } finally {
    await close();
  }
});

test("Explore: merging tags folds one into the other; locked private entries follow at unlock", async () => {
  const { server, cookie, get, unlock, close } = await setup();
  const merge = async (data: unknown) => {
    const res = await fetch(`${server.origin}/api/explore/tags/merge`, { method: "POST", headers: { cookie, "x-llacer": "1", "Content-Type": "application/json" }, body: JSON.stringify(data) });
    return { status: res.status, data: await res.json() as any };
  };
  try {
    assert.equal((await merge({ from: "lake", into: "nope" })).status, 400);
    assert.equal((await merge({ from: "lake" })).status, 400);
    // Locked: the private entry tagged zephyrine-plans can't be read, so it follows at unlock.
    const locked = await merge({ from: "zephyrine-plans", into: "family" });
    assert.equal(locked.status, 200);
    assert.equal(locked.data.entries_updated, 0);
    assert.match(locked.data.warnings[0], /next unlock/);

    await unlock();
    const tags = (await get("/api/explore/tags")).data;
    assert.ok(!tags.roots.some((n: any) => n.slug === "zephyrine-plans"), "unlocking retagged the private entry");
    assert.equal(tags.roots.find((n: any) => n.slug === "family").count, 2);

    const r = await merge({ from: "lake", into: "family" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, { merged: "lake", into: "family", entries_updated: 1 });
    const family = (await get("/api/explore/tags")).data.roots.find((n: any) => n.slug === "family");
    assert.deepEqual([family.count, family.total, family.children.length], [3, 3, 0]);
    assert.ok(family.aliases.includes("lake"), "the merged tag's name is an alias");
  } finally {
    await close();
  }
});

test("Explore: a locked vault leaks nothing private; unlocked shows it", async () => {
  const { v, get, unlock, close } = await setup();
  try {
    await unlock();
    const privateIds = v.allEntries().filter((e) => e.meta.private).map((e) => e.meta.id);
    assert.equal(privateIds.length, 2);
    // A private birth (a milestone) and a private rough date (a span).
    const born = await v.createEntry({ title: `${SECRET} arrives`, occurred: "2026-05-01", body: "Born.", events: [{ date: "2026-04-30", summary: `${SECRET} was born`, kind: "birth" }] }, { private: true });
    const rough = await v.createEntry({ title: `${SECRET} years`, occurred: "2010", occurred_precision: "decade", body: "Back then." }, { private: true });
    privateIds.push(born.id, rough.id);
    v.session.lock();

    const locked = await everything(get, privateIds);
    for (const p of [`/api/explore/search?q=${SECRET}`, `/api/explore/mentions?q=${SECRET}`, `/api/explore/mentions?q=what about ${SECRET} and maya`]) delete locked[p].q; // the query itself
    const text = JSON.stringify(Object.values(locked));
    assert.doesNotMatch(text, new RegExp(SECRET), "no private titles, bodies or snippets");
    assert.doesNotMatch(text, /2023-08-30|2026-04-12T/, "no private dates");
    assert.deepEqual(locked[`/api/explore/search?q=${SECRET}`].hits, []);
    assert.equal(locked[`/api/explore/search?q=${SECRET}`].private_skipped, true);
    assert.deepEqual(locked[`/api/explore/mentions?q=what about ${SECRET} and maya`].hits.map((h: any) => h.id), ["maya-ortiz"]);
    assert.deepEqual(locked["/api/explore/date?d=2026-04-12"].items, []);
    assert.deepEqual(locked["/api/explore/river/2023"].items, []);
    assert.equal(locked["/api/explore/timeline"].first, "2024-03-01", "the private 2023 entry doesn't stretch the timeline");
    assert.ok(!locked["/api/explore/timeline?people=aldo-ferretti"].items.some((i: any) => i.private));
    assert.equal(locked["/api/explore/places"].places.find((p: any) => p.slug === "pine-lake-lodge").first, "2024-03-01");
    assert.doesNotMatch(JSON.stringify(locked["/api/explore/tags"]), /zephyrine/i, "a tag only a private entry uses isn't named");
    assert.ok(!locked["/api/explore/topic/aldo-ferretti"].together.some((t: any) => t.with === "maya-ortiz"));
    assert.ok(!locked["/api/explore/topic/maya-ortiz"].timeline.some((i: any) => i.private));
    assert.ok(!locked["/api/explore/people"].entries.some((e: any) => e.private));
    assert.equal(locked["/api/explore/people"].hidden_private, privateIds.length);
    for (const id of privateIds) assert.deepEqual(locked[`/api/explore/entry/${id}`], { id, title: "Private entry", private: true, locked: true });
    const lockedRiver = locked["/api/explore/river"];
    assert.ok(!lockedRiver.milestones.some((m: any) => m.private || m.what === "birth"), "no private milestones while locked");
    assert.ok(!lockedRiver.spans.some((s: any) => s.private || s.precision === "decade"), "no private spans while locked");
    assert.equal(lockedRiver.years[0].year, 2024);

    await unlock();
    const opened = await everything(get, privateIds);
    const open = JSON.stringify(opened);
    assert.match(open, new RegExp(`${SECRET} surprise for Theo`));
    assert.match(open, /Planning the Zephyrine surprise with Aldo/);
    const openRiver = opened["/api/explore/river"];
    assert.equal(openRiver.milestones.find((m: any) => m.title === `${SECRET} was born`)?.private, true);
    assert.equal(openRiver.spans.find((s: any) => s.title === `${SECRET} years`)?.private, true);
  } finally {
    await close();
  }
});

test("Explore: people over time sorts people into circles and marks calls, places and rough dates", async () => {
  const v = await tempVault();
  try {
    const topic = (type: string, slug: string, title: string, fields: Record<string, any> = {}) => v.upsertTopic({ type, slug, title, fields });
    await topic("people", "me", "Me", { relationship: "self", relations: [{ kind: "works-at", with: "acme" }, { kind: "parent", with: "mom" }] });
    await topic("people", "mom", "Mom");
    await topic("people", "kate", "Kate", { relationship: "sister" });
    await topic("people", "dave", "Dave", { relationship: "college friend" });
    await topic("people", "tom", "Tom", { relations: [{ kind: "works-at", with: "acme" }] });
    await topic("people", "zed", "Zed");
    await topic("orgs", "acme", "Acme");
    await topic("places", "moms", "Mom's house");
    const entry = (title: string, occurred: string, fields: Record<string, any> = {}) => v.createEntry({ title, occurred, body: "x", ...fields });
    await entry("Thanksgiving", "2025-11-27", { people: ["mom", "kate", "me"], written_at: { place: "moms" } });
    await entry("Call with Dave", "2025-11-29", { people: ["dave"] });
    await entry("Standup", "2025-12-01", { topics: ["tom", "acme"] });
    await entry("Met Zed sometime", "2025-11", { occurred_precision: "month", people: ["zed"] });
    await entry("Walk with Dave", "2024-02-02", { people: ["dave"] });
    await entry("Just me", "2025-12-02", { people: ["me"] });

    const r = await (await import("../src/server/explore.ts")).people(v);
    const who = Object.fromEntries(r.people.map((p) => [p.slug, p]));
    assert.equal(who.me, undefined, "the vault owner isn't one of the people");
    assert.equal(who.mom.circle, "family");
    assert.equal(who.kate.circle, "family", "from relationship: sister");
    assert.equal(who.dave.circle, "friends");
    assert.equal(who.tom.circle, "work", "works where the owner works");
    assert.match(who.tom.relation!, /Acme/);
    assert.equal(who.zed.circle, "other");
    assert.deepEqual([who.dave.entries, who.dave.first, who.dave.last], [2, "2024-02-02", "2025-11-29"]);

    const e = Object.fromEntries(r.entries.map((x) => [x.title, x]));
    assert.equal(e["Just me"], undefined, "entries with no one else in them are left out");
    assert.deepEqual(e.Thanksgiving.people.sort(), ["kate", "mom"]);
    assert.equal(e.Thanksgiving.place, "Mom's house");
    assert.equal(e.Thanksgiving.remote, undefined);
    assert.equal(e["Call with Dave"].remote, true);
    assert.deepEqual(e.Standup.people, ["tom"], "people named as topics count");
    assert.deepEqual([e["Met Zed sometime"].fuzzy, e["Met Zed sometime"].date, e["Met Zed sometime"].end], [true, "2025-11-01", "2025-11-30"]);
    assert.deepEqual(r.entries.map((x) => x.date), [...r.entries.map((x) => x.date)].sort(), "oldest first");

    const top = await (await import("../src/server/explore.ts")).people(v, 1);
    assert.deepEqual(top.people.map((p) => p.slug), ["dave"]);
    assert.equal(top.omitted, 4);
    assert.ok(top.entries.every((x) => x.people.every((s) => s === "dave")));
  } finally {
    v.close();
  }
});

test("Explore: behind sign-in, and its routes reload into the app", async () => {
  const web = await mkdtemp(path.join(os.tmpdir(), "llacer-web-"));
  await writeFile(path.join(web, "index.html"), "<!doctype html><title>llacer</title>");
  const { server, close } = await setup({ webRoot: web });
  try {
    for (const p of ["/api/explore/river", "/api/explore/graph", "/api/explore/search?q=maya", "/api/explore/topic/maya-ortiz"]) {
      assert.equal((await fetch(`${server.origin}${p}`)).status, 401, p);
    }
    // A dot in a slug or id isn't a file extension under /explore/.
    for (const p of ["/explore", "/explore/st.-louis", "/explore/timeline?z=months&at=2025-09", "/explore/places", "/explore/tags", "/explore/people?mode=trace&at=2025-12-03&days=14", "/explore/entry/01ABC", "/explore/date/2025-09-19", "/explore/path/theo/june", "/work", "/work/st.-louis", "/work/q4-offsite/p/goals"]) {
      assert.match(await (await fetch(`${server.origin}${p}`)).text(), /<title>llacer<\/title>/, p);
    }
    assert.equal((await fetch(`${server.origin}/missing.js`)).status, 404);
  } finally {
    await close();
  }
});
