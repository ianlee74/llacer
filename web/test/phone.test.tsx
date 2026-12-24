// The phone app (src/phone): its five places, what it leaves out, Back, the room over the keyboard,
// and its own screens: Today, the trace, a project to read, and More.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ContextResponse, PeopleResponse, TodayResponse } from "../src/api.ts";
import { entry, hub, projects, todo } from "./fixtures.ts";

const { api } = vi.hoisted(() => ({
  api: {
    refs: vi.fn(), activity: vi.fn(), health: { planDue: vi.fn() }, explore: { people: vi.fn(), search: vi.fn() },
    work: { projects: vi.fn(), templates: vi.fn(), today: vi.fn(), todos: vi.fn(), hub: vi.fn(), page: vi.fn(), newProject: vi.fn() },
  },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { part } from "../src/lazyViews.ts";
import { useBackCloses } from "../src/phone/back.ts";
import { More } from "../src/phone/More.tsx";
import { leftOut, OnDesktop } from "../src/phone/OnDesktop.tsx";
import { PhoneShell, PhoneTop, tabOf, useKeyboard } from "../src/phone/PhoneShell.tsx";
import { PhoneProjects } from "../src/phone/Projects.tsx";
import { Trace } from "../src/phone/Trace.tsx";
import { formatRoute, parseRoute, useRoute, type Route } from "../src/router.ts";
import { SearchPalette } from "../src/Search.tsx";
import { Today } from "../src/Today.tsx";

const at = (url: string) => parseRoute(...(url.split("?") as [string, string?]));
beforeEach(() => {
  vi.resetAllMocks();
  history.replaceState(null, "", "/today");
  api.refs.mockResolvedValue({ topics: {}, entries: {} });
  api.activity.mockResolvedValue({ ok: true });
  api.health.planDue.mockResolvedValue({ date: "", items: [] });
  api.work.projects.mockResolvedValue({ items: projects() });
  api.work.templates.mockResolvedValue({ items: [] });
});

describe("the places", () => {
  it("each route has its place, and a record keeps the one it was opened from", () => {
    const places = { "/today": "today", "/assistant": "assistant", "/explore/family": "people", "/explore/people?mode=trace": "people", "/health/goals": "health", "/more": "more", "/projects/atlas": "more" };
    for (const [url, tab] of Object.entries(places)) expect(tabOf(at(url)), url).toBe(tab);
    expect(tabOf(at("/explore/maya-ortiz"))).toBeUndefined();
    const go = vi.fn(), bar = { onSearch: vi.fn(), lock: null, back: vi.fn() };
    const shell = (route: Route) => <PhoneShell route={route} go={go} bar={bar} marks={{ assistant: "New reply" }}><PhoneTop title="A view" back={{ view: "more" }} /></PhoneShell>;
    const { rerender } = render(shell({ view: "health" }));
    rerender(shell(at("/explore/maya-ortiz")));
    const nav = within(screen.getByRole("navigation", { name: "Places" }));
    expect(nav.getAllByRole("button").map((b) => b.textContent)).toEqual(["Today", "Assistant", "People", "Health", "More"]);
    expect(nav.getByRole("button", { name: "Health" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(nav.getByRole("button", { name: /New reply/ }));
    expect(go).toHaveBeenCalledWith({ view: "assistant" });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(bar.back).toHaveBeenCalledWith({ view: "more" });
    fireEvent.click(screen.getByRole("button", { name: "Search or jump" }));
    expect(bar.onSearch).toHaveBeenCalled();
  });

  it("/more and Today's plan and to-dos are addresses of their own", () => {
    for (const url of ["/more", "/today?show=todos", "/today/2026-12-21?show=todos"]) expect(formatRoute(at(url))).toBe(url);
  });
});

describe("what a phone leaves out", () => {
  it("is what the owner said, and nothing else", () => {
    for (const url of ["/research", "/explore/river", "/explore/river/2024", "/explore/timeline", "/explore/graph", "/explore/places", "/explore/tags", "/explore/people?mode=threads", "/explore/people?mode=drift", "/health/plan", "/health/foods/oatmeal", "/projects/atlas/history", "/work/atlas/history"])
      expect(leftOut(at(url))?.what, url).toBeTruthy();
    for (const url of ["/today", "/today/2026-12-21", "/assistant", "/more", "/explore", "/explore/family", "/explore/family/maya-ortiz", "/explore/people", "/explore/people?mode=trace", "/explore/maya-ortiz", "/explore/e/2026-03-04-kickoff", "/explore/path/maya-ortiz/theo", "/health", "/health/trends", "/health/goals", "/projects", "/projects/atlas", "/projects/atlas/todos", "/projects/atlas/p/goals"])
      expect(leftOut(at(url)), url).toBeUndefined();
  });

  it("says where it is, and has a way on", () => {
    const onGo = vi.fn();
    const { rerender } = render(<OnDesktop what="Research" toLabel="Go to Today" onGo={onGo} />);
    expect(screen.getByRole("heading").textContent).toBe("This is on the desktop app");
    fireEvent.click(screen.getByRole("button", { name: "Go to Today" }));
    expect(onGo).toHaveBeenCalled();
    rerender(<OnDesktop what="Research" toLabel="Go to Today" onGo={onGo} narrow />);
    expect(screen.getByRole("heading").textContent).toMatch(/wider window/);
  });
});

it("search opens what's picked, over the whole view", async () => {
  api.explore.search.mockResolvedValue({ hits: [{ kind: "topic", id: "maya-ortiz", title: "Maya Ortiz", type: "people" }], hidden_private: 0 });
  const onPick = vi.fn();
  render(<SearchPalette title="Jump to…" onPick={onPick} onClose={() => {}} onUnlock={() => {}} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "maya" } });
  fireEvent.click(await screen.findByRole("button", { name: /Maya Ortiz/ }));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ kind: "topic", id: "maya-ortiz" }));
});

describe("Back", () => {
  it("closes what's open over the view before it leaves the view", async () => {
    const close = vi.fn();
    const { result } = renderHook(() => useRoute());
    act(() => result.current[1]({ view: "health" }));
    const sheet = renderHook(({ open }) => useBackCloses(open, close), { initialProps: { open: true } });
    await waitFor(() => expect(history.state).toMatchObject({ over: true }));
    act(() => history.back());
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    sheet.rerender({ open: false });
    expect(location.pathname).toBe("/health");
    await waitFor(() => expect(history.state).toEqual({ depth: 1 }));
  });

  it("isn't needed twice when it was closed by its own button, or by going somewhere from it", async () => {
    const { result } = renderHook(() => useRoute());
    const sheet = renderHook(({ open }) => useBackCloses(open, () => {}), { initialProps: { open: true } });
    await waitFor(() => expect(history.state).toMatchObject({ over: true }));
    sheet.rerender({ open: false });
    await waitFor(() => expect(history.state?.over).toBeUndefined());
    sheet.rerender({ open: true });
    await waitFor(() => expect(history.state).toMatchObject({ over: true }));
    act(() => { result.current[1]({ view: "health" }); });
    sheet.rerender({ open: false });
    expect(history.state).toEqual({ depth: 1 });
    act(() => history.back());
    await waitFor(() => expect(location.pathname).toBe("/today"));
  });
});

it("the keyboard: the shell takes the room above it, and the places give theirs up", () => {
  const vv = Object.assign(new EventTarget(), { height: 800, scale: 1 });
  vi.stubGlobal("visualViewport", vv);
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("scrollTo", vi.fn());
  const box = document.body.appendChild(document.createElement("textarea"));
  const { result, unmount } = renderHook(() => useKeyboard());
  const height = (h: number) => act(() => { vv.height = h; vv.dispatchEvent(new Event("resize")); });
  const above = () => document.documentElement.style.getPropertyValue("--above-keyboard");
  height(450); // smaller, but nothing's being typed in
  expect(result.current).toBe(false);
  box.focus();
  height(450); // an iPhone's: over the page
  expect(result.current).toBe(true);
  expect(above()).toBe("450px");
  height(800);
  expect(result.current).toBe(false);
  expect(above()).toBe("");
  vi.stubGlobal("innerHeight", 450); // Android's: the page is shorter
  height(450);
  expect(result.current).toBe(true);
  expect(above()).toBe("");
  unmount();
  box.remove();
  vi.unstubAllGlobals();
});

it("a part that can't be loaded says so, and is asked for again", async () => {
  const get = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("here");
  const { load, use } = part<string>(get);
  const { result } = renderHook(() => use(true));
  await waitFor(() => expect(result.current).toEqual({ failed: true }));
  await act(() => load());
  expect(result.current).toEqual({ it: "here" });
});

describe("Today", () => {
  const response = (o: Partial<TodayResponse> = {}): TodayResponse => ({ date: "2026-12-21", entries: [], drafts: [], reminders: [], todos: [], more: [], later: [], locked: false, has_private: false, moments: [], unsplit: [], ...o });
  const go = vi.fn(), onUnlock = vi.fn();
  const show = (r: TodayResponse, view?: "todos") => {
    api.work.today.mockResolvedValue(r);
    api.work.todos.mockResolvedValue({ items: r.todos, total: r.todos.length, groups: [] });
    return render(<Today date="2026-12-21" go={go} onCheckIn={() => {}} onDiscuss={() => {}} onAssistant={() => {}} onCloseCheckIn={() => {}} reloadKey="" unlocked={false} onSignedOut={() => {}} onUnlock={onUnlock} onTurnDone={() => {}} onWrite={() => {}}
      phone={{ ask: <p>The ask bar</p>, show: view }} />);
  };

  it("has the day's journal over the ask bar, and no side panel", async () => {
    show(response({ entries: [entry({ occurred: "2026-12-21T09:30" })] }));
    expect(await screen.findByText("Kickoff with Maya Ortiz")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Monday");
    expect(screen.getByText("The ask bar")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /side|panel/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Previous day" }));
    expect(go).toHaveBeenLastCalledWith({ view: "today", date: "2026-12-20" });
  });

  it("locked, says once that there are private entries: no time, no count", async () => {
    const { container } = show(response({ locked: true, has_private: true }));
    const row = await screen.findByText(/Private entries here/);
    expect(screen.getAllByText(/Private entries here/)).toHaveLength(1);
    expect(row.closest("button, p, div")!.textContent).not.toMatch(/\d/);
    expect(container.querySelector(".log time")).toBeNull();
    fireEvent.click(row);
    expect(onUnlock).toHaveBeenCalled();
  });

  it("keeps the to-dos a tap away, on a page of their own", async () => {
    const r = response({ todos: [todo()] });
    const { unmount } = show(r);
    fireEvent.click(await screen.findByRole("button", { name: /Plan and to-dos/ }));
    expect(go).toHaveBeenLastCalledWith({ view: "today", date: "2026-12-21", show: "todos" });
    unmount();
    show(r, "todos");
    expect(await screen.findByText("Send the roadmap to Priya Raman")).toBeTruthy();
    expect(screen.getByPlaceholderText(/Add a to-do/)).toBeTruthy();
    expect(screen.queryByText("The ask bar")).toBeNull();
  });
});

describe("the trace", () => {
  const people: PeopleResponse = {
    people: [{ slug: "maya-ortiz", title: "Maya Ortiz", circle: "family" }, { slug: "theo", title: "Theo", circle: "friends" }] as PeopleResponse["people"],
    entries: [
      { id: "a", title: "Lunch by the lake", date: "2026-03-02", people: ["maya-ortiz"], place: "Pine Lake" },
      { id: "b", title: "Call with Theo", date: "2026-03-03", people: ["theo"], remote: true },
      { id: "c", title: "Dinner", date: "2026-03-04", people: ["maya-ortiz"] },
    ] as PeopleResponse["entries"],
    omitted: 0, hidden_private: 0,
  };
  const show = async (days = 5) => {
    api.explore.people.mockResolvedValue(people);
    const onSelect = vi.fn(), onView = vi.fn();
    const { container } = render(<Trace reloadKey="" at="2026-03-04" days={days} onView={onView} onSelect={onSelect} onEntry={() => {}} onUnlock={() => {}} />);
    const day = within(await screen.findByRole("region", { name: "A day" }));
    return { day, onSelect, onView, container };
  };

  it("shows one day at a time, and stays inside its days", async () => {
    const { day, onSelect } = await show(2);
    expect(day.getByText("Dinner")).toBeTruthy();
    expect((day.getByRole("button", { name: "The day after" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(day.getByRole("button", { name: "The day before" }));
    expect(day.queryByText("Dinner")).toBeNull();
    expect(day.queryByText("Call with Theo")).toBeNull(); // calls aren't counted
    fireEvent.click(screen.getByRole("checkbox", { name: /Count calls/ }));
    expect(day.getByText("Call with Theo")).toBeTruthy();
    expect((day.getByRole("button", { name: "The day before" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(day.getByRole("button", { name: "Theo" }));
    expect(onSelect).toHaveBeenCalledWith("theo");
  });

  it("a swipe goes a day; scrolling doesn't", async () => {
    const { day, container } = await show();
    const swipe = (dx: number, dy: number) => {
      const el = container.firstElementChild!;
      fireEvent.touchStart(el, { touches: [{ clientX: 200, clientY: 300 }] });
      fireEvent.touchEnd(el, { changedTouches: [{ clientX: 200 + dx, clientY: 300 + dy }] });
    };
    swipe(60, 200);
    expect(day.getByText("Dinner")).toBeTruthy();
    swipe(90, 10);
    swipe(90, 10);
    expect(day.getByText("Lunch by the lake")).toBeTruthy();
    swipe(-90, 10);
    swipe(-90, 10);
    expect(day.getByText("Dinner")).toBeTruthy();
  });

  it("lists everyone in those days, to tell", async () => {
    await show();
    const tell = within(screen.getByRole("region", { name: "People to tell" }));
    expect(tell.getAllByRole("listitem")).toHaveLength(1);
    expect(tell.getByText(/2× in person · Pine Lake/)).toBeTruthy();
  });
});

describe("Projects", () => {
  it("lists them, and starts one", async () => {
    const go = vi.fn();
    api.work.newProject.mockResolvedValue({ slug: "canoe" });
    render(<PhoneProjects go={go} reloadKey="" onWrite={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Garden shed/ }));
    expect(go).toHaveBeenLastCalledWith({ view: "projects", project: "garden-shed" });
    fireEvent.click(screen.getByRole("button", { name: "+ New project" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New project name" }), { target: { value: "Canoe" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(go).toHaveBeenLastCalledWith({ view: "projects", project: "canoe" }));
  });

  it("a project is to read: no History, no page editor; an entry is told to llacer", async () => {
    api.work.hub.mockResolvedValue(hub());
    api.work.page.mockResolvedValue({ slug: "goals", title: "Goals", body: "Pilot with **five teams**.", rev: "1" });
    const onWrite = vi.fn();
    const at = (tab?: { page: string }) => <PhoneProjects project="northwind-labs" tab={tab} go={() => {}} reloadKey="" onWrite={onWrite} />;
    const { rerender } = render(at());
    expect((await screen.findAllByRole("tab")).map((t) => t.textContent)).toEqual(["Overview", "To-dos 3", "Goals", "Risks"]);
    expect(screen.queryByRole("button", { name: /all entries|history/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Write an entry/ }));
    expect(onWrite).toHaveBeenCalledWith({ slug: "northwind-labs", title: "Northwind Labs" });
    rerender(at({ page: "goals" }));
    expect(await screen.findByText("five teams")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /edit/i })).toBeNull();
  });
});

it("More has what else a phone has, and says what's on the desktop app", () => {
  const go = vi.fn(), onLock = vi.fn(), onSignOut = vi.fn();
  const ctx = { access: { where: "remote", passkey: "Maya's phone" }, private_tier: "locked" } as unknown as ContextResponse;
  const { rerender } = render(<More ctx={ctx} go={go} vaults={null} onLock={onLock} onSettings={() => {}} onSignOut={onSignOut} />);
  fireEvent.click(screen.getByRole("button", { name: "Projects" }));
  expect(go).toHaveBeenLastCalledWith({ view: "projects" });
  fireEvent.click(screen.getByRole("button", { name: "Plan and to-dos" }));
  expect(go).toHaveBeenLastCalledWith({ view: "today", show: "todos" });
  fireEvent.click(screen.getByRole("button", { name: /Unlock private data/ }));
  expect(onLock).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Sign out/ }));
  expect(onSignOut).toHaveBeenCalled();
  expect(screen.getByText(/On the desktop app: Research/)).toBeTruthy();
  rerender(<More ctx={{ ...ctx, private_tier: "not set up" } as ContextResponse} go={go} vaults={null} onLock={onLock} onSettings={() => {}} />);
  expect(screen.queryByRole("button", { name: /private data|Sign out/ })).toBeNull();
});
