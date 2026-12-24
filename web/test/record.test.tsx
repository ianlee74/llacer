// A topic's record in Explore: what can be done with it, and what it says while locked.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { TopicRecord } from "../src/api.ts";

const { api } = vi.hoisted(() => ({ api: { explore: { topic: vi.fn() } } }));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { RecordPanel, type RecordActions } from "../src/Record.tsx";

const topic = (o: Partial<TopicRecord> = {}): TopicRecord => ({
  slug: "maya-ortiz", title: "Maya Ortiz", type: "people", summary: "Lives by Pine Lake.", facts: [], relations: [], together: [], timeline: [], timeline_total: 2,
  last_mentioned: { id: "walk", date: "2024-09-26", title: "Walk" }, contact: { emails: [], phones: [], websites: [], handles: [], addresses: [], custom: [], dates: [], others: [] } as unknown as TopicRecord["contact"], hidden_private: 0, ...o,
});
const actions = () => ({ open: vi.fn(), pathFrom: vi.fn(), timeline: vi.fn(), unlock: vi.fn(), ask: vi.fn() }) as unknown as RecordActions & Record<"pathFrom" | "timeline" | "unlock" | "ask", ReturnType<typeof vi.fn>>;
const show = async (t: TopicRecord, a: RecordActions) => {
  api.explore.topic.mockResolvedValue(t);
  render(<RecordPanel sel={{ kind: "topic", id: t.slug }} reloadKey="" actions={a} />);
  await screen.findByRole("heading", { name: t.title });
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => api.explore.topic.mockReset());

describe("a record", () => {
  it("asks about it, starts a path, opens the timeline and edits, from its pills", async () => {
    const a = actions();
    await show(topic(), a);
    expect(screen.getByText("Person · last mentioned Sep 2024")).toBeTruthy();
    press("Ask about Maya");
    expect(a.ask).toHaveBeenCalledWith("Maya Ortiz");
    press("Path to…");
    expect(a.pathFrom).toHaveBeenCalledWith("maya-ortiz");
    press("On the timeline");
    expect(a.timeline).toHaveBeenCalledWith("maya-ortiz", "people");
    press("Edit");
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("says once what's hidden while locked, without a count, and offers to unlock", async () => {
    const a = actions();
    await show(topic({ private: { locked: true }, hidden_private: 7 }), a);
    expect(screen.getByText("ID numbers, private notes and private entries are hidden")).toBeTruthy();
    expect(document.body.textContent).not.toContain("7");
    press("Unlock");
    expect(a.unlock).toHaveBeenCalled();
  });
});
