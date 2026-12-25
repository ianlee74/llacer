// Research: the view (what waits, what was added, answering, undo, the states of a run), and its page in Settings.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ResearchFinding, ResearchGitAccount, ResearchSource, ResearchView } from "../src/api.ts";

const { api } = vi.hoisted(() => ({
  api: { accounts: { get: vi.fn() }, research: { get: vi.fn(), save: vi.fn(), run: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), keep: vi.fn(), reject: vi.fn(), undo: vi.fn(), why: vi.fn(), pickFolder: vi.fn(),
    git: { connect: vi.fn(), reconnect: vi.fn(), disconnect: vi.fn(), repos: vi.fn(), choose: vi.fn() } } },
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
const account = (over: Partial<ResearchGitAccount> = {}): ResearchGitAccount => ({ id: "a1", login: "maya-ortiz", state: "ok", owners: ["maya-ortiz"], read: 42, left_out: 17, synced: true, ...over });
const withGit = (over: Partial<ResearchSource>) => view({ sources: [source("git", { on: true, sealed: false, accounts: [], ...over })] });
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

  it("says how git is read, and when only some of it was", async () => {
    const git = (over: Partial<ResearchSource>) => view({ sources: [source("git", { on: true, reviewed: 4, reached: "2024-03-02", last: "2024-05-01T10:00:00", ...over })] });
    const shown = async (v: ResearchView) => { cleanup(); await open(v); return screen.getByRole("region", { name: "Sources" }).querySelector("li")!.textContent!; };
    expect(await shown(view({ sources: [source("git")] }))).toContain("Connect GitHub, or add a folder");
    expect(await shown(git({ accounts: [account()], folders: ["C:\\Demo\\repos"] }))).toContain("GitHub · 1 folder · reviewed back to Mar 2024");
    expect(await shown(git({ accounts: [account()] }))).toContain("GitHub · reviewed back to Mar 2024");
    const partly = await shown(git({ accounts: [account()], partly: true, problem: "Couldn't reach GitHub. What was read before is still used." }));
    expect(partly).toContain("Partly read");
    expect(partly).toContain("Couldn't reach GitHub.");
    expect(partly).not.toContain("Skipped");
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

  /** The page as it lives in Settings: what's saved comes back to it. */
  function Live({ start }: { start: ResearchView }) {
    const [v, set] = useState(start);
    return <ResearchPage host={{ data: { research: v, setResearch: set, error: "" }, changed: vi.fn(), local: true } as unknown as Host} />;
  }
  const field = () => screen.getByLabelText("Token") as HTMLInputElement;

  it("connects GitHub with a token, which is gone from the page afterwards", async () => {
    const { container } = render(<Live start={withGit({ on: false })} />);
    expect(screen.queryByRole("switch", { name: "Read Git repositories" })).toBeNull();
    fireEvent.click(button("Connect GitHub…"));
    expect(document.activeElement).toBe(field());
    expect([field().type, field().autocomplete]).toEqual(["password", "off"]);
    expect(screen.queryByRole("button", { name: "Connect GitHub…" })).toBeNull();
    expect(screen.getByText(/It isn't encrypted/)).toBeTruthy();
    // Each refusal shows as it came, and what was typed stays.
    api.research.git.connect.mockRejectedValueOnce(new Error("That isn't a GitHub token. It starts with github_pat_."));
    fireEvent.change(field(), { target: { value: " hunter2 " } });
    fireEvent.click(button("Connect"));
    expect((button("Connecting…") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Cancel") as HTMLButtonElement).disabled).toBe(true);
    expect((await screen.findByRole("alert")).textContent).toBe("That isn't a GitHub token. It starts with github_pat_.");
    expect(api.research.git.connect).toHaveBeenLastCalledWith("hunter2");
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(button("Connect GitHub…")));
    fireEvent.click(button("Connect GitHub…"));
    expect(field().value).toBe("");

    api.research.git.connect.mockResolvedValue(withGit({ accounts: [account({ synced: undefined })] }));
    fireEvent.change(field(), { target: { value: "github_pat_SECRET" } });
    fireEvent.click(button("Connect"));
    await screen.findByText("GitHub · maya-ortiz");
    expect(container.innerHTML).not.toContain("SECRET");
    expect(screen.queryByLabelText("Token")).toBeNull();
    expect(screen.getByText("42 to read, 17 left out")).toBeTruthy();
    expect(document.activeElement).toBe(button("Choose repositories of maya-ortiz"));
    expect(button("Connect another…")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Read Git repositories" })).toBeTruthy();
  });

  it("says that the token is encrypted only where it is", () => {
    page(withGit({ sealed: true }));
    fireEvent.click(button("Connect GitHub…"));
    expect(screen.getByText(/encrypted for your Windows account/)).toBeTruthy();
    expect(screen.queryByText(/isn't encrypted/)).toBeNull();
  });

  it("disconnects after asking, and says where the token still is", async () => {
    api.research.git.disconnect.mockResolvedValue(withGit({ on: false }));
    render(<Live start={withGit({ accounts: [account()] })} />);
    fireEvent.click(button("Disconnect maya-ortiz"));
    expect(screen.getByText("Stop reading GitHub as maya-ortiz? What research already added stays.")).toBeTruthy();
    fireEvent.click(button("Cancel"));
    expect(api.research.git.disconnect).not.toHaveBeenCalled();
    fireEvent.click(button("Disconnect maya-ortiz"));
    fireEvent.click(within(screen.getByRole("group", { name: "Disconnect maya-ortiz?" })).getByRole("button", { name: "Disconnect" }));
    expect((await screen.findByRole("link", { name: "at GitHub" })).getAttribute("href")).toBe("https://github.com/settings/personal-access-tokens");
    expect(api.research.git.disconnect).toHaveBeenCalledWith("a1");
    expect(screen.queryByText("GitHub · maya-ortiz")).toBeNull();
  });

  it("chooses what to read, by owner and by repository", async () => {
    const repo = (id: string, name: string, over = {}) => ({ id, name, choice: null, ...over });
    api.research.git.repos.mockRejectedValueOnce(new Error("Can't reach llacer."));
    api.research.git.repos.mockResolvedValue({ login: "maya-ortiz", owners: [
      { owner: "maya-ortiz", you: true, choice: "include", picked: false, repos: Array.from({ length: 60 }, (_, i) => repo(String(i), `robot-${i}`, i ? {} : { private: true, fork: true })) },
      { owner: "northwind-labs", choice: "off", picked: false, repos: [repo("900", "billing-api", { archived: true })] },
    ] });
    api.research.git.choose.mockResolvedValue(withGit({ accounts: [account({ read: 43, left_out: 16 })] }));
    render(<Live start={withGit({ accounts: [account({ undecided: true })] })} />);
    expect(screen.getByText("42 read, 17 left out: choose which to read")).toBeTruthy();
    fireEvent.click(button("Choose repositories of maya-ortiz"));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    const list = await screen.findByRole("group", { name: "What research reads as maya-ortiz" });
    const pick = (name: string) => within(list).getByRole("combobox", { name: `What to read of ${name}` }) as HTMLSelectElement;
    expect(within(list).getAllByRole("combobox", { name: /What to read of robot/ }).length).toBe(50);
    expect(within(list).getByText("robot-0").textContent).toBe("robot-0privatefork");
    fireEvent.click(button("Show more"));
    expect(within(list).getAllByRole("combobox", { name: /What to read of robot/ }).length).toBe(60);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a repository" }), { target: { value: "BILL" } });
    expect(within(list).getAllByRole("combobox").length).toBe(2);
    fireEvent.change(pick("northwind-labs"), { target: { value: "high" } });
    expect(api.research.git.choose).toHaveBeenLastCalledWith("a1", { owners: { "northwind-labs": "high" } });
    expect(within(list).getByText(/Claude still gets the commit messages/)).toBeTruthy();
    fireEvent.change(pick("billing-api"), { target: { value: "off" } });
    expect(api.research.git.choose).toHaveBeenLastCalledWith("a1", { repos: { 900: "off" } });
    fireEvent.change(pick("billing-api"), { target: { value: "" } });
    expect(api.research.git.choose).toHaveBeenLastCalledWith("a1", { repos: { 900: null } });
    expect(await screen.findByText("43 read, 16 left out")).toBeTruthy();
    // One that can't be saved goes back to what's true.
    api.research.git.choose.mockRejectedValueOnce(new Error("Not saved."));
    fireEvent.change(pick("northwind-labs"), { target: { value: "include" } });
    expect((await within(list).findByRole("alert")).textContent).toBe("Not saved.");
    await waitFor(() => expect(pick("northwind-labs").value).toBe("off"));
    fireEvent.click(button("Done"));
    await waitFor(() => expect(document.activeElement).toBe(button("Choose repositories of maya-ortiz")));
  });

  it("warns before a token ends, and takes a new one", async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const { unmount } = page(withGit({ accounts: [account({ expires: "2099-03-12T12:00:00Z" })] }));
    expect(screen.getByText("42 read, 17 left out · token expires Mar 12, 2099")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Reconnect/ })).toBeNull();
    unmount();
    const { unmount: next } = page(withGit({ accounts: [account({ expires: soon })] }));
    expect(screen.getByText(/The token expires/).className).toBe("warn");
    expect(button("Choose repositories of maya-ortiz")).toBeTruthy();
    expect(button("Reconnect maya-ortiz")).toBeTruthy();
    next();

    const problem = "GitHub sign-in for maya-ortiz has expired. Research uses only what it read before until you reconnect.";
    api.research.git.reconnect.mockRejectedValueOnce(new Error("That's a different account: theo-r, not maya-ortiz. Connect it as a new account instead."));
    api.research.git.reconnect.mockResolvedValue(withGit({ accounts: [account()] }));
    render(<Live start={withGit({ accounts: [account({ state: "expired" })], partly: true, problem })} />);
    expect(screen.getByText(problem).className).toBe("warn");
    expect(screen.queryByRole("button", { name: /Choose repositories/ })).toBeNull();
    expect(button("Disconnect maya-ortiz")).toBeTruthy();
    fireEvent.click(button("Reconnect maya-ortiz"));
    expect(screen.getByRole("heading", { name: "Reconnect maya-ortiz" })).toBeTruthy();
    fireEvent.change(field(), { target: { value: "github_pat_NEXT" } });
    fireEvent.click(button("Reconnect"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/theo-r, not maya-ortiz/);
    fireEvent.click(button("Reconnect"));
    await waitFor(() => expect(screen.queryByText(problem)).toBeNull());
    expect(api.research.git.reconnect).toHaveBeenLastCalledWith("a1", "github_pat_NEXT");
    expect(document.activeElement).toBe(button("Choose repositories of maya-ortiz"));
  });

  it("tells two connections of one login apart by their owners", () => {
    page(withGit({ accounts: [account(), account({ id: "a2", owners: ["northwind-labs", "acme", "code-scouts"] }), account({ id: "a3", login: "theo-r" })] }));
    for (const name of ["maya-ortiz · maya-ortiz", "maya-ortiz · northwind-labs and 2 more", "theo-r"]) {
      expect(screen.getByText(`GitHub · ${name}`)).toBeTruthy();
      expect(button(`Disconnect ${name}`)).toBeTruthy();
    }
  });

  it("pins the line, which turns tuning off", async () => {
    api.research.save.mockResolvedValue(view());
    page(view());
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "90" } });
    fireEvent.click(button("Set"));
    await waitFor(() => expect(api.research.save).toHaveBeenCalledWith({ line: 90, tune: false }));
  });
});
