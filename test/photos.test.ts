// Food photos: uploads, the inbox, kept photos in media/, label photos on foods, photo_view, and
// the photos reaching Claude in both engines. The images are recorded fixtures (a 1×1 JPEG and
// PNG); nothing here calls Claude or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { tempVault } from "./helpers.ts";
import { FakeAnthropic } from "./fixtures/fake-anthropic.ts";
import { PhotoStage, sniffPhoto, vaultPhotoPath } from "../src/core/photos.ts";
import { parseDoc } from "../src/core/frontmatter.ts";
import { localIso } from "../src/core/time.ts";
import { createMcpServer } from "../src/mcp/tools.ts";
import { userContent, withPhotos } from "../src/agent/prompts.ts";
import { LlacerServer } from "../src/server/server.ts";
import { ClaudeCodeEngine } from "../src/agent/claude-code.ts";
import { ApiEngine } from "../src/agent/api.ts";
import { EngineRouter } from "../src/agent/router.ts";
import { Worker } from "../src/agent/worker.ts";

const fixture = (name: string) => readFile(fileURLToPath(new URL(`./fixtures/photos/${name}`, import.meta.url)));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));

/** Oat cereal as USDA lists it, per 100 g. */
const CEREAL = {
  name: "Toasted oat cereal", serving: { label: "100 g", g: 100 },
  nutrients: { calories: 380, protein: 13, total_fat: 6.7, total_carbohydrate: 73, dietary_fiber: 10, sodium: 500, vitamin_b12: 5.6 },
  source: { type: "usda-fdc" as const, ref: "fdc:100", title: "USDA FoodData Central" },
};

