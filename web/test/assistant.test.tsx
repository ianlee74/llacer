// The Assistant's chats: the tabs (open, close, go around, what's unseen, what's kept across a
// reload), what's typed in each, the day dividers, the pane's place on this device, and the pane's
// own buttons.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ConversationInfo } from "../src/api.ts";
import { jobCreated } from "./fixtures.ts";

const { api, follow, followed } = vi.hoisted(() => ({
  api: { send: vi.fn(), job: vi.fn(), conversation: vi.fn(), refs: vi.fn(), activity: vi.fn() },
  follow: vi.fn(),
  /** The end of each followed turn, by job. */
  followed: new Map<string, () => void>(),
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api, follow }));

import { Assistant, AssistantStrip, chatTitle, type AssistantProps } from "../src/Assistant.tsx";
import { AskBox } from "../src/AskBox.tsx";
import { useWaitingFor } from "../src/work/waiting.ts";
import { NotFound } from "../src/api.ts";
import { useChat, type Item } from "../src/chat.ts";
import { byDay, dayLabel } from "../src/days.ts";
import { useDrafts } from "../src/drafts.ts";
import { DEFAULT_WIDTH, KEY, readPane, usePane } from "../src/pane.ts";
import { parseRoute, formatRoute } from "../src/router.ts";

const info = (id: string, more: Partial<ConversationInfo> = {}) => ({ id, title: `About ${id}`, started: "2026-12-20T10:00:00Z", updated: "2026-12-20T10:00:00Z", turns: 1, private: false, ...more }) as ConversationInfo;
const turn = (text: string, at = "2026-12-20T10:00:00Z") => ({ at, answered: at, text, events: [{ t: "text", text: `Re ${text}` }] });

beforeEach(() => {
  followed.clear();
  let job = 0;
  api.send.mockReset().mockImplementation(async () => ({ ...jobCreated(), id: `job-${++job}` }));
  follow.mockReset().mockImplementation((id: string, on: { end(): void }) => { followed.set(id, on.end); return () => {}; });
  api.conversation.mockReset().mockImplementation(async (id: string) => ({ id, turns: [turn(id)] }));
  api.refs.mockResolvedValue({ topics: {}, entries: {} });
  api.activity.mockResolvedValue({ ok: true });
});

type Opts = Partial<Parameters<typeof useChat>[0]>;
const chats = (opts: Opts = {}) => renderHook((p: Opts) => useChat({ onSignedOut: () => {}, ...p }), { initialProps: opts });
/** Sends in the chat showing, and waits for its answer to start. */
async function say(h: ReturnType<typeof chats>, text: string) {
  const before = followed.size;
  await act(async () => { await h.result.current.send(text); });
  await waitFor(() => expect(followed.size).toBe(before + 1));
  return [...followed.values()].at(-1)!;
}

