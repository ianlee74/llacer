// Turns side by side: which queued turn a worker gets (src/server/jobs.ts), and how many the worker
// (src/agent/worker.ts) runs at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tempVault } from "./helpers.ts";
import type { Engine, EngineJob } from "../src/agent/engine.ts";
import { LANES, Worker } from "../src/agent/worker.ts";
import { JobQueue } from "../src/server/jobs.ts";
import { LlacerServer } from "../src/server/server.ts";
import type { JobEvent } from "../src/shared/api.ts";

const tick = () => new Promise((r) => setImmediate(r));
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`never happened: ${what}`);
}

test("queue: a conversation has one turn at a time, and others pass the one that waits", async () => {
  const q = new JobQueue();
  const add = (conversation: string, t: string) => q.add({ conversation, text: t });
  const [a1, a2, b1] = [add("a", "one"), add("a", "two"), add("b", "one")];
  assert.equal(await q.next(), a1);
  assert.equal(await q.next(), b1, "b's turn passes a's second");
  let third: unknown;
  void q.next().then((j) => { third = j; });
  await tick();
  assert.equal(third, undefined, "a is still answering");
  assert.equal(a2.status, "queued");
  q.finish(b1.id, true);
  await tick();
  assert.equal(third, undefined, "another conversation ending changes nothing");
  q.finish(a1.id, true);
  await tick();
  assert.equal(third, a2, "the waiting poll gets it as soon as a is done");
  q.close();
});

test("queue: a turn handed back or stopped frees its conversation; a lost worker's does after a while", async () => {
  const q = new JobQueue();
  const a1 = q.add({ conversation: "a", text: "one" }), a2 = q.add({ conversation: "a", text: "two" });
  await q.next();
  q.interrupt(a1.id);
  assert.equal(await q.next(), a1, "the same turn starts over, before the next");
  assert.equal(a1.attempt, 1);
  let next: unknown;
  void q.next().then((j) => { next = j; });
  q.cancel(a1.id);
  await tick();
  assert.equal(next, a2);

  const a3 = q.add({ conversation: "a", text: "three" });
  let late: unknown;
  void q.next().then((j) => { late = j; });
  await tick();
  assert.equal(late, undefined);
  a2.seen = Date.now() - 60_000; // its worker was killed: no reports since
  void q.next();
  await tick();
  assert.equal(late, a3);
  q.close();
});

test("queue: a poll gets only its lane's turns", async () => {
  const q = new JobQueue();
  const review = q.add({ conversation: "r", text: "review" }, "background");
  let chat: unknown;
  void q.next("chat").then((j) => { chat = j; });
  await tick();
  assert.equal(chat, undefined);
  const said = q.add({ conversation: "a", text: "hi" });
  await tick();
  assert.equal(chat, said, "the review ahead of it doesn't hold it up");
  assert.equal(await q.next("background"), review);
  q.close();
});

/** A server and a worker whose turns end when the test says. */
async function setup() {
  process.env.LLACER_DATA = await mkdtemp(path.join(os.tmpdir(), "llacer-data-"));
  const v = await tempVault();
  const server = new LlacerServer(v, { webRoot: path.join(process.env.LLACER_DATA, "no-web") });
  await server.start(0);
  const running = new Map<string, () => void>();
  const engine: Engine = {
    id: "claude-code",
    availability: async () => ({ ok: true }),
    run: (job: EngineJob, emit: (e: JobEvent) => void, signal: AbortSignal) => new Promise((resolve, reject) => {
      const name = `${job.conversation}:${job.text}`;
      signal.addEventListener("abort", () => { running.delete(name); reject(new Error("Stopped.")); });
      running.set(name, () => { running.delete(name); emit({ t: "result", ok: true }); resolve(); });
    }),
    close: () => {}, stop: () => {},
  };
  const worker = new Worker({ url: server.origin, token: server.workerToken, engine });
  void worker.run();
  return { server, worker, running, names: () => [...running.keys()].sort(), close: async () => { worker.stop(); await server.stop(); v.close(); } };
}

test("worker: chats answer side by side up to the lane's number, and reviews never take their place", async () => {
  const { server, running, names, close } = await setup();
  try {
    assert.deepEqual(LANES, { chat: 3, background: 1, research: 1 });
    for (const c of ["r1", "r2"]) server.jobs.add({ conversation: c, text: "review" }, "background");
    for (const c of ["a", "a", "b", "c", "d"]) server.jobs.add({ conversation: c, text: "0" });
    await until("three chats and one review", () => running.size === 4);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(names(), ["a:0", "b:0", "c:0", "r1:review"], "one review at a time; a's second turn and d wait");
    running.get("b:0")!();
    await until("d starts, a being busy", () => running.has("d:0"));
    running.get("r1:review")!();
    await until("the second review", () => running.has("r2:review"));
    running.get("a:0")!();
    await until("a's second turn", () => running.has("a:0") && !running.has("b:0"));
    assert.equal(running.size, 4);
  } finally {
    await close();
  }
});

test("worker: stopping hands back every turn it was in", async () => {
  const { server, worker, running, close } = await setup();
  try {
    const jobs = ["a", "b"].map((c) => server.jobs.add({ conversation: c, text: "x" }));
    await until("both", () => running.size === 2);
    worker.stop();
    await until("both queued again", () => jobs.every((j) => j.status === "queued" && j.attempt === 1));
  } finally {
    await close();
  }
});
