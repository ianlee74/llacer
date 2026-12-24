// Any chat journals by itself: the cards for what it saved (when, what, "Don't journal" and Undo,
// private ones), and Today showing what a chat just added.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { TodayResponse, VaultRef } from "../src/api.ts";
import type { Change, Reply } from "../src/chat.ts";
import { entry, projects, todo } from "./fixtures.ts";

const { api } = vi.hoisted(() => ({
  api: {
    refs: vi.fn(), activity: vi.fn(), health: { planDue: vi.fn() },
    work: {
      deleteEntry: vi.fn(), restoreEntry: vi.fn(), removeAddendum: vi.fn(), entry: vi.fn(), editEntry: vi.fn(), captureEntry: vi.fn(),
      projects: vi.fn(), templates: vi.fn(), today: vi.fn(), todos: vi.fn(),
    },
  },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { Locked } from "../src/api.ts";
import { cardsOf, cardWhen, JournalContext, madeIn, useJournalState, type Card, type Journal } from "../src/journal.ts";
import { JournalCard } from "../src/JournalCard.tsx";
import { JournalEditor } from "../src/JournalEditor.tsx";
import { Today } from "../src/Today.tsx";

const pad = (n: number) => String(n).padStart(2, "0");
const day = (back = 0) => { const d = new Date(); d.setDate(d.getDate() - back); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const NOW = new Date(2026, 11, 24, 12);

const change = (tool: string, what: Change["change"], ref: Partial<VaultRef>): Change => ({ tool, change: what, ref: { kind: "entry", id: "walk", title: "Morning walk with June", ...ref } as VaultRef });
const facts = (o = {}) => ({ occurred: "2026-12-24T07:40:00", created: "2026-12-24T08:00:00", ...o });

describe("cardsOf", () => {
  it("gives an entry saved and then filled in one card, with the last facts", () => {
    const { cards, rest } = cardsOf({ changes: [
      change("create_entry", "created", { card: facts() }),
      change("update_entry_meta", "updated", { card: facts({ links: ["June"] }) }),
      change("append_to_entry", "updated", { card: facts({ links: ["June"], added: { at: "2026-12-24T08:01:00" } }) }),
      change("upsert_topic", "updated", { kind: "topic", id: "june" }),
    ] });
    expect(cards).toEqual([{ key: "walk", id: "walk", title: "Morning walk with June", private: undefined, facts: { ...facts({ links: ["June"] }), added: undefined } }]);
    expect(rest.map((c) => c.ref.id)).toEqual(["june"]);
  });

  it("gives an addition its own card, and leaves other changes as chips", () => {
    const { cards, rest } = cardsOf({ changes: [
      change("append_to_entry", "updated", { card: facts({ added: { at: "2026-12-24T08:01:00", text: "She found a stick." } }) }),
      change("edit_entry", "updated", { id: "other" }),
      change("append_to_entry", "updated", { id: "old" }), // stored before cards: not known what was added
    ] });
    expect(cards.map((c) => c.key)).toEqual(["walk@2026-12-24T08:01:00"]);
    expect(rest.map((c) => c.ref.id)).toEqual(["other", "old"]);
  });

  it("counts the entries a chat made once each, not what it added to others", () => {
    const r = (...changes: Change[]) => ({ role: "llacer", key: "k", changes, text: "", tools: [], done: true }) as unknown as Reply;
    expect(madeIn([r(change("create_entry", "created", {})), r(change("append_to_entry", "updated", { card: facts({ added: { at: "x" } }) }), change("create_entry", "created", { id: "idea" }))])).toEqual(["walk", "idea"]);
  });
});

describe("cardWhen", () => {
  const when = (occurred: string, precision?: string) => cardWhen({ occurred, precision } as Card["facts"] & object, NOW);
  it("puts the day over the time, or an earlier day's date", () => {
    expect(when("2026-12-24T07:40:00")).toMatchObject({ day: "Today", at: expect.stringMatching(/7:40/) });
    expect(when("2026-12-23T19:00:00", "approx")).toEqual({ day: "Yesterday", at: "Evening", time: undefined });
    expect(when("2026-12-24T07:40:00", "approx")).toMatchObject({ at: expect.stringMatching(/7:40/) }); // "about 7:40"
    expect(when("2026-12-21T19:00:00", "approx")).toEqual({ day: "Monday", at: "Dec 21", time: "Evening" });
    expect(when("2026-12-24")).toMatchObject({ day: "Today", at: "No time" });
    expect(when("2019-07-04T12:00:00")).toMatchObject({ day: "Jul 4", at: "2019" });
    expect(when("2026-03", "month")).toMatchObject({ day: "Mar", at: "2026" });
    expect(when("1998", "year")).toMatchObject({ day: "1998", at: "" });
  });
});

let journal: Journal;
const onUnlock = vi.fn();
const onEdit = vi.fn();
function Provider({ children }: { children: React.ReactNode }) {
  journal = useJournalState({ reloadKey: "", onEdit, onUnlock });
  return <JournalContext.Provider value={journal}>{children}</JournalContext.Provider>;
}
const card = (o: Partial<Card> = {}): Card => ({ key: "walk", id: "walk", title: "Morning walk with June", facts: { occurred: `${day()}T07:40:00`, created: `${day()}T08:00:00`, links: ["June"] }, ...o });
const showCard = (c: Card) => render(<Provider><JournalCard card={c} /></Provider>);
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  onUnlock.mockReset();
  onEdit.mockReset();
  for (const f of Object.values(api.work)) f.mockReset();
  api.refs.mockReset().mockResolvedValue({ topics: {}, entries: {} });
  api.activity.mockResolvedValue({ ok: true });
  api.work.projects.mockResolvedValue({ items: projects(), locked: false });
  api.work.deleteEntry.mockResolvedValue({ trashed: "x" });
  api.work.restoreEntry.mockResolvedValue({});
  api.work.captureEntry.mockResolvedValue({ entry: entry(), todos_created: [], reminders_created: [], warnings: [] });
});

describe("JournalCard", () => {
  it("says when, what and whom, and Don't journal takes it out until Undo", async () => {
    showCard(card());
    const group = screen.getByRole("group", { name: "Journal entry: Morning walk with June" });
    expect(group.textContent).toMatch(/Today.*7:40.*Note.*Morning walk with June.*Linked June/);
    expect(group.textContent).not.toMatch(/journaled/i);
    fireEvent.click(button("Edit Morning walk with June"));
    expect(onEdit).toHaveBeenCalledWith(card());

    fireEvent.click(button("Don't journal"));
    await screen.findByText("Not in the journal");
    expect(api.work.deleteEntry).toHaveBeenCalledWith("walk");
    fireEvent.click(button("Undo"));
    await screen.findByRole("group", { name: "Journal entry: Morning walk with June" });
    expect(api.work.restoreEntry).toHaveBeenCalledWith("walk");
  });

  it("takes out only what was added, and puts that version back", async () => {
    api.work.removeAddendum.mockResolvedValue({ entry: entry({ rev: "r2" }), undo: "v1.md" });
    showCard(card({ key: "walk@2026-12-24T08:01:00", facts: { ...card().facts!, added: { at: "2026-12-24T08:01:00", text: "She found a stick." } } }));
    const group = screen.getByRole("group", { name: "Journal entry: Added to Morning walk with June" });
    expect(group.textContent).toContain("She found a stick.");
    fireEvent.click(button("Don't journal"));
    await screen.findByText("What was added is out of the entry");
    expect(api.work.removeAddendum).toHaveBeenCalledWith("walk", "2026-12-24T08:01:00");
    expect(api.work.deleteEntry).not.toHaveBeenCalled();
    fireEvent.click(button("Undo"));
    await screen.findByText("She found a stick.");
    expect(api.work.restoreEntry).toHaveBeenCalledWith("walk", { file: "v1.md", rev: "r2" });
  });

  it("marks a private one, and asks to unlock when that's needed", async () => {
    api.work.removeAddendum.mockRejectedValueOnce(new Locked("Locked")).mockResolvedValue({ entry: entry(), undo: "v1.md" });
    showCard(card({ key: "walk@x", private: true, facts: { ...card().facts!, added: { at: "x" } } }));
    const group = screen.getByRole("group", { name: /^Private journal entry/ });
    expect(group.className).toContain("private");
    expect(within(group).getByText("Private · encrypted")).toBeTruthy();
    fireEvent.click(button("Don't journal"));
    await waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
    act(() => onUnlock.mock.calls[0][1]());
    await screen.findByText("What was added is out of the entry");
  });

  it("shows an old card as taken out when the entry is gone, and as it is now when it changed", async () => {
    api.refs.mockResolvedValue({ topics: {}, entries: { walk: { title: "Walk by the lake", card: facts({ occurred: `${day(1)}T19:00:00`, precision: "approx", type: "outing" }), addenda: [] } }, gone: ["tea"] });
    render(<Provider><JournalCard card={{ key: "walk", id: "walk" }} /><JournalCard card={{ key: "tea", id: "tea", title: "Tea" }} /></Provider>);
    expect((await screen.findByRole("group", { name: "Journal entry: Walk by the lake" })).textContent).toMatch(/Yesterday.*Evening.*Event/);
    expect(screen.getByRole("group", { name: "Not in the journal: Tea" })).toBeTruthy();
  });

  it("says so when it couldn't be taken out", async () => {
    api.work.deleteEntry.mockRejectedValue(new Error("The file is in use"));
    showCard(card());
    fireEvent.click(button("Don't journal"));
    expect(await screen.findByText("The file is in use")).toBeTruthy();
    expect(button("Don't journal")).toBeTruthy();
  });
});

describe("JournalEditor", () => {
  it("opens the entry's own editor, or asks to unlock", async () => {
    api.work.entry.mockResolvedValueOnce(entry({ id: "walk", title: "Morning walk" })).mockRejectedValueOnce(new Locked("This entry is private"));
    const close = vi.fn(), unlock = vi.fn();
    const { unmount } = render(<JournalEditor id="walk" onClose={close} onUnlock={unlock} />);
    expect(await screen.findByRole("textbox", { name: "Text of Morning walk" })).toBeTruthy();
    fireEvent.click(button("Done"));
    await waitFor(() => expect(close).toHaveBeenCalled());
    unmount();
    render(<JournalEditor id="walk" onClose={close} onUnlock={unlock} />);
    fireEvent.click(await screen.findByRole("button", { name: "Unlock" }));
    expect(unlock).toHaveBeenCalled();
  });
});

describe("Today", () => {
  const response = (o: Partial<TodayResponse> = {}): TodayResponse => ({ date: day(), entries: [], drafts: [], reminders: [], todos: [], more: [], later: [], locked: false, has_private: false, moments: [], unsplit: [], ...o });
  const onWrite = vi.fn();
  const tree = (date?: string) => (
    <Provider>
      <Today date={date} go={() => {}} onCheckIn={() => {}} onDiscuss={() => {}} onAssistant={() => {}} onCloseCheckIn={() => {}} reloadKey="" unlocked={false} onSignedOut={() => {}} onUnlock={onUnlock} onTurnDone={() => {}} onWrite={onWrite} />
    </Provider>
  );
  beforeEach(() => {
    onWrite.mockReset();
    api.work.templates.mockResolvedValue({ items: [] });
    api.work.today.mockResolvedValue(response());
    api.work.todos.mockResolvedValue({ items: [todo()], total: 1 });
    api.health.planDue.mockResolvedValue({ items: [] });
  });
  const noted = (id: string, o: Partial<VaultRef> = {}) => act(() => journal.noted({ tool: "create_entry", change: "created", ref: { kind: "entry", id, card: { occurred: `${day()}T07:40:00`, created: `${day()}T08:00:00` }, ...o } }));

  it("shows what a chat saved at once, new until you leave the day", async () => {
    const { rerender } = render(tree());
    await waitFor(() => expect(api.work.today).toHaveBeenCalled());
    api.work.today.mockResolvedValue(response({ entries: [entry({ id: "walk", title: "Morning walk", occurred: `${day()}T07:40`, created: `${day()}T08:00` }), entry({ id: "old", title: "Standup", occurred: `${day()}T09:00` })] }));
    noted("walk");
    expect(await screen.findByText("Morning walk")).toBeTruthy();
    expect(screen.getByText("1 new from your chat")).toBeTruthy();
    expect(screen.getAllByText("new")).toHaveLength(1);
    rerender(tree(day(1)));
    rerender(tree());
    await screen.findByText("Morning walk");
    expect(screen.queryByText("new")).toBeNull();
    expect(screen.queryByText(/new from your chat/)).toBeNull();
  });

  it("lists one about another day under the day it was written, saying which", async () => {
    api.work.today.mockResolvedValue(response({ entries: [entry({ id: "dinner", title: "Dinner at Aldo's", occurred: `${day(3)}T19:00`, created: `${day()}T08:15` })] }));
    render(tree());
    await screen.findByText("Dinner at Aldo's");
    expect(screen.getByText(/^about /)).toBeTruthy();
    expect(screen.getByText("08:15")).toBeTruthy();
    fireEvent.click(button("By when it happened"));
    expect(screen.queryByText("Dinner at Aldo's")).toBeNull();
  });

  it("says once that the day has private entries while locked, the same before and after a reload", async () => {
    api.work.today.mockResolvedValue(response({ locked: true }));
    const { unmount } = render(tree());
    await screen.findByText(/Nothing in the journal yet/);
    expect(screen.queryByText(/Private entries here/)).toBeNull();
    api.work.today.mockResolvedValue(response({ locked: true, has_private: true }));
    noted("secret", { title: "Estimate for the surgery", private: true });
    noted("other", { title: "Another surgery", private: true });
    const row = await screen.findByRole("button", { name: "Private entries here. Unlock to see them." });
    const before = document.querySelector(".log")!.textContent;
    // Not "Nothing yet" over a row saying there is something.
    expect(screen.getByRole("heading", { name: "Nothing to show" })).toBeTruthy();
    expect(screen.queryByText(/Nothing in the journal yet/)).toBeNull();
    expect(before).not.toMatch(/surgery|07:40|08:00|new/);
    fireEvent.click(row);
    expect(onUnlock).toHaveBeenCalled();
    unmount();
    render(tree());
    await screen.findByRole("button", { name: "Private entries here. Unlock to see them." });
    expect(document.querySelector(".log")!.textContent).toBe(before);
  });

  it("writes a new entry in the assistant: the last row, N, and a to-do", async () => {
    api.work.today.mockResolvedValue(response({ todos: [todo({ priority: "P1" })] }));
    render(tree());
    fireEvent.click(await screen.findByRole("button", { name: /What happened, or what's on your mind/ }));
    fireEvent.keyDown(document.body, { key: "n" });
    expect(onWrite.mock.calls).toEqual([[], []]);
    fireEvent.click(screen.getAllByTitle("Tell llacer about this")[0]);
    expect(onWrite).toHaveBeenLastCalledWith("Send the roadmap to Priya Raman");
  });
});
