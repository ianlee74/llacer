import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import { generateKeypair } from "../src/core/crypto.ts";
import { UnlockPrompt } from "../src/core/unlock.ts";
import { McpContext } from "../src/mcp/tools.ts";
import { ContactError, contactCard, updateContact } from "../src/server/contact.ts";
import { LlacerServer } from "../src/server/server.ts";
import type { LocalVault } from "../src/core/vault.ts";

async function seed(v: LocalVault) {
  await v.upsertTopic({ type: "orgs", slug: "northwind-labs", title: "Northwind Labs" });
  await v.upsertTopic({ type: "orgs", slug: "contoso", title: "Contoso" });
  await v.upsertTopic({
    type: "people", slug: "maya-ortiz", title: "Maya Ortiz",
    fields: {
      job_title: "Designer", emails: [{ value: "maya@example.com", label: "home" }], phones: [{ value: "555-0100", label: "mobile" }],
      relations: [{ kind: "spouse", with: "theo" }, { kind: "works-at", with: "northwind-labs", title: "Designer", from: "2019-03-01" }, { kind: "works-at", with: "contoso", label: "Intern", from: "2017", to: "2018-12-31" }],
    },
  });
  await v.upsertTopic({ type: "people", slug: "theo", title: "Theo" });
  await v.upsertTopic({ type: "pets", slug: "biscuit", title: "Biscuit", fields: { species: "dog", relations: [{ kind: "pet-of", with: "maya-ortiz" }] } });
  await v.upsertTopic({ type: "places", slug: "pine-lake", title: "Pine Lake" });
}

const rejects = async (p: Promise<unknown>, status: number, re: RegExp) => {
  await assert.rejects(p, (e: any) => e instanceof ContactError && e.status === status && re.test(e.message), `${status} ${re}`);
};

test("contact card: what a record shows, and what isn't a contact", async () => {
  const v = await tempVault();
  try {
    await seed(v);
    const maya = contactCard(v, v.getTopic("maya-ortiz")!)!;
    assert.deepEqual(maya.emails, [{ value: "maya@example.com", label: "home" }]);
    assert.deepEqual(maya.phones, [{ value: "555-0100", label: "mobile" }]);
    assert.equal(maya.job_title, "Designer");
    assert.deepEqual(maya.employer, { slug: "northwind-labs", title: "Northwind Labs", job_title: "Designer", from: "2019-03-01", to: undefined });
    assert.deepEqual(maya.past_employers, [{ slug: "contoso", title: "Contoso", job_title: "Intern", from: "2017", to: "2018-12-31" }]);
    assert.deepEqual(maya.websites, []);

    const biscuit = contactCard(v, v.getTopic("biscuit")!)!;
    assert.equal(biscuit.species, "dog");
    assert.equal(biscuit.employer, undefined, "pets have no employer");
    assert.equal(contactCard(v, v.getTopic("pine-lake")!), undefined, "a place isn't a contact record");
  } finally {
    v.close();
  }
});

