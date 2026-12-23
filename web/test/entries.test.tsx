// Work entries: reading one, editing it in place (autosave, Done, a conflict), and appending a draft.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Conflict } from "../src/api.ts";
import { draft, entry, projects } from "./fixtures.ts";

const { api } = vi.hoisted(() => ({
  api: {
    activity: vi.fn(),
    refs: vi.fn(),
    work: { editEntry: vi.fn(), captureEntry: vi.fn(), entry: vi.fn(), saveDraft: vi.fn(), appendDraft: vi.fn() },
  },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { DraftCard, EntryCard } from "../src/work/Entries.tsx";

/** The autosave waits 900 ms after typing stops. */
const AUTOSAVE = { timeout: 3000 };
const status = () => screen.getAllByRole("status").map((s) => s.textContent);

describe("EntryCard", () => {
  beforeEach(() => {
    api.activity.mockResolvedValue({ ok: true });
    api.refs.mockResolvedValue({ topics: {}, entries: {} });
    api.work.editEntry.mockImplementation(async (id: string, patch: { body?: string }) => entry({ id, body: patch.body, rev: "rev-2" }));
    api.work.captureEntry.mockImplementation(async (id: string) => ({
      entry: entry({ id, body: "Rewritten before the autosave.", rev: "rev-3" }), todos_created: [], reminders_created: [], warnings: [],
    }));
    api.work.entry.mockResolvedValue(entry({ body: "Their version.", rev: "rev-9" }));
  });

  it("reads as Markdown, with the project as plain text", () => {
    const e = entry();
    render(<EntryCard entry={e} projects={projects()} onChanged={() => {}} />);
    expect(screen.getByText("Maya Ortiz").tagName).toBe("STRONG");
    // Not being edited: the project is a label, not a selector (#23).
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
    expect(screen.getByTitle("Project: Northwind Labs")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: `Text of ${e.title}` })).toBeNull();
  });

  it("edits in place and saves a moment after typing stops", async () => {
    const e = entry();
    const onChanged = vi.fn();
    render(<EntryCard entry={e} projects={projects()} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: `Edit ${e.title}` }));
    const box = screen.getByRole("textbox", { name: `Text of ${e.title}` }) as HTMLTextAreaElement;
    expect(box.value).toBe(e.body);
    // While editing, the project can be picked.
    expect(screen.getByRole("combobox", { name: "Project" })).toBeTruthy();

    fireEvent.change(box, { target: { value: `${e.body}\n\nNext step: a demo for Theo.` } });
    await waitFor(() => expect(api.work.editEntry).toHaveBeenCalledTimes(1), AUTOSAVE);
    expect(api.work.editEntry).toHaveBeenCalledWith(e.id, { body: `${e.body}\n\nNext step: a demo for Theo.`, expected_rev: "rev-1" });
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ id: e.id, rev: "rev-2" })));
    await waitFor(() => expect(status().some((s) => /^Saved \d\d:\d\d$/.test(s ?? ""))).toBe(true));
  });

  it("Done saves what's left and closes the editor", async () => {
    const e = entry();
    render(<EntryCard entry={e} projects={projects()} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: `Edit ${e.title}` }));
    fireEvent.change(screen.getByRole("textbox", { name: `Text of ${e.title}` }), { target: { value: "Rewritten before the autosave." } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: `Text of ${e.title}` })).toBeNull());
    expect(api.work.editEntry).toHaveBeenCalledTimes(1);
    expect(api.work.editEntry).toHaveBeenCalledWith(e.id, { body: "Rewritten before the autosave.", expected_rev: "rev-1" });
    expect(screen.getByRole("button", { name: `Edit ${e.title}` })).toBeTruthy();
    // Once saved, Done asks for its checklist items and /remind lines to be captured.
    expect(api.work.captureEntry).toHaveBeenCalledTimes(1);
    expect(api.work.captureEntry).toHaveBeenCalledWith(e.id);
    expect(api.work.editEntry.mock.invocationCallOrder[0]).toBeLessThan(api.work.captureEntry.mock.invocationCallOrder[0]);
  });

  it("Done reports the to-dos and reminders it made", async () => {
    const e = entry();
    api.work.captureEntry.mockResolvedValue({ entry: e, todos_created: ["todo-7", "todo-8"], reminders_created: ["todo-9"], warnings: [] });
    const onCaptured = vi.fn();
    render(<EntryCard entry={e} projects={projects()} onChanged={() => {}} onCaptured={onCaptured} />);
    fireEvent.click(screen.getByRole("button", { name: `Edit ${e.title}` }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onCaptured).toHaveBeenCalledWith(2, 1));
    // Nothing was typed, so nothing is saved.
    expect(api.work.editEntry).not.toHaveBeenCalled();
  });

  it("says when the entry changed somewhere else", async () => {
    api.work.editEntry.mockRejectedValue(new Conflict("Changed since you opened it.", "rev-9"));
    const e = entry();
    render(<EntryCard entry={e} projects={projects()} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: `Edit ${e.title}` }));
    fireEvent.change(screen.getByRole("textbox", { name: `Text of ${e.title}` }), { target: { value: "My version." } });
    expect(await screen.findByText(/This entry changed somewhere else\./, undefined, AUTOSAVE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load theirs" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "keep mine" })).toBeTruthy();
    expect(status()).toContain("Changed elsewhere");
  });
});