describe("chats as tabs", () => {
  it("two answer at once, and the one not showing is marked when its answer is in", async () => {
    const h = chats();
    const first = h.result.current.currentId;
    const endFirst = await say(h, "Coffee with Maya Ortiz");
    act(() => h.result.current.newConversation());
    const second = h.result.current.currentId;
    await say(h, "Who is Theo?");
    expect(h.result.current.tabs).toEqual([first, second]);
    expect(h.result.current.busyIds.sort()).toEqual([first, second].sort());
    act(() => endFirst());
    expect(h.result.current.busyIds).toEqual([second]);
    expect(h.result.current.unseenIds).toEqual([first]);
    act(() => h.result.current.cycle(1)); // around the end
    expect(h.result.current.currentId).toBe(first);
    expect(h.result.current.unseenIds).toEqual([]);
  });

  it("an answer that comes in while the pane is hidden is unseen until it's back", async () => {
    const h = chats({ hidden: true });
    const end = await say(h, "Coffee with Maya Ortiz");
    act(() => end());
    expect(h.result.current.unseenIds).toEqual([h.result.current.currentId]);
    h.rerender({ hidden: false });
    expect(h.result.current.unseenIds).toEqual([]);
  });

  it("a new chat takes an unsent one's place, unless something's typed in it", () => {
    let typed = "";
    const h = chats({ keep: (id) => id === typed });
    act(() => h.result.current.newConversation());
    expect(h.result.current.tabs).toHaveLength(1);
    typed = h.result.current.currentId;
    act(() => h.result.current.newConversation());
    expect(h.result.current.tabs).toEqual([typed, h.result.current.currentId]);
  });

  it("closing shows the next chat, and a new one after the last", async () => {
    const h = chats();
    for (const id of ["a", "b", "c"]) await act(async () => h.result.current.open(id));
    const [, a, b, c] = h.result.current.tabs;
    expect([a, b, c]).toEqual(["a", "b", "c"]);
    await act(async () => h.result.current.open("b"));
    await act(async () => h.result.current.close("b"));
    expect(h.result.current.currentId).toBe("c");
    await act(async () => h.result.current.close("c"));
    expect(h.result.current.currentId).toBe("a");
    for (const id of [...h.result.current.tabs]) await act(async () => h.result.current.close(id));
    expect(h.result.current.tabs).toEqual([h.result.current.currentId]);
    expect(h.result.current.items).toEqual([]);
  });

  it("the open chats come back after a reload, without the ones deleted or archived since", async () => {
    localStorage.setItem("llacer.chats", JSON.stringify({ tabs: ["a", "b", "c", "d"], current: "b" }));
    const h = chats();
    await waitFor(() => expect(h.result.current.current.state).toBe("ready"));
    expect(h.result.current.currentId).toBe("b");
    expect(api.conversation.mock.calls).toEqual([["b"]]); // the others when they're opened
    await act(async () => h.result.current.sync([info("a", { archived: true }), info("b"), info("d", { running: true })]));
    expect(h.result.current.tabs).toEqual(["b", "d"]);
    expect(api.conversation).toHaveBeenLastCalledWith("d"); // to follow its answer
    expect(JSON.parse(localStorage.getItem("llacer.chats")!)).toEqual({ tabs: ["b", "d"], current: "b" });
  });

  it("a chat deleted elsewhere loses its tab", async () => {
    localStorage.setItem("llacer.chats", JSON.stringify({ tabs: ["a", "b"], current: "a" }));
    api.conversation.mockImplementation(async (id: string) => { if (id === "a") throw new NotFound("gone"); return { id, turns: [turn(id)] }; });
    const h = chats();
    await waitFor(() => expect(h.result.current.tabs).toEqual(["b"]));
  });
});

describe("Jump or ask", () => {
  const reply = vi.fn(), onAsk = vi.fn();
  function Bar({ waiting }: { waiting: boolean }) {
    useWaitingFor(waiting, { title: "Check-in with llacer", send: reply, focus() {} });
    return <AskBox inputRef={{ current: null }} onAsk={onAsk} onJump={() => {}} onUnlock={() => {}} />;
  }
  // More than ten words, so there's no search to answer.
  const text = "we walked all the way around the lake with Theo and June today";
  const type = () => {
    const box = screen.getByRole("combobox");
    fireEvent.change(box, { target: { value: text } });
    fireEvent.keyDown(box, { key: "Enter" });
    return box;
  };
  beforeEach(() => { reply.mockReset(); onAsk.mockReset(); });

  it("Enter asks in the Assistant", () => {
    render(<Bar waiting={false} />);
    type();
    expect(onAsk.mock.calls).toEqual([[text]]);
  });

  it("while llacer waits for an answer, Enter asks whether this is it first", () => {
    render(<Bar waiting />);
    fireEvent.keyDown(type(), { key: "Enter" });
    expect(reply.mock.calls).toEqual([[text]]);
    expect(onAsk).not.toHaveBeenCalled();
    type();
    fireEvent.click(screen.getByRole("button", { name: "Ask separately" }));
    expect(onAsk.mock.calls).toEqual([[text]]);
  });
});

describe("what's typed", () => {
  it("is kept per chat", () => {
    const { result } = renderHook(() => useDrafts(() => {}));
    act(() => { result.current.setText("a", "half a thought"); result.current.setPlaceholder("b", "What should change?"); });
    expect(result.current.of("a").text).toBe("half a thought");
    expect(result.current.of("b")).toMatchObject({ text: "", placeholder: "What should change?" });
    expect([result.current.has("a"), result.current.has("b"), result.current.has("c")]).toEqual([true, false, false]);
    act(() => result.current.clear("a"));
    expect(result.current.has("a")).toBe(false);
  });
});

