// To-do ordering: Alt ↑/↓ on a to-do's grip, drag and drop, groups, and what's saved.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WorkTodo } from "../src/api.ts";
import { projects, todo } from "./fixtures.ts";

const { api } = vi.hoisted(() => ({
  api: {
    activity: vi.fn(),
    work: { orderTodos: vi.fn(), todo: vi.fn(), patchTodo: vi.fn() },
  },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { PRIORITY_RANK, dueLabel, sameDayAndPriority, TodoItems } from "../src/work/Todos.tsx";

const A = todo({ id: "A", title: "Book the venue" });
const B = todo({ id: "B", title: "Order the cake" });
const C = todo({ id: "C", title: "Email Aldo Ferretti" });

function Harness({ start, group, reorder, onError = () => {} }: {
  start: WorkTodo[]; group?: (t: WorkTodo) => string; reorder?: boolean; onError?: (m: string) => void;
}) {
  const [items, setItems] = useState(start);
  return <TodoItems items={items} setItems={(f) => setItems(f)} projects={projects()} group={group} reorder={reorder} onError={onError} />;
}

const order = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-todo]")].map((el) => el.dataset.todo);
const grip = (title: string) => screen.getByRole("button", { name: `Move "${title}" (Alt ↑ / ↓)` });
/** The row the drag handlers are on: the grip's parent. */
const row = (title: string) => grip(title).parentElement!;

function dataTransfer() {
  const data: Record<string, string> = {};
  return { effectAllowed: "", dropEffect: "", setData: (k: string, v: string) => { data[k] = v; }, getData: (k: string) => data[k] ?? "" };
}

describe("TodoItems ordering", () => {
  beforeEach(() => {
    api.work.orderTodos.mockResolvedValue({ ids: [] });
    api.activity.mockResolvedValue({ ok: true });
  });

  it("Alt+ArrowDown moves a to-do down and saves the new order", async () => {
    const { container } = render(<Harness start={[A, B, C]} />);
    expect(order(container)).toEqual(["A", "B", "C"]);
    fireEvent.keyDown(grip(A.title), { key: "ArrowDown", altKey: true });
    expect(order(container)).toEqual(["B", "A", "C"]);
    await waitFor(() => expect(api.work.orderTodos).toHaveBeenCalledTimes(1));
    expect(api.work.orderTodos).toHaveBeenCalledWith(["B", "A", "C"], false);
  });

  it("Alt+ArrowUp on the first or Alt+ArrowDown on the last does nothing", async () => {
    const { container } = render(<Harness start={[A, B, C]} />);
    fireEvent.keyDown(grip(A.title), { key: "ArrowUp", altKey: true });
    fireEvent.keyDown(grip(C.title), { key: "ArrowDown", altKey: true });
    // Without Alt, arrows aren't a move either.
    fireEvent.keyDown(grip(B.title), { key: "ArrowDown" });
    await Promise.resolve();
    expect(order(container)).toEqual(["A", "B", "C"]);
    expect(api.work.orderTodos).not.toHaveBeenCalled();
  });

  it("in groups, a to-do stays in its group and only that group's order is saved", async () => {
    const group = (t: WorkTodo) => (t.id === "C" ? "later" : "today");
    const { container } = render(<Harness start={[A, B, C]} group={group} />);
    fireEvent.keyDown(grip(B.title), { key: "ArrowDown", altKey: true });
    expect(order(container)).toEqual(["A", "B", "C"]);
    expect(api.work.orderTodos).not.toHaveBeenCalled();
    // C is alone in its group: nothing to trade places with, so no grip.
    expect(screen.queryByRole("button", { name: `Move "${C.title}" (Alt ↑ / ↓)` })).toBeNull();

    fireEvent.keyDown(grip(A.title), { key: "ArrowDown", altKey: true });
    expect(order(container)).toEqual(["B", "A", "C"]);
    await waitFor(() => expect(api.work.orderTodos).toHaveBeenCalledWith(["B", "A"], true));
  });

  it("dragging A onto C puts A after C", async () => {
    const { container } = render(<Harness start={[A, B, C]} />);
    const dt = dataTransfer();
    fireEvent.dragStart(row(A.title), { dataTransfer: dt });
    fireEvent.dragOver(row(C.title), { dataTransfer: dt });
    fireEvent.drop(row(C.title), { dataTransfer: dt });
    expect(order(container)).toEqual(["B", "C", "A"]);
    await waitFor(() => expect(api.work.orderTodos).toHaveBeenCalledWith(["B", "C", "A"], false));
  });

  it("with reorder off there are no grips", () => {
    render(<Harness start={[A, B, C]} reorder={false} />);
    expect(screen.queryAllByRole("button", { name: /^Move "/ })).toHaveLength(0);
  });

  it("a failed save goes to onError", async () => {
    api.work.orderTodos.mockRejectedValue(new Error("Couldn't save your order."));
    const onError = vi.fn();
    render(<Harness start={[A, B, C]} onError={onError} />);
    fireEvent.keyDown(grip(A.title), { key: "ArrowDown", altKey: true });
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Couldn't save your order."));
  });
});

describe("Today's grouping and priority rank", () => {
  it("every P0 in a vault groups together, whatever its date", () => {
    const a = todo({ priority: "P0", due: "2026-03-01", vault: "home" });
    const b = todo({ priority: "P0", due: "2026-04-15", vault: "home" });
    const c = todo({ priority: "P0", vault: "home" });
    expect(sameDayAndPriority(a)).toBe(sameDayAndPriority(b));
    expect(sameDayAndPriority(a)).toBe(sameDayAndPriority(c));
    expect(sameDayAndPriority(todo({ priority: "P0", vault: "work" }))).not.toBe(sameDayAndPriority(a));
  });

  it("other priorities group by due day and priority", () => {
    const a = todo({ priority: "P1", due: "2026-03-01T09:00", vault: "home" });
    expect(sameDayAndPriority(a)).toBe(sameDayAndPriority(todo({ priority: "P1", due: "2026-03-01T17:30", vault: "home" })));
    expect(sameDayAndPriority(a)).not.toBe(sameDayAndPriority(todo({ priority: "P1", due: "2026-03-02", vault: "home" })));
    expect(sameDayAndPriority(a)).not.toBe(sameDayAndPriority(todo({ priority: "P2", due: "2026-03-01", vault: "home" })));
  });

  it("P0 ranks before P1, which ranks before none", () => {
    expect(PRIORITY_RANK("P0")).toBeLessThan(PRIORITY_RANK("P1"));
    expect(PRIORITY_RANK("P1")).toBeLessThan(PRIORITY_RANK("P3"));
    expect(PRIORITY_RANK("P3")).toBeLessThan(PRIORITY_RANK(undefined));
  });
});

describe("dueLabel", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("goes by the device's own day, also in the evening when it's tomorrow in UTC", () => {
    vi.useFakeTimers();
    for (const hour of [0, 12, 23]) {
      vi.setSystemTime(new Date(2026, 11, 24, hour, 30));
      expect([dueLabel("2026-12-23"), dueLabel("2026-12-24T15:00"), dueLabel("2026-12-25")]).toEqual(["overdue · 2026-12-23", "today 15:00", "12-25"]);
    }
  });
});