test("contact card: lists replace, scalars set and clear, values are checked", async () => {
  const v = await tempVault();
  try {
    await seed(v);
    const r = await updateContact(v, "maya-ortiz", {
      emails: [{ value: " Maya@Example.com ", label: "home" }, { value: "maya@work.example.com", label: "work" }, { value: "", label: "old" }],
      phones: [{ value: "555-0100", label: "mobile" }, { value: "(555) 0100", label: "cell" }],
      websites: [{ value: "example.com/maya" }],
      handles: [{ value: "mayao", label: "instagram" }],
      pronouns: "she/her", birthday: "--03-08", department: "  Brand  ",
    });
    assert.deepEqual(r.contact.emails, [{ value: "Maya@Example.com", label: "home" }, { value: "maya@work.example.com", label: "work" }], "trimmed, empty rows dropped");
    assert.deepEqual(r.contact.phones, [{ value: "555-0100", label: "mobile" }, { value: "(555) 0100", label: "cell" }], "the same number with another label is kept");
    assert.deepEqual(r.contact.websites, [{ value: "https://example.com/maya" }], "a bare address gets its scheme");
    assert.equal(r.contact.pronouns, "she/her");
    assert.equal(r.contact.birthday, "--03-08");
    assert.equal(r.contact.department, "Brand");
    assert.equal(r.contact.job_title, "Designer", "an untouched field stays");

    const cleared = await updateContact(v, "maya-ortiz", { department: null, pronouns: "", phones: [] });
    assert.equal(cleared.contact.department, undefined);
    assert.equal(cleared.contact.pronouns, undefined);
    assert.deepEqual(cleared.contact.phones, []);
    assert.equal((v.getTopic("maya-ortiz")!.meta as any).phones, undefined, "an emptied list leaves the note");
    assert.equal(cleared.contact.birthday, "--03-08");

    await rejects(updateContact(v, "maya-ortiz", { emails: [{ value: "not an email" }] }), 400, /email/);
    await rejects(updateContact(v, "maya-ortiz", { websites: [{ value: "http://" }] }), 400, /web address/);
    await rejects(updateContact(v, "maya-ortiz", { birthday: "March 8" }), 400, /YYYY-MM-DD/);
    await rejects(updateContact(v, "maya-ortiz", { birthday: "1990-13-01" }), 400, /isn't a date/);
    await rejects(updateContact(v, "maya-ortiz", { custom: [{ value: "AB123" }] }), 400, /label/);
    await rejects(updateContact(v, "maya-ortiz", { species: "human" }), 400, /person has no species/);
    await rejects(updateContact(v, "biscuit", { job_title: "Good boy" }), 400, /pet has no job title/);
    await rejects(updateContact(v, "northwind-labs", { employer: { org: "contoso" } }), 400, /Only a person/);
    await rejects(updateContact(v, "pine-lake", { emails: [] }), 400, /isn't a contact record/);
    await rejects(updateContact(v, "nobody", { emails: [] }), 404, /no record/);
  } finally {
    v.close();
  }
});

test("contact card: the employer is one open works-at stint", async () => {
  const v = await tempVault();
  try {
    await seed(v);
    const stints = () => (v.getTopic("maya-ortiz")!.meta.relations as any[]).filter((r) => r.kind === "works-at");

    // A new title goes on the open stint too (and replaces the import's `title`).
    let r = await updateContact(v, "maya-ortiz", { job_title: "Design Lead" });
    assert.equal(r.contact.employer?.job_title, "Design Lead");
    const open = stints().find((s) => !s.to);
    assert.equal(open.label, "Design Lead");
    assert.equal(open.title, undefined);
    assert.equal(stints().find((s) => s.with === "contoso").label, "Intern", "a closed stint keeps its title");

    // The same employer keeps its stint and can learn when it started.
    r = await updateContact(v, "maya-ortiz", { employer: { org: "northwind-labs", since: "2019-01-15" } });
    assert.equal(stints().filter((s) => !s.to).length, 1);
    assert.equal(r.contact.employer?.from, "2019-01-15");

    // A different one closes it today and opens a new stint.
    r = await updateContact(v, "maya-ortiz", { employer: { org: "contoso", since: "2026-10-01" }, job_title: "Principal Designer" });
    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual(r.contact.employer, { slug: "contoso", title: "Contoso", job_title: "Principal Designer", from: "2026-10-01", to: undefined });
    const northwind = stints().find((s) => s.with === "northwind-labs");
    assert.ok(northwind.to === today || northwind.to === new Date(Date.now() - 864e5).toISOString().slice(0, 10) || northwind.to === new Date(Date.now() + 864e5).toISOString().slice(0, 10), `closed today (${northwind.to})`);
    assert.equal(r.contact.past_employers?.[0].slug, "northwind-labs");
    assert.equal(r.contact.past_employers?.[0].job_title, "Design Lead", "the old stint keeps the title it had");
    assert.ok((v.getTopic("maya-ortiz")!.meta.relations as any[]).some((x) => x.kind === "spouse"), "other relations are untouched");

    // A new organization by name is created; a known name is reused.
    r = await updateContact(v, "maya-ortiz", { employer: { new_org: "Fabrikam" } });
    assert.equal(r.created_org, "fabrikam");
    assert.equal(v.getTopic("fabrikam")?.meta.type, "orgs");
    assert.equal(r.contact.employer?.slug, "fabrikam");
    r = await updateContact(v, "maya-ortiz", { employer: { new_org: "Northwind Labs" } });
    assert.equal(r.created_org, undefined);
    assert.equal(r.contact.employer?.slug, "northwind-labs");
    await rejects(updateContact(v, "maya-ortiz", { employer: { new_org: "Theo" } }), 409, /people record/);
    await rejects(updateContact(v, "maya-ortiz", { employer: { org: "pine-lake" } }), 400, /isn't an organization/);
    await rejects(updateContact(v, "maya-ortiz", { employer: { org: "nowhere" } }), 404, /no organization/);
    await rejects(updateContact(v, "maya-ortiz", { employer: {} }), 400, /Name the employer/);

    // No employer: the stint ends.
    r = await updateContact(v, "maya-ortiz", { employer: null });
    assert.equal(r.contact.employer, undefined);
    assert.equal(stints().filter((s) => !s.to).length, 0);
    assert.equal(r.contact.job_title, "Principal Designer", "the title is kept until it's changed");
  } finally {
    v.close();
  }
});

test("contact card: name, aliases, notes, dates, other relations and type-specific fields", async () => {
  const v = await tempVault();
  try {
    await seed(v);
    let r = await updateContact(v, "maya-ortiz", {
      title: " Maya Ortiz-Lee ", aliases: ["Maya", "Maya Ortiz-Lee", "", "M. Ortiz", "Maya"], summary: "Designer. Theo's wife.\n",
      dates: [{ label: "anniversary", date: "2015-06-20" }, { label: "", date: "" }],
      relations: [{ kind: "friend", with: "theo" }, { kind: "Manager", with: "theo", label: "Boss", from: "2020" }],
    });
    const t = v.getTopic("maya-ortiz")!;
    assert.equal(t.meta.title, "Maya Ortiz-Lee");
    assert.deepEqual(t.meta.aliases, ["Maya", "M. Ortiz"], "trimmed, deduplicated, the name itself left out");
    assert.equal(t.body.trim(), "Designer. Theo's wife.");
    assert.deepEqual(r.contact.dates, [{ label: "anniversary", date: "2015-06-20" }]);
    assert.deepEqual(r.contact.others.map((x) => [x.kind, x.with, x.title, x.label, x.from]), [["friend", "theo", "Theo", undefined, undefined], ["manager", "theo", "Theo", "Boss", "2020"]]);
    assert.ok(t.meta.relations!.some((x: any) => x.kind === "spouse" && x.with === "theo"), "family relations are kept");
    assert.equal(t.meta.relations!.filter((x: any) => x.kind === "works-at").length, 2, "employment is kept");
    assert.ok(v.contactDates().some((d) => d.topic === "maya-ortiz" && d.kind === "marriage"), "the anniversary is on the timeline");

    r = await updateContact(v, "maya-ortiz", { relations: [], dates: [], summary: "" });
    assert.deepEqual(r.contact.others, []);
    assert.equal((v.getTopic("maya-ortiz")!.meta as any).dates, undefined);
    assert.equal(v.getTopic("maya-ortiz")!.body, "");
    assert.equal(v.getTopic("maya-ortiz")!.meta.relations!.length, 3, "spouse and the two stints stay");

    await rejects(updateContact(v, "maya-ortiz", { title: "  " }), 400, /name can't be empty/);
    await rejects(updateContact(v, "maya-ortiz", { dates: [{ label: "anniversary", date: "June 2015" }] }), 400, /is a date/);
    await rejects(updateContact(v, "maya-ortiz", { dates: [{ label: "", date: "2015" }] }), 400, /Say what/);
    await rejects(updateContact(v, "maya-ortiz", { relations: [{ kind: "sibling", with: "theo" }] }), 400, /Family lens/);
    await rejects(updateContact(v, "maya-ortiz", { relations: [{ kind: "works-at", with: "contoso" }] }), 400, /Employers/);
    await rejects(updateContact(v, "maya-ortiz", { relations: [{ kind: "friend", with: "maya-ortiz" }] }), 400, /itself/);
    await rejects(updateContact(v, "maya-ortiz", { relations: [{ kind: "friend", with: "nobody" }] }), 400, /no record/);
    await rejects(updateContact(v, "maya-ortiz", { private: { notes: "x" } }), 400, /isn't set up/);

    await rejects(updateContact(v, "northwind-labs", { start: "soon" }), 400, /start is a date/);
    const org = await updateContact(v, "northwind-labs", { role: "Consultant", start: "2024-01", end: "" });
    assert.equal(org.contact.role, "Consultant");
    assert.equal(org.contact.start, "2024-01");
    const pet = await updateContact(v, "biscuit", { vet: "Dr. Example", trainer: "Pawsitive" });
    assert.equal(pet.contact.vet, "Dr. Example");
    assert.equal(pet.contact.trainer, "Pawsitive");
  } finally {
    v.close();
  }
});

test("contact card: ID numbers and private notes, unlocked only", async () => {
  const { identity, recipient } = await generateKeypair();
  const v = await tempVault({ recipient });
  try {
    await seed(v);
    await rejects(updateContact(v, "maya-ortiz", { private: { ids: [{ kind: "passport", value: "X1" }] } }), 423, /Unlock/);
    v.session.unlock(identity, 15);
    await v.loadPrivate();
    await updateContact(v, "maya-ortiz", { private: { ids: [{ kind: "passport", value: " X123 ", expires: "2030-01-01" }, { kind: "", value: "" }], notes: "Allergic to penicillin." } });
    let p = v.readTopic("maya-ortiz", 0).private as any;
    assert.deepEqual(p.ids, [{ kind: "passport", value: "X123", expires: "2030-01-01" }]);
    assert.equal(p.notes.trim(), "Allergic to penicillin.");
    const pub = v.getTopic("maya-ortiz")!;
    assert.equal((pub.meta as any).ids, undefined, "nothing private lands in the public note");
    assert.ok(!pub.body.includes("penicillin"));

    // The list replaces: an edited number replaces the old one, notes stay when not given.
    await updateContact(v, "maya-ortiz", { private: { ids: [{ kind: "passport", value: "X124" }, { kind: "license", value: "D-55", note: "Oregon" }] } });
    p = v.readTopic("maya-ortiz", 0).private as any;
    assert.deepEqual(p.ids.map((x: any) => [x.kind, x.value, x.note]), [["passport", "X124", undefined], ["license", "D-55", "Oregon"]]);
    assert.equal(p.notes.trim(), "Allergic to penicillin.");
    await updateContact(v, "maya-ortiz", { private: { ids: [], notes: "" } });
    assert.equal(v.readTopic("maya-ortiz", 0).private, undefined, "emptied: nothing private left");
    await rejects(updateContact(v, "maya-ortiz", { private: { ids: [{ kind: "", value: "9" }] } }), 400, /what kind/);
    await rejects(updateContact(v, "maya-ortiz", { private: { ids: [{ kind: "ktn", value: "" }] } }), 400, /its number/);

    // Locked again: the whole change is refused, public fields included.
    v.session.lock();
    await rejects(updateContact(v, "maya-ortiz", { pronouns: "they/them", private: { notes: "x" } }), 423, /Unlock/);
    assert.equal(contactCard(v, v.getTopic("maya-ortiz")!)!.pronouns, undefined);
  } finally {
    v.close();
  }
});

test("contact card: over HTTP, in the topic record and behind the sign-in", async () => {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  await seed(v);
  const context = new McpContext(v, { opened: true, unlock: new UnlockPrompt(v, { open: () => {} }) });
  const server = new LlacerServer(v, { context, webRoot: path.join(process.env.LLACER_DATA, "no-web"), log: () => {} });
  await server.start(0);
  try {
    const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
    const call = async (method: string, p: string, body?: unknown) => {
      const res = await fetch(`${server.origin}${p}`, { method, headers: { cookie, "x-llacer": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, data: await res.json() as any };
    };
    const rec = (await call("GET", "/api/explore/topic/maya-ortiz")).data;
    assert.equal(rec.contact.employer.slug, "northwind-labs");
    assert.equal(rec.contact.emails[0].value, "maya@example.com");
    assert.equal((await call("GET", "/api/explore/topic/pine-lake")).data.contact, undefined);

    const put = await call("PUT", "/api/contacts/maya-ortiz", { phones: [{ value: "555-0199", label: "work" }], websites: [{ value: "maya.example.com" }] });
    assert.equal(put.status, 200);
    assert.deepEqual(put.data.contact.phones, [{ value: "555-0199", label: "work" }]);
    assert.equal((await call("GET", "/api/explore/topic/maya-ortiz")).data.contact.websites[0].value, "https://maya.example.com");

    assert.equal((await call("PUT", "/api/contacts/maya-ortiz", { emails: [{ value: "nope" }] })).status, 400);
    assert.equal((await call("PUT", "/api/contacts/pine-lake", { emails: [] })).status, 400);
    assert.equal((await call("PUT", "/api/contacts/nobody", { emails: [] })).status, 404);
    assert.equal((await call("PUT", "/api/contacts/%E0%A4%A", { emails: [] })).status, 400, "a malformed address isn't a server error");

    const csrf = await fetch(`${server.origin}/api/contacts/maya-ortiz`, { method: "PUT", headers: { cookie, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(csrf.status, 403, "a write needs the x-llacer header");
    const anon = await fetch(`${server.origin}/api/contacts/maya-ortiz`, { method: "PUT", headers: { "x-llacer": "1", "Content-Type": "application/json" }, body: "{}" });
    assert.equal(anon.status, 401, "and the sign-in");
  } finally {
    await server.stop();
    v.close();
  }
});