test("photos: uploads are checked by their bytes, read back, and gone after 7 days", async () => {
  const stage = new PhotoStage(await mkdtemp(path.join(os.tmpdir(), "llacer-uploads-")));
  const jpeg = await fixture("label.jpg");
  const png = await fixture("plate.png");
  assert.equal(sniffPhoto(jpeg), "image/jpeg");
  assert.equal(sniffPhoto(png), "image/png");

  const a = await stage.add(jpeg, { taken: "2026-10-13T12:15:00-05:00" });
  assert.match(a.id, /^p_[0-9a-f]{12}$/);
  assert.equal(a.type, "image/jpeg");
  assert.equal(a.taken, "2026-10-13T17:15:00.000Z");
  const back = await stage.read(a.id);
  assert.deepEqual(back!.data, jpeg);
  assert.equal((await stage.add(png)).type, "image/png");

  await assert.rejects(stage.add(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), /isn't a JPEG, PNG or WebP/, "the bytes decide, not the name");
  await assert.rejects(stage.add(Buffer.alloc(0)), /empty/);
  await assert.rejects(stage.add(Buffer.concat([jpeg, Buffer.alloc(5 * 1024 * 1024)])), /over 5 MB/);
  assert.equal(await stage.info("p_../../etc"), undefined, "only upload ids");

  // A week later, unused uploads are deleted.
  const old = new Date(Date.now() - 8 * 86_400_000);
  for (const f of [`${a.id}.jpg`, `${a.id}.json`]) await utimes(path.join(stage.dir, f), old, old);
  assert.equal(await stage.prune(), 1);
  assert.equal(await stage.read(a.id), undefined);
});

test("photos: only images under media/ and inbox/ can be read, never outside the vault", async () => {
  const root = path.resolve(os.tmpdir(), "vault");
  assert.ok(vaultPhotoPath(root, "media/2026/10/2026-10-13-lunch.jpg"));
  assert.ok(vaultPhotoPath(root, "inbox/IMG_1.png"));
  for (const bad of ["media/../journal/x.jpg", "journal/2026/x.jpg", "media/2026/notes.md", "/etc/passwd.jpg", "inbox/./x.jpg", "media//x.jpg", "..\\media\\x.jpg"]) {
    assert.equal(vaultPhotoPath(root, bad), undefined, bad);
  }
});

test("photos: a meal photo is kept in media/ with its entry (public only; nothing kept when the save fails)", async () => {
  const v = await tempVault();
  await v.foods.upsert({ name: "Grilled salmon", serving: { label: "100 g", g: 100 }, nutrients: { calories: 206, protein: 22, total_fat: 12, total_carbohydrate: 0 } });
  const up = await v.photos.stage.add(await fixture("label.jpg"));

  // An unknown food: refused, and the photo isn't kept.
  await assert.rejects(v.createEntry({ title: "Lunch", occurred: "2026-10-13T12:30:00-05:00", intake: [{ food: "mystery-stew", qty: 1 }], photos: [{ photo: up.id, meal: "lunch" }] }), /mystery-stew/);
  assert.equal(existsSync(v.p("media")), false);

  const r = await v.createEntry({
    title: "Salmon lunch", occurred: "2026-10-13T12:30:00-05:00", body: "Salmon at the desk.",
    intake: [{ food: "grilled-salmon", qty: 6, unit: "oz", meal: "lunch", estimated: true }],
    photos: [{ photo: up.id, meal: "lunch", caption: "From above" }],
  });
  const e = v.getEntry(r.id)!;
  assert.deepEqual(e.meta.photos, [{ path: "media/2026/10/2026-10-13-lunch.jpg", meal: "lunch", caption: "From above" }]);
  assert.deepEqual(await readFile(v.p("media/2026/10/2026-10-13-lunch.jpg")), await fixture("label.jpg"));
  const text = await readFile(v.p(e.path), "utf8");
  assert.match(text, /- Photo \(lunch\): !\[\[media\/2026\/10\/2026-10-13-lunch\.jpg\]\] From above/, "Obsidian shows it in the Logged section");

  // Adding the same photo again doesn't duplicate it; another one gets its own name.
  const second = await v.photos.stage.add(await fixture("plate.png"));
  await v.updateEntryMeta(r.id, { add_photos: [{ photo: "media/2026/10/2026-10-13-lunch.jpg" }, { photo: second.id, meal: "lunch" }] } as any);
  assert.deepEqual(v.getEntry(r.id)!.meta.photos!.map((p) => p.path), ["media/2026/10/2026-10-13-lunch.jpg", "media/2026/10/2026-10-13-lunch.png"]);

  // A private entry can't have one: the photo would be public.
  await assert.rejects(v.createEntry({ title: "Private", photos: [{ photo: up.id }] }, { private: true }), /private entry can't have them/);
  await assert.rejects(v.createEntry({ title: "Gone", photos: [{ photo: "p_000000000000" }] }), /isn't here/);
});

test("photos: the inbox lists dropped photos (and why some can't be used); using one moves it into media/", async () => {
  const v = await tempVault();
  await mkdir(v.p("inbox"));
  await writeFile(v.p("inbox", "IMG_2041.jpg"), await fixture("label.jpg"));
  await writeFile(v.p("inbox", "IMG_2042.HEIC"), "heic");
  await writeFile(v.p("inbox", "notes.txt"), "hi");
  const inbox = await v.photos.inbox();
  assert.deepEqual(inbox.map((p) => [p.path, p.problem]).sort(), [
    ["inbox/IMG_2041.jpg", undefined],
    ["inbox/IMG_2042.HEIC", "HEIC photos can't be read: export it as JPEG."],
    ["inbox/notes.txt", "Not a JPEG, PNG or WebP photo."],
  ]);
  const r = await v.createEntry({ title: "Dinner", occurred: "2026-10-12T19:00:00-05:00", photos: [{ photo: "inbox/IMG_2041.jpg", meal: "dinner" }] });
  assert.equal(v.getEntry(r.id)!.meta.photos![0].path, "media/2026/10/2026-10-12-dinner.jpg");
  assert.equal(existsSync(v.p("inbox", "IMG_2041.jpg")), false, "moved, not copied");
});

test("foods: a label photo is kept with its source, % Daily Values convert, and a logged food keeps its serving", async () => {
  const v = await tempVault();
  await v.foods.upsert(CEREAL);
  await v.createEntry({ title: "Breakfast", occurred: "2026-10-12T07:30:00-05:00", intake: [{ food: "toasted-oat-cereal", qty: 1, meal: "breakfast" }] });
  const before = (await v.foods.nutrientsOf("toasted-oat-cereal")).nutrients.calories;

  // The box's label: per 2/3 cup (28 g). The food is logged per 100 g, so the values are scaled to it.
  const up = await v.photos.stage.add(await fixture("label.jpg"));
  const r = await v.foods.upsert({
    slug: "toasted-oat-cereal", serving: { label: "2/3 cup", g: 28 },
    nutrients: { calories: 100, total_fat: 2, saturated_fat: 0.5, sodium: 140, total_carbohydrate: 20, dietary_fiber: 3, total_sugars: 1, protein: 3 },
    percent_dv: { calcium: 10, iron: 50, vitamin_d: 10 },
    source: { type: "label", ref: up.id, note: "Photo of the box" },
  });
  const f = r.food;
  assert.deepEqual(f.serving, { label: "100 g", g: 100 }, "the serving entries logged stays");
  assert.deepEqual(f.portions, [{ label: "2/3 cup", g: 28 }], "the label's serving becomes a portion");
  assert.equal(f.nutrients!.calories, 357, "100 × 100/28");
  assert.equal(f.nutrients!.calcium, 464, "10% of 1,300 mg, scaled");
  assert.equal(f.nutrients!.vitamin_b12, 5.6, "what the label doesn't list keeps its USDA value");
  assert.match(r.warnings.join(" "), /Kept the serving "100 g"/);
  const label = f.sources!.find((s) => s.type === "label")!;
  const today = localIso().slice(0, 10);
  assert.equal(label.ref, `media/${today.slice(0, 4)}/${today.slice(5, 7)}/${today}-toasted-oat-cereal-label.jpg`, "the photo is kept with the label source");
  assert.ok(existsSync(v.p(label.ref!)));
  const read = await v.foods.read("toasted-oat-cereal");
  assert.equal(read.nutrient_sources.calories, label.key);
  assert.equal(read.nutrient_sources.vitamin_b12, "usda");
  assert.notEqual((await v.foods.nutrientsOf("toasted-oat-cereal")).nutrients.calories, before, "the logged breakfast picks up the label's values");
  assert.equal((await v.foods.amount("toasted-oat-cereal", 1, "2/3 cup")).grams, 28, "and 2/3 cup can be logged now");

  // The same photo again (a follow-up correction) reuses the kept copy.
  const again = await v.foods.upsert({ slug: "toasted-oat-cereal", nutrients: { total_sugars: 1.2 }, source: { type: "label", ref: up.id, note: "Sugars checked" } });
  assert.deepEqual([...new Set(again.food.sources!.filter((s) => s.type === "label").map((s) => s.ref))], [label.ref]);

  // A food nobody has logged just takes the label's serving.
  const bar = await v.foods.upsert({ name: "Oat bar", serving: { label: "100 g", g: 100 }, nutrients: { calories: 400, protein: 8, total_fat: 14, total_carbohydrate: 62 } });
  const relabeled = await v.foods.upsert({ slug: bar.food.slug, serving: { label: "1 bar", g: 40 }, nutrients: { calories: 160, protein: 3, total_fat: 6, total_carbohydrate: 24 }, source: { type: "label" } });
  assert.deepEqual(relabeled.food.serving, { label: "1 bar", g: 40 });
  assert.equal(relabeled.food.nutrients!.calories, 160);

  // A logged serving with no weight can't be compared: say so, unless the user says to replace it.
  await v.foods.upsert({ name: "Granola", serving: { label: "1 bowl" }, nutrients: { calories: 300, protein: 8, total_fat: 10, total_carbohydrate: 45 } });
  await v.createEntry({ title: "Snack", intake: [{ food: "granola", qty: 1 }] });
  await assert.rejects(v.foods.upsert({ slug: "granola", serving: { label: "1/2 cup", g: 50 }, nutrients: { calories: 220 }, source: { type: "label" } }), /no weight to compare/);
  const replaced = await v.foods.upsert({ slug: "granola", serving: { label: "1/2 cup", g: 50 }, replace_serving: true, nutrients: { calories: 220, protein: 5, total_fat: 8, total_carbohydrate: 32 }, source: { type: "label" } });
  assert.deepEqual(replaced.food.serving, { label: "1/2 cup", g: 50 });

  // Labels round, but calories must still match the macros; a nutrient without a Daily Value can't be a %.
  await assert.rejects(v.foods.upsert({ name: "Wrong label", serving: { label: "1 cup", g: 30 }, nutrients: { calories: 300, protein: 2, total_fat: 1, total_carbohydrate: 20 }, source: { type: "label" } }), /don't add up/);
  await assert.rejects(v.foods.upsert({ slug: "granola", percent_dv: { trans_fat: 5 } }), /no FDA Daily Value/);
});

test("MCP: photo_view shows the image, photo_inbox lists the inbox, entries take photos", async () => {
  const v = await tempVault();
  const server = createMcpServer(v);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  try {
    const up = await v.photos.stage.add(await fixture("label.jpg"), { taken: "2026-10-13T12:00:00Z" });
    const seen: any = await client.callTool({ name: "photo_view", arguments: { photo: up.id } });
    assert.equal(seen.content[0].type, "text");
    assert.match(seen.content[0].text, new RegExp(`Photo ${up.id}, taken 2026-10-13`));
    assert.deepEqual(seen.content[1], { type: "image", mimeType: "image/jpeg", data: (await fixture("label.jpg")).toString("base64") });
    const bad: any = await client.callTool({ name: "photo_view", arguments: { photo: "journal/2026/x.jpg" } });
    assert.equal(bad.isError, true);

    await mkdir(v.p("inbox"));
    await writeFile(v.p("inbox", "plate.png"), await fixture("plate.png"));
    const inbox: any = await client.callTool({ name: "photo_inbox", arguments: {} });
    assert.deepEqual(JSON.parse(inbox.content[0].text).photos.map((p: any) => p.path), ["inbox/plate.png"]);

    const made: any = await client.callTool({ name: "create_entry", arguments: { title: "Plate", occurred: "2026-10-13T18:00:00-05:00", photos: [{ photo: "inbox/plate.png", meal: "dinner" }] } });
    const id = JSON.parse(made.content[0].text).id;
    assert.equal(v.getEntry(id)!.meta.photos![0].path, "media/2026/10/2026-10-13-dinner.png");
    const view: any = await client.callTool({ name: "photo_view", arguments: { photo: "media/2026/10/2026-10-13-dinner.png" } });
    assert.equal(view.content[1].mimeType, "image/png");
  } finally {
    await client.close();
  }
});

test("prompts: a message's photos go to Claude as images, marked in its text", () => {
  assert.equal(withPhotos("lunch", ["p_aaaaaaaaaaaa"]), "lunch\n\n[photo p_aaaaaaaaaaaa]");
  assert.equal(withPhotos("  ", ["p_aaaaaaaaaaaa", "p_bbbbbbbbbbbb"]), "[photo p_aaaaaaaaaaaa] [photo p_bbbbbbbbbbbb] (sent without a message)");
  assert.equal(withPhotos("hi"), "hi");
  const content = userContent({ id: "j", conversation: "c", text: "lunch", photos: [{ id: "p_aaaaaaaaaaaa", type: "image/jpeg", data: "AAAA" }], mcp: { url: "", token: "" } });
  assert.deepEqual(content[0], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } });
  assert.deepEqual(content[1], { type: "text", text: "lunch\n\n[photo p_aaaaaaaaaaaa]" });
});

/** A server, a signed-in browser and a worker: Claude Code (fake claude), or the API engine (fake client). */
async function serve(opts: { api?: FakeAnthropic } = {}) {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const cookie = (await fetch(server.launchUrl, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
  const req = (p: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    fetch(`${server.origin}${p}`, { ...init, headers: { cookie, "Content-Type": "application/json", "x-llacer": "1", ...init.headers } });
  const json = async (p: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
    const res = await req(p, init);
    return { status: res.status, data: await res.json() };
  };
  let worker: Worker | undefined;
  const onClose = (c: string) => worker?.conversationClosed(c);
  const claudeCode = new ClaudeCodeEngine({ claude: opts.api ? path.join(process.env.LLACER_DATA, "no-such-claude") : [process.execPath, FAKE_CLAUDE], onClose });
  const engine = opts.api ? new EngineRouter({ claudeCode, api: new ApiEngine({ client: opts.api as any, onClose }) }) : claudeCode;
  worker = new Worker({ url: server.origin, token: server.workerToken, engine });
  void worker.run();
  const chat = async (body: Record<string, unknown>) => {
    const job = (await json("/api/jobs", { method: "POST", body: JSON.stringify(body) })).data;
    const res = await fetch(`${server.origin}/api/jobs/${job.id}/stream`, { headers: { cookie } });
    const events = (await res.text()).split("\n\n").filter((x) => x.startsWith("data: ")).map((x) => JSON.parse(x.slice(6)));
    return { job, events, text: events.filter((e) => e.t === "text").map((e) => e.text).join(""), result: events.findLast((e) => e.t === "result") };
  };
  const upload = async (bytes: Buffer) => json("/api/uploads", { method: "POST", body: bytes as any, headers: { "Content-Type": "image/jpeg", "x-photo-taken": "2026-10-13T12:00:00Z" } });
  return { v, server, req, json, chat, upload, cookie, close: async () => { worker!.stop(); await server.stop(); v.close(); } };
}

test("web: upload a photo, send it with a message, and Claude Code sees it as an image", async () => {
  const s = await serve();
  try {
    const jpeg = await fixture("label.jpg");
    const up = await s.upload(jpeg);
    assert.equal(up.status, 200);
    assert.equal(up.data.type, "image/jpeg");
    const back = await s.req(`/api/uploads/${up.data.id}`);
    assert.equal(back.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(Buffer.from(await back.arrayBuffer()), jpeg);

    assert.equal((await s.upload(Buffer.from("not a photo"))).status, 400);
    const noCsrf = await fetch(`${s.server.origin}/api/uploads`, { method: "POST", body: jpeg, headers: { cookie: s.cookie } });
    assert.equal(noCsrf.status, 403);
    const signedOut = await fetch(`${s.server.origin}/api/uploads/${up.data.id}`);
    assert.equal(signedOut.status, 401);

    const r = await s.chat({ text: "photos please", photos: [up.data.id] });
    assert.equal(r.result.ok, true, r.result.error);
    assert.equal(r.text, `saw 1 image(s): image/jpeg ${jpeg.length} bytes | photos please\n\n[photo ${up.data.id}]`);

    // The turn keeps its photos; a photo alone is a message too.
    let doc: any;
    for (let i = 0; i < 100 && !doc?.turns?.length; i++) {
      doc = (await s.json(`/api/conversations/${r.job.conversation}`)).data;
      await new Promise((res) => setTimeout(res, 30));
    }
    assert.deepEqual(doc.turns[0].photos, [up.data.id]);
    const alone = await s.chat({ text: "", photos: [up.data.id] });
    assert.equal(alone.result.ok, true);
    let listed: any;
    for (let i = 0; i < 100 && !listed; i++) {
      listed = (await s.json("/api/conversations")).data.items.find((c: any) => c.id === alone.job.conversation);
      if (!listed) await new Promise((res) => setTimeout(res, 30));
    }
    assert.equal(listed.title, "Photo");

    // A photo that isn't there (or too many) is refused before anything runs.
    assert.equal((await s.json("/api/jobs", { method: "POST", body: JSON.stringify({ text: "x", photos: ["p_000000000000"] }) })).status, 400);
    assert.equal((await s.json("/api/jobs", { method: "POST", body: JSON.stringify({ text: "x", photos: ["../../x"] }) })).status, 400);
    assert.equal((await s.json("/api/jobs", { method: "POST", body: JSON.stringify({ text: "x", photos: Array(5).fill(up.data.id) }) })).status, 400);
  } finally {
    await s.close();
  }
});

test("API engine: the photo goes as an image block, and photo_view's image comes back as an image", async () => {
  const fake = new FakeAnthropic();
  const s = await serve({ api: fake });
  try {
    const up = await s.upload(await fixture("label.jpg"));
    const conv = (await s.chat({ text: "first" })).job.conversation; // asks for API credits
    const r = await s.chat({ text: "lunch", conversation: conv, approve_api: true, photos: [up.data.id] });
    assert.equal(r.result.ok, true, r.result.error);
    const sent = fake.calls.at(-1)!.messages.at(-1)!.content as any[];
    assert.equal(sent[0].type, "image");
    assert.equal(sent[0].source.media_type, "image/jpeg");
    assert.equal(sent[1].text, `lunch\n\n[photo ${up.data.id}]`);

    await s.chat({ text: `call photo_view {"photo":"${up.data.id}"}`, conversation: conv });
    const results = fake.calls.at(-1)!.messages.at(-1)!.content as any[];
    const toolResult = results.find((c) => c.type === "tool_result");
    assert.deepEqual(toolResult.content.map((c: any) => c.type), ["text", "image"]);
    assert.equal(toolResult.content[1].source.media_type, "image/jpeg");
  } finally {
    await s.close();
  }
});

test("Health API: meal photos on the day, label photos on the food, and only kept photos are served", async () => {
  const s = await serve();
  try {
    const { v } = s;
    await v.foods.upsert({ name: "Grilled salmon", serving: { label: "100 g", g: 100 }, nutrients: { calories: 206, protein: 22, total_fat: 12, total_carbohydrate: 0 } });
    const plate = await v.photos.stage.add(await fixture("plate.png"));
    await v.createEntry({ title: "Salmon dinner", occurred: "2026-10-13T19:00:00-05:00", intake: [{ food: "grilled-salmon", qty: 170, unit: "g", meal: "dinner", estimated: true }], photos: [{ photo: plate.id, meal: "dinner" }] });
    const label = await v.photos.stage.add(await fixture("label.jpg"));
    await v.foods.upsert({ slug: "grilled-salmon", nutrients: { sodium: 60 }, source: { type: "label", ref: label.id } });

    const day = (await s.json("/api/health/day?d=2026-10-13")).data;
    assert.equal(day.photos.length, 1);
    assert.equal(day.photos[0].path, "media/2026/10/2026-10-13-dinner.png");
    assert.equal(day.photos[0].meal, "dinner");
    assert.equal(day.photos[0].entry_title, "Salmon dinner");
    assert.equal((await s.json("/api/health/day?d=2026-10-12")).data.photos, undefined);

    const food = (await s.json("/api/health/foods/grilled-salmon")).data;
    assert.equal(food.photos.length, 1);
    assert.match(food.photos[0], /^media\/\d{4}\/\d{2}\/\d{4}-\d{2}-\d{2}-grilled-salmon-label\.jpg$/);

    const img = await s.req(`/api/health/photo?path=${encodeURIComponent(day.photos[0].path)}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    await writeFile(v.p("journal", "secret.jpg"), await fixture("label.jpg"));
    for (const bad of ["journal/secret.jpg", "media/../journal/secret.jpg", "inbox/x.jpg", "media/2026/10/none.jpg"]) {
      const res = await s.req(`/api/health/photo?path=${encodeURIComponent(bad)}`);
      assert.ok(res.status === 400 || res.status === 404, `${bad}: ${res.status}`);
    }
    // The food page's "Edit values" sets the serving the values are per, as before.
    const edited = (await s.json("/api/health/foods/grilled-salmon", { method: "PUT", body: JSON.stringify({ serving: { label: "1 fillet", g: 170 }, nutrients: { calories: 350, protein: 37, total_fat: 20 } }) })).data;
    assert.equal(edited.food.serving.label, "1 fillet");
    assert.equal(parseDoc<any>(await readFile(v.p("foods/grilled-salmon.md"), "utf8")).meta.nutrients.calories, 350);
  } finally {
    await s.close();
  }
});
