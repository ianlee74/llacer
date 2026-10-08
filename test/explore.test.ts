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

const PASSPHRASE = "correct horse battery";

/** The seeded household with a private tier, served, with a signed-in browser. */
async function setup(opts: { webRoot?: string } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  await writeFile(v.identityPath, await protectIdentity(identity, PASSPHRASE));
  await seedExplore(v);
  v.session.lock(); // seeding with a recipient leaves nothing unlocked, but be sure
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, { context, webRoot: opts.webRoot ?? path.join(process.env.LLACER_DATA, "no-web"), log: () => {} });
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
    "/api/explore/river", "/api/explore/river/2023", "/api/explore/river/2026", "/api/explore/graph",
    "/api/explore/path?from=theo&to=aldo-ferretti", "/api/explore/path?from=maya-ortiz&to=aldo-ferretti",
    "/api/explore/topic/maya-ortiz", "/api/explore/topic/aldo-ferretti", "/api/explore/topic/pine-lake-lodge",
    "/api/explore/date?d=2026-04-12", "/api/explore/date?d=2023", `/api/explore/search?q=${SECRET}`, "/api/explore/search?q=surprise",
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
    v.session.lock();

    const locked = await everything(get, privateIds);
    delete locked[`/api/explore/search?q=${SECRET}`].q; // the query itself
    const text = JSON.stringify(Object.values(locked));
    assert.doesNotMatch(text, new RegExp(SECRET), "no private titles, bodies or snippets");
    assert.doesNotMatch(text, /2023-08-30|2026-04-12T/, "no private dates");
    assert.deepEqual(locked[`/api/explore/search?q=${SECRET}`].hits, []);
    assert.equal(locked[`/api/explore/search?q=${SECRET}`].private_skipped, true);
    assert.deepEqual(locked["/api/explore/date?d=2026-04-12"].items, []);
    assert.deepEqual(locked["/api/explore/river/2023"].items, []);
    assert.ok(!locked["/api/explore/topic/aldo-ferretti"].together.some((t: any) => t.with === "maya-ortiz"));
    assert.ok(!locked["/api/explore/topic/maya-ortiz"].timeline.some((i: any) => i.private));
    for (const id of privateIds) assert.deepEqual(locked[`/api/explore/entry/${id}`], { id, title: "Private entry", private: true, locked: true });

    await unlock();
    const open = JSON.stringify(await everything(get, privateIds));
    assert.match(open, new RegExp(`${SECRET} surprise for Theo`));
    assert.match(open, /Planning the Zephyrine surprise with Aldo/);
  } finally {
    await close();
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
    for (const p of ["/explore", "/explore/st.-louis", "/explore/entry/01ABC", "/explore/date/2025-09-19", "/explore/path/theo/june", "/work", "/work/st.-louis", "/work/q4-offsite/p/goals"]) {
      assert.match(await (await fetch(`${server.origin}${p}`)).text(), /<title>llacer<\/title>/, p);
    }
    assert.equal((await fetch(`${server.origin}/missing.js`)).status, 404);
  } finally {
    await close();
  }
});
