// Hub tabs: which tabs a project hub shows, which is selected, and what clicking one asks for.
// To-dos and page tabs fetch more, so tests only check that `go` asks for them.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { hub, projects } from "./fixtures.ts";

const { api } = vi.hoisted(() => ({
  api: {
    activity: vi.fn(),
    refs: vi.fn(),
    // `history`: only for the History tab test, which renders that tab (it fetches the entries).
    work: { hub: vi.fn(), history: vi.fn() },
  },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { Hub } from "../src/work/Hub.tsx";
import type { WorkTab } from "../src/router.ts";

function renderHub(tab?: WorkTab) {
  const go = vi.fn();
  render(<Hub slug="northwind-labs" tab={tab} projects={projects()} reloadKey="0" go={go} onChanged={() => {}} />);
  return go;
}

const tabs = async () => within(await screen.findByRole("tablist", { name: "Project sections" })).getAllByRole("tab");
const sparkline = () => screen.queryByRole("group", { name: /^Entries per week/ });

describe("Hub tabs", () => {
  beforeEach(() => {
    api.work.hub.mockResolvedValue(hub());
    api.refs.mockResolvedValue({ topics: {}, entries: {} });
    api.activity.mockResolvedValue({ ok: true });
  });

  it("shows Overview, History, To-dos with the count, then the pages", async () => {
    renderHub();
    expect((await tabs()).map((t) => t.textContent)).toEqual(["Overview", "History", "To-dos 3", "Goals", "Risks"]);
    expect(api.work.hub).toHaveBeenCalledWith("northwind-labs");
  });

  it("with no tab, Overview is selected and the sparkline shows", async () => {
    renderHub();
    const [overview, history] = await tabs();
    expect(overview.getAttribute("aria-selected")).toBe("true");
    expect(history.getAttribute("aria-selected")).toBe("false");
    expect(sparkline()).not.toBeNull();
    // The Overview's own sections.
    expect(screen.getByRole("button", { name: "Maya Ortiz 5" })).toBeTruthy();
  });

  it("with tab=history, History is selected and there's no sparkline", async () => {
    // History fetches the entries: answer with none so it stays quiet.
    api.work.history.mockResolvedValue({ items: [], total: 0, types: [], locked: false });
    renderHub("history");
    const [overview, history] = await tabs();
    expect(history.getAttribute("aria-selected")).toBe("true");
    expect(overview.getAttribute("aria-selected")).toBe("false");
    expect(sparkline()).toBeNull();
    expect(await screen.findByText("0 entries")).toBeTruthy();
  });

  it("clicking a tab asks to go there", async () => {
    const go = renderHub();
    const [overview, history, todos, goals] = await tabs();
    fireEvent.click(overview);
    fireEvent.click(history);
    fireEvent.click(todos);
    fireEvent.click(goals);
    expect(go.mock.calls.map((c) => c[0])).toEqual(["overview", "history", "todos", { page: "goals" }]);
  });

  it("shows the error when the hub can't be loaded", async () => {
    api.work.hub.mockRejectedValue(new Error("No project northwind-labs."));
    renderHub();
    expect(await screen.findByText("No project northwind-labs.")).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
  });
});