describe("days", () => {
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
  const me = (key: string, iso?: string): Item => ({ role: "me", key, text: key, at: iso });
  const reply = (key: string): Item => ({ role: "llacer", key, ask: "", text: key, tools: [], changes: [], done: true });

  it("sets each day apart; a reply stays with its message", () => {
    const days = byDay([me("a", at(2026, 12, 22, 23)), reply("ra"), me("b", at(2026, 12, 23, 0)), reply("rb"), me("c", at(2026, 12, 23, 9)), reply("rc")]);
    expect(days.map((d) => [d.date, d.items.map((i) => i.key)])).toEqual([["2026-12-22", ["a", "ra"]], ["2026-12-23", ["b", "rb", "c", "rc"]]]);
    expect(byDay([])).toEqual([]);
    expect(byDay([me("old")])[0].date).toBeNull(); // no time: no divider
  });

  it("names them as a messaging app does", () => {
    const now = new Date(2026, 11, 24, 0, 5);
    expect(dayLabel("2026-12-24", now)).toBe("Today");
    expect(dayLabel("2026-12-23", now)).toBe("Yesterday");
    expect(dayLabel("2026-12-22", now)).toMatch(/Tuesday.*22/);
    expect(dayLabel("2026-12-22", now)).not.toMatch(/2026/);
    expect(dayLabel("2025-12-24", now)).toMatch(/2025/);
    expect(dayLabel("2025-12-31", new Date(2026, 0, 1))).toBe("Yesterday");
  });
});

describe("the pane's place", () => {
  it("starts open where there's room, and remembers what was changed", () => {
    expect(readPane(1440)).toEqual({ open: true, width: DEFAULT_WIDTH, maximized: false });
    expect(readPane(900).open).toBe(false);
    const { result } = renderHook(() => usePane());
    expect(localStorage.getItem(KEY)).toBeNull();
    act(() => result.current[1]({ open: false, width: 520 }));
    expect(readPane(1440)).toEqual({ open: false, width: 520, maximized: false });
    localStorage.setItem(KEY, '{"width":"wide","open":1}');
    expect(readPane(1440)).toEqual({ open: true, width: DEFAULT_WIDTH, maximized: false });
  });

  it("has an address only for a phone; the app opens on Today", () => {
    expect(parseRoute("/")).toEqual({ view: "today" });
    expect(parseRoute("/assistant")).toEqual({ view: "assistant" });
    expect(formatRoute({ view: "assistant" })).toBe("/assistant");
  });
});

