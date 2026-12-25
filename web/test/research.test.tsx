// Research: the view (what waits, what was added, answering, undo, the states of a run), and its page in Settings.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ResearchFinding, ResearchSource, ResearchView } from "../src/api.ts";

const { api } = vi.hoisted(() => ({
  api: { accounts: { get: vi.fn() }, research: { get: vi.fn(), save: vi.fn(), run: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), keep: vi.fn(), reject: vi.fn(), undo: vi.fn(), why: vi.fn(), pickFolder: vi.fn() } },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { Research } from "../src/Research.tsx";
import type { Host } from "../src/Settings.tsx";
import { ResearchPage } from "../src/SettingsPages.tsx";
import { TopBar } from "../src/TopBar.tsx";

const source = (id: ResearchSource["id"], over: Partial<ResearchSource> = {}): ResearchSource => ({ id, on: false, folders: [], reviewed: 0, ...(id === "gmail" || id === "calendar" ? { connector: true as const } : {}), ...over });
const find = (id: string, title: string, over: Partial<ResearchFinding> = {}): ResearchFinding => ({ id, title, occurred: "2019-05-18", facts: { type: "event", occurred: "2019-05-18", created: "2026-01-01" }, from: "1 email", confidence: 91, ...over });
const view = (over: Partial<ResearchView> = {}): ResearchView => ({
  state: "idle", schedule: "nightly", at: "02:00", line: { line: 80, tune: true, reason: "you kept 9 of the last 10 it asked about, so it now asks less" },
  ask: [], ask_total: 0, added: [], added_total: 0, locked: false, use_api: false, can_pick: false,
  sources: [source("gmail"), source("calendar"), source("git", { on: true, folders: ["C:\\Demo\\repos"], reviewed: 4 }), source("photos"), source("files"), source("contacts")], ...over,
});
const half = find("a", "Riverton half marathon", { confidence: 62, question: "Did you run it?" });
const lease = find("b", "Moved to 12 Cedar St", { from: "3 emails", confidence: 96 });
const onEdit = vi.fn(), onUnlock = vi.fn(), onSettings = vi.fn(), onChanged = vi.fn();
async function open(v: ResearchView) {
  api.research.get.mockResolvedValue(v);
  render(<Research reloadKey="" onEdit={onEdit} onUnlock={onUnlock} onSettings={onSettings} onChanged={onChanged} />);
  await screen.findByRole("heading", { level: 1 });
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => { vi.resetAllMocks(); api.accounts.get.mockResolvedValue({ accounts: [], providers: { google: { registered: false } }, encrypted: true }); });
const maya = (state: "ok" | "expired" | "denied" = "ok") => ({ connector: undefined, on: true, account: { id: "a1", email: "maya@example.com", state } });

describe("the view", () => {
  it("shows what waits with its question, and answers", async () => {
    await open(view({ ask: [half], ask_total: 1, added: [lease], added_total: 1 }));
    const card = screen.getByRole("group", { name: "Needs your answer: Riverton half marathon" });
    expect(card.textContent).toContain("Event · 1 email · 62% sure");
    expect(card.textContent).toContain("Did you run it?");
    expect(within(screen.getByRole("group", { name: /Added by itself: Moved/ })).queryByRole("button", { name: /Yes, keep/ })).toBeNull();
    api.research.keep.mockResolvedValue(view());
    fireEvent.click(button("Yes, keep Riverton half marathon"));
    await waitFor(() => expect(screen.queryByText("Riverton half marathon")).toBeNull());
    expect(api.research.keep).toHaveBeenCalledWith("a");
    expect(onChanged).toHaveBeenCalled();
  });

  it("rejects, takes a reason, and undoes", async () => {
    await open(view({ added: [lease], added_total: 1 }));
    api.research.reject.mockResolvedValue(view());
    fireEvent.click(button("Don't journal Moved to 12 Cedar St"));
    const out = await screen.findByRole("group", { name: "Not in the journal: Moved to 12 Cedar St" });
    api.research.why.mockResolvedValue(view());
    fireEvent.change(within(out).getByRole("textbox"), { target: { value: "that was Theo" } });
    fireEvent.click(within(out).getByRole("button", { name: "Save" }));
    await within(out).findByText("Research will remember: that was Theo");
    expect(api.research.why).toHaveBeenCalledWith("b", "that was Theo");
    api.research.undo.mockResolvedValue(view({ added: [lease], added_total: 1 }));
    fireEvent.click(within(out).getByRole("button", { name: /Undo/ }));
    await screen.findByRole("group", { name: /Added by itself: Moved/ });
  });

  it("says why a sensitive one waits, and doesn't say whether there are private ones", async () => {
    await open(view({ ask: [{ ...half, held: "private or sensitive, so it waits for you" }], ask_total: 1, locked: true }));
    expect(screen.getByText("Asked because it's private or sensitive, so it waits for you.")).toBeTruthy();
    expect(screen.getByText(/to see private finds, if there are any/)).toBeTruthy();
    fireEvent.click(button(/Unlock/));
    expect(onUnlock).toHaveBeenCalled();
  });

  it("shows a run, pauses it, and shows errors", async () => {
    await open(view({ state: "running", now: "Reading your photos", progress: { done: 12, total: 40, unit: "days of photos" }, run: { started: "x", added: 1, asked: 0, skipped: 3 } }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Reading your photos");
    expect(screen.getByText("12 of 40 days of photos")).toBeTruthy();
    expect((button("Run now") as HTMLButtonElement).disabled).toBe(true);
    api.research.pause.mockRejectedValue(new Error("No."));
    fireEvent.click(button("Pause"));
    expect((await screen.findByRole("alert")).textContent).toBe("No.");
    api.research.pause.mockResolvedValue(view({ state: "paused" }));
    fireEvent.click(button("Pause"));
    await screen.findByRole("button", { name: "Resume" });
  });

  it("says why it waits, why it stopped, and why a source is skipped", async () => {
    await open(view({
      waiting_for: "Claude is in use", last: { started: "2026-01-01T02:00:00Z", ended: "2026-01-01T02:10:00Z", added: 0, asked: 0, skipped: 0, stopped: "x", failed: true },
      sources: [source("gmail", { on: true, problem: "Gmail's tools changed (new: send_later)." }), source("git", { on: true, folders: ["C:\\Demo"] })],
    }));
    expect(screen.getByText("Waiting: Claude is in use.")).toBeTruthy();
    expect(screen.getByText(/tools changed/)).toBeTruthy();
    expect(screen.getByText("Skipped")).toBeTruthy();
  });

  it("says how account sources stand", async () => {
    await open(view({ sources: [source("gmail", maya("expired")), source("calendar"), source("google_contacts"), source("contacts")] }));
    const items = within(screen.getByRole("region", { name: "Sources" })).getAllByRole("listitem").map((x) => x.textContent);
    expect(items[0]).toBe("GmailGoogle sign-in has expired: reconnect in SettingsSkipped");
    expect(items[1]).toBe("Google CalendarConnect Google in SettingsNot set up");
    expect(items[2]).toBe("Google ContactsConnect Google in SettingsNot set up");
    expect(items[3]).toContain("Contacts file");
  });

  it("has a tab only on the PC, with how many wait", () => {
    const { rerender } = render(<TopBar route={{ view: "today" }} go={vi.fn()} research={2} />);
    expect(button("Research · 2")).toBeTruthy();
    rerender(<TopBar route={{ view: "today" }} go={vi.fn()} research={0} />);
    expect(button("Research")).toBeTruthy();
    rerender(<TopBar route={{ view: "today" }} go={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Research/ })).toBeNull();
  });
});

describe("Settings → Research", () => {
  const setResearch = vi.fn(), openCategory = vi.fn();
  const page = (v?: ResearchView, researchError = "") => render(<ResearchPage host={{ data: { research: v, setResearch, researchError, error: "" }, changed: vi.fn(), openCategory, local: true } as unknown as Host} />);

  it("leaves the model, effort and API credits to the AI page, and links there", () => {
    page(view({ use_api: true, model: "claude-opus-5-6" }));
    expect(screen.queryByLabelText(/model|effort/i)).toBeNull();
    expect(screen.queryByRole("switch", { name: /API credits/ })).toBeNull();
    fireEvent.click(button("Settings → AI"));
    expect(openCategory.mock.calls).toEqual([["ai"]]);
  });

  it("says why it couldn't be read", () => {
    page(undefined, "Research is busy.");
    expect(screen.getByRole("alert").textContent).toBe("Research is busy.");
  });

  it("adds a folder by its path, or with the desktop app's picker", async () => {
    api.research.save.mockResolvedValue(view());
    const { unmount } = page(view());
    fireEvent.change(screen.getByRole("textbox", { name: "A folder for Photos" }), { target: { value: " D:\\Photos " } });
    fireEvent.click(within(screen.getByRole("group", { name: "Photos" })).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(api.research.save).toHaveBeenCalledWith({ sources: { photos: { folders: ["D:\\Photos"] } } }));
    unmount();
    api.research.pickFolder.mockResolvedValue({ folder: "D:\\Code" });
    page(view({ can_pick: true }));
    fireEvent.click(button("Add a folder to Git repositories"));
    await waitFor(() => expect(api.research.save).toHaveBeenLastCalledWith({ sources: { git: { folders: ["C:\\Demo\\repos", "D:\\Code"] } } }));
  });

  it("turns Gmail on, but not with only an API key", async () => {
    api.research.save.mockResolvedValue(view());
    const { unmount } = page(view());
    fireEvent.click(screen.getByRole("switch", { name: "Read Gmail" }));
    await waitFor(() => expect(api.research.save).toHaveBeenCalledWith({ sources: { gmail: { on: true } } }));
    unmount();
    page(view({ api_only: true }));
    expect((screen.getByRole("switch", { name: "Read Gmail" }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getAllByText(/Not available through your Claude account without Claude Code\. Connect Google above/).length).toBe(2);
  });

  it("says where each account source is read from, and Reconnect opens the setup", async () => {
    api.accounts.get.mockResolvedValue({ accounts: [{ id: "a1", provider: "google", email: "maya@example.com", state: "ok", services: ["gmail", "google_contacts"] }], providers: { google: { registered: true } }, encrypted: true });
    const { unmount } = page(view());
    expect(screen.queryByRole("group", { name: "Google Contacts" })).toBeNull();
    expect(screen.getAllByText(/Through your Claude account, so only with Claude Code/).length).toBe(2);
    unmount();
    page(view({ api_only: true, sources: [source("gmail", maya()), source("calendar", maya("denied")), source("google_contacts", maya()), source("git")] }));
    await screen.findByText("maya@example.com · Read-only");
    expect(screen.getByRole("group", { name: "Gmail" }).textContent).toContain("Read-only, from maya@example.com. Works with any AI model.");
    expect((screen.getByRole("switch", { name: "Read Gmail" }) as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByRole("group", { name: "Google Contacts" }).textContent).toContain("without an AI reading it");
    expect(screen.getByText("Not allowed. Reconnect to allow it.")).toBeTruthy();
    fireEvent.click(button("Reconnect Google Calendar"));
    expect(await screen.findByText("Step 1 of 2")).toBeTruthy();
    expect(screen.getAllByRole("checkbox").every((x) => (x as HTMLInputElement).checked)).toBe(true);
  });

  it("pins the line, which turns tuning off", async () => {
    api.research.save.mockResolvedValue(view());
    page(view());
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "90" } });
    fireEvent.click(button("Set"));
    await waitFor(() => expect(api.research.save).toHaveBeenCalledWith({ line: 90, tune: false }));
  });
});
