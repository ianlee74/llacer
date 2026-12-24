// Chat streaming and chips: a turn's events (text, tool lines, results, the end) fed through
// useChat into Message, messages queued while llacer answers, and llacer: links as chips.
// `follow` is mocked, so no EventSource is opened; the test plays the server's events itself.
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { JobEvent } from "../src/api.ts";
import { jobCreated } from "./fixtures.ts";

type Handlers = { event(e: JobEvent): void; end(): void; lost(): void };

const { api, follow, followed } = vi.hoisted(() => ({
  api: { activity: vi.fn(), send: vi.fn(), job: vi.fn(), conversation: vi.fn(), refs: vi.fn() },
  follow: vi.fn(),
  /** The handlers each `follow` call was given, newest last. */
  followed: [] as { event(e: unknown): void; end(): void; lost(): void }[],
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api, follow }));

import { useChat } from "../src/chat.ts";
import { Message } from "../src/Message.tsx";
import { RefsProvider, type LinkTarget } from "../src/Markdown.tsx";

function Harness({ onTurnDone, onOpen }: { onTurnDone(id: string): void; onOpen(target: LinkTarget, label: string): void }) {
  const chat = useChat({ onSignedOut: () => {}, onTurnDone, id: "conv-1", remember: false });
  const [text, setText] = useState("");
  return (
    <RefsProvider onOpen={onOpen}>
      {chat.items.map((m, i) => (
        <Message key={m.key} item={m} last={i === chat.items.length - 1} busy={chat.busy} unlockedNow
          onSave={() => {}} onChange={() => {}} onUnlock={() => {}} onRecheck={() => {}} onApproval={() => {}} onUnqueue={chat.unqueue} />
      ))}
      <p data-testid="busy">{chat.busy ? "busy" : "idle"}</p>
      <input aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" onClick={() => { void chat.send(text); setText(""); }}>Send</button>
    </RefsProvider>
  );
}

function setup() {
  const onTurnDone = vi.fn();
  const onOpen = vi.fn();
  render(<Harness onTurnDone={onTurnDone} onOpen={onOpen} />);
  return { onTurnDone, onOpen };
}

function say(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

/** Sends a message and waits for its turn to be followed; returns that turn's handlers. */
async function start(text = "Coffee with Maya Ortiz"): Promise<Handlers> {
  say(text);
  await waitFor(() => expect(followed.length).toBeGreaterThan(0));
  return followed[followed.length - 1] as Handlers;
}

const feed = (on: Handlers, ...events: JobEvent[]) => act(() => { for (const e of events) on.event(e); });
const toolList = () => screen.getByRole("list", { name: "What llacer did" });

describe("chat streaming", () => {
  beforeEach(() => {
    followed.length = 0;
    follow.mockImplementation((_job: string, on: Handlers) => { followed.push(on); return () => {}; });
    api.send.mockResolvedValue(jobCreated());
    api.refs.mockResolvedValue({ topics: {}, entries: {} });
    api.activity.mockResolvedValue({ ok: true });
  });

  it("shows the message, then the reply queued", async () => {
    setup();
    say("Coffee with Maya Ortiz");
    expect(screen.getByText("Coffee with Maya Ortiz")).toBeTruthy();
    expect(screen.getByText("Queued…")).toBeTruthy();
    expect(screen.getByTestId("busy").textContent).toBe("busy");
    await waitFor(() => expect(follow).toHaveBeenCalledTimes(1));
    expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ text: "Coffee with Maya Ortiz", conversation: "conv-1" }));
    expect(follow.mock.calls[0][0]).toBe("job-1");
  });

  it("streams text, tool lines and what was saved", async () => {
    setup();
    const on = await start();
    feed(on, { t: "text", text: "Logged " }, { t: "text", text: "it." });
    expect(screen.getByText("Logged it.")).toBeTruthy();
    expect(screen.queryByText("Queued…")).toBeNull();

    feed(on, { t: "tool", name: "search", summary: "Maya Ortiz" });
    expect(within(toolList()).getByText("Searching…")).toBeTruthy();
    feed(on, { t: "tool_result", name: "search", ok: true });
    expect(within(toolList()).getByText("Searching ✓")).toBeTruthy();

    feed(on, { t: "tool_result", name: "create_entry", ok: true, change: "created", ref: { kind: "entry", id: "2026-03-05-coffee", title: "Coffee with Maya" } });
    expect(screen.getByRole("group", { name: "Journal entry: Coffee with Maya" })).toBeTruthy(); // a card (journal.test.tsx)
    feed(on, { t: "tool_result", name: "edit_entry", ok: true, change: "updated", ref: { kind: "entry", id: "2026-03-01-lunch", title: "Lunch with Theo" } });
    expect(screen.getByText("✓ Updated entry")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lunch with Theo" })).toBeTruthy();
  });

  it("marks a tool line done when its result came first", async () => {
    setup();
    const on = await start();
    feed(on, { t: "tool_result", name: "read_entry", ok: true }, { t: "tool", name: "read_entry" });
    expect(within(toolList()).getByText("Reading an entry ✓")).toBeTruthy();
  });

  it("finishes the turn at the end", async () => {
    const { onTurnDone } = setup();
    const on = await start();
    feed(on, { t: "text", text: "Done." });
    const before = onTurnDone.mock.calls.length;
    act(() => on.end());
    expect(screen.getByTestId("busy").textContent).toBe("idle");
    expect(onTurnDone.mock.calls.length).toBe(before + 1);
    expect(onTurnDone).toHaveBeenLastCalledWith("conv-1");
  });

  it("holds a message sent mid-answer until the answer is done", async () => {
    setup();
    const on = await start();
    say("Also, Theo was there");
    expect(screen.getByText(/sends when llacer is done/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Take back" })).toBeTruthy();
    expect(api.send).toHaveBeenCalledTimes(1);

    act(() => on.end());
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Also, Theo was there", conversation: "conv-1" }));
    expect(screen.queryByText(/sends when llacer is done/)).toBeNull();
  });

  it("shows a failed turn's error", async () => {
    setup();
    const on = await start();
    feed(on, { t: "result", ok: false, error: "Something broke" });
    expect(screen.getByText("Something broke")).toBeTruthy();
  });

  it("turns a llacer: link into a chip that opens it", async () => {
    const { onOpen } = setup();
    const on = await start();
    feed(on, { t: "text", text: "You met [Maya Ortiz](llacer:topic/maya-ortiz) today." });
    const chip = screen.getByRole("button", { name: "Maya Ortiz" });
    fireEvent.click(chip);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0]).toEqual({ kind: "topic", id: "maya-ortiz" });
    // The chip asks for its title and type (stubbed: nothing known).
    await waitFor(() => expect(api.refs).toHaveBeenCalledWith(["maya-ortiz"], []));
  });
});