describe("Assistant", () => {
  const calls = { onArchive: vi.fn(), onDelete: vi.fn(), onSend: vi.fn(), onNew: vi.fn(), onHide: vi.fn() };
  function Pane(p: Partial<AssistantProps> & { list?: ConversationInfo[] }) {
    const chat = useChat({ onSignedOut: () => {} });
    const list = p.list ?? [info("a"), info("b", { running: true }), info("old", { archived: true })];
    return (
      <Assistant chat={chat} history={{ items: list, currentId: chat.currentId, busyIds: chat.busyIds, unseenIds: chat.unseenIds, onOpen: chat.open, onArchive: calls.onArchive, onDelete: calls.onDelete }}
        onRefreshHistory={() => {}} madePrivate={new Set()} phone={false} maximized={false} onMaximize={() => {}} onHide={calls.onHide} onNew={calls.onNew} onVoice={() => {}}
        orb={{ state: "idle", onTap() {} }} transcript="" listening={false} voiceSlot={() => {}} inCall={false} draft={{ text: "", photos: [] }} onDraft={() => {}} onSend={calls.onSend} onFiles={() => {}} onDropPhoto={() => {}}
        inputRef={{ current: null }} suggestions={[]} onSuggestion={() => {}} onUnlock={() => {}} unlockedNow={false}
        message={{ onSave() {}, onChange() {}, onUnlock() {}, onRecheck() {} }} {...p} />
    );
  }
  const openPane = async (p: Parameters<typeof Pane>[0] = {}, tabs = ["a", "b"]) => {
    localStorage.setItem("llacer.chats", JSON.stringify({ tabs, current: "a" }));
    render(<Pane {...p} />);
    await screen.findByText("Re a");
  };
  beforeEach(() => { for (const f of Object.values(calls)) f.mockReset(); });

  it("shows the chats as tabs, with the time under what was said and the day over it", async () => {
    const saved = (id: string) => ({ t: "tool_result", name: "create_entry", ok: true, change: "created", ref: { kind: "entry", id, title: id } });
    api.conversation.mockImplementation(async (id: string) => ({ id, turns: [{ ...turn(id), events: [saved("one"), saved("two"), { t: "text", text: `Re ${id}` }] }] }));
    await openPane();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["About a", "About b"]);
    expect(screen.getByRole("tab", { name: /About a/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("img", { name: "Answering" })).toBeTruthy(); // in b
    expect(screen.getByRole("separator").textContent).toMatch(/20.*2 journal entries/);
    expect(document.querySelector(".mine time")!.getAttribute("datetime")).toBe("2026-12-20T10:00:00Z");
    fireEvent.click(screen.getByRole("tab", { name: /About b/ }));
    expect(await screen.findByText("Re b")).toBeTruthy();
  });

  it("asks before deleting, and not while llacer is answering", async () => {
    await openPane();
    fireEvent.click(screen.getByRole("button", { name: "Delete this chat" }));
    expect(calls.onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete this chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(calls.onDelete.mock.calls).toEqual([["a"]]);
    fireEvent.click(screen.getByRole("tab", { name: /About b/ }));
    await screen.findByText("Re b");
    expect((screen.getByRole("button", { name: "Delete this chat" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Archive this chat" }));
    expect(calls.onArchive.mock.calls).toEqual([["b", true]]);
  });

  it("lists every conversation, archived ones too, in the pane", async () => {
    await openPane();
    fireEvent.click(screen.getByRole("button", { name: /All conversations/ }));
    expect(screen.queryByText("Re a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Archived \(1\)/ }));
    fireEvent.click(screen.getByRole("button", { name: /^About old/ }));
    expect(await screen.findByText("Re old")).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
  });

  it("on a phone the chats are behind a switcher", async () => {
    await openPane({ phone: true });
    expect(screen.queryAllByRole("tab")).toEqual([]);
    expect(screen.queryByRole("button", { name: "Hide assistant" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Switch chats/ }));
    fireEvent.click(screen.getByRole("button", { name: /About b/ }));
    expect(await screen.findByText("Re b")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More for this chat" }));
    fireEvent.click(screen.getByRole("button", { name: /Archive this chat/ }));
    expect(calls.onArchive.mock.calls).toEqual([["b", true]]);
  });

  it("Enter sends and Shift Enter doesn't; the orb is there while there's nothing to send", async () => {
    await openPane({ draft: { text: "Theo came by", photos: [] } });
    const box = screen.getByRole("textbox", { name: "Message the assistant" });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(calls.onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(calls.onSend).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("names a chat by its title, or by what was said first until it has one", () => {
    const thread = (items: Item[]) => ({ id: "x", items, busy: false, state: "new" as const });
    expect(chatTitle(info("a"), undefined)).toBe("About a");
    expect(chatTitle(undefined, thread([]))).toBe("New chat");
    expect(chatTitle(undefined, thread([{ role: "me", key: "k", text: "Coffee with Maya Ortiz" }]))).toBe("Coffee with Maya Ortiz");
    expect(chatTitle(info("a", { title: undefined, private: true }), thread([{ role: "me", key: "k", text: "secret" }]))).toBe("Private conversation");
  });

  it("hidden, its strip says how many chats and whether an answer waits", () => {
    const onShow = vi.fn();
    render(<AssistantStrip chats={2} unseen busy={false} onShow={onShow} />);
    const strip = screen.getByRole("button", { name: "Show assistant, new reply" });
    expect(strip.textContent).toContain("2 chats");
    fireEvent.click(strip);
    expect(onShow).toHaveBeenCalled();
  });
});