describe("DraftCard", () => {
  beforeEach(() => {
    api.activity.mockResolvedValue({ ok: true });
    api.refs.mockResolvedValue({ topics: {}, entries: {} });
    api.work.saveDraft.mockImplementation(async (id: string, patch: { body?: string; title?: string }) => draft({ id, ...patch, rev: "draft-rev-2" }));
    api.work.appendDraft.mockResolvedValue({
      entry: entry({ id: "2026-03-05-standup", title: "Standup notes" }),
      todos_created: ["todo-7", "todo-8"], reminders_created: ["todo-9"], warnings: [], capture_warnings: ["No time in that /remind line."],
    });
  });

  it("appends a draft as written, without saving it again when nothing changed", async () => {
    const onAppended = vi.fn();
    render(<DraftCard draft={draft()} projects={projects()} onChanged={() => {}} onAppended={onAppended} onDiscarded={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Append to log" }));
    await waitFor(() => expect(onAppended).toHaveBeenCalledTimes(1));
    expect(api.work.saveDraft).not.toHaveBeenCalled();
    expect(api.work.appendDraft).toHaveBeenCalledWith("draft-1");
    expect(onAppended).toHaveBeenCalledWith(expect.objectContaining({ id: "2026-03-05-standup" }), 2, 1, ["No time in that /remind line."]);
  });

  it("saves what was just typed before appending", async () => {
    const onAppended = vi.fn();
    render(<DraftCard draft={draft()} projects={projects()} onChanged={() => {}} onAppended={onAppended} onDiscarded={() => {}} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Draft text" }), { target: { value: "Theo finished the login screen.\n- [ ] Review it" } });
    fireEvent.click(screen.getByRole("button", { name: "Append to log" }));
    await waitFor(() => expect(onAppended).toHaveBeenCalledTimes(1));
    expect(api.work.saveDraft).toHaveBeenCalledTimes(1);
    expect(api.work.saveDraft).toHaveBeenCalledWith("draft-1", { body: "Theo finished the login screen.\n- [ ] Review it", title: "Standup notes", expected_rev: "draft-rev-1" });
    expect(api.work.saveDraft.mock.invocationCallOrder[0]).toBeLessThan(api.work.appendDraft.mock.invocationCallOrder[0]);
  });

  it("shows why an append failed, and it can be tried again", async () => {
    api.work.appendDraft.mockRejectedValueOnce(new Error("The vault is read-only."));
    const onAppended = vi.fn();
    render(<DraftCard draft={draft()} projects={projects()} onChanged={() => {}} onAppended={onAppended} onDiscarded={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Append to log" }));
    expect(await screen.findByText("The vault is read-only.")).toBeTruthy();
    expect(onAppended).not.toHaveBeenCalled();
    const again = screen.getByRole("button", { name: "Append to log" }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    fireEvent.click(again);
    await waitFor(() => expect(onAppended).toHaveBeenCalledTimes(1));
  });
});
