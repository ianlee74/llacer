// Health's views: a list beside the view (shell.css turns it into a row), and tabs on a phone.
import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const { api } = vi.hoisted(() => {
  const never = () => new Promise(() => {});
  return { api: { health: { day: never, trends: never, goals: never, foods: never, food: never, plans: never } } };
});
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { Health } from "../src/Health.tsx";

it("lists its views, marks the one showing, and keeps the day and the range", () => {
  const go = vi.fn();
  render(<Health tab="trends" date="2026-02-03" range={90} go={go} reloadKey="" />);
  const tabs = screen.getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["Day", "Trends", "Plan", "Foods", "Goals"]);
  expect(tabs.filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.textContent)).toEqual(["Trends"]);
  expect(screen.getByRole("navigation", { name: "Range" }).closest("header")).toBeTruthy(); // the range stays with the title
  for (const [name, to] of [
    ["Day", { view: "health", date: "2026-02-03" }], ["Trends", { view: "health", tab: "trends", range: 90 }],
    ["Plan", { view: "health", tab: "plan" }], ["Foods", { view: "health", tab: "foods" }], ["Goals", { view: "health", tab: "goals" }],
  ] as const) {
    fireEvent.click(screen.getByRole("tab", { name }));
    expect(go).toHaveBeenLastCalledWith(to);
  }
});

it("on a phone keeps Day, Trends and Goals as tabs of its own", () => {
  render(<Health go={vi.fn()} reloadKey="" phone />);
  expect(screen.queryByRole("tablist")).toBeNull();
  expect([...screen.getByRole("navigation", { name: "Health" }).children].map((b) => b.textContent)).toEqual(["Day", "Trends", "Goals"]);
});
