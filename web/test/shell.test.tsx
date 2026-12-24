// The shell: the top bar's tabs, lock and settings menu, and the time spine along the foot.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ContextResponse, SpineResponse, SpineYear } from "../src/api.ts";

const { api } = vi.hoisted(() => ({ api: { explore: { spine: vi.fn(), timeline: vi.fn() } } }));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { barsOf, monthsPerBar, periodOf, Spine, spineDrag, spineJump, windowOf } from "../src/Spine.tsx";
import { LockButton, SettingsMenu, TopBar } from "../src/TopBar.tsx";
import { Shell } from "../src/Shell.tsx";
import { Timeline } from "../src/Timeline.tsx";
import { DEFAULT_WIDTH, KEY as PANE_KEY, MIN_WIDTH, usePane } from "../src/pane.ts";
import { startView } from "../src/prefs.ts";
import { formatRoute, parseRoute, useRoute, type Route } from "../src/router.ts";
import { KEY, setChoice } from "../src/theme.ts";

const WIDTH = 960;
beforeEach(() => {
  // jsdom lays nothing out: every element is 960 px wide, at the left edge.
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
  api.explore.spine.mockReset();
});

const year = (y: number, months: Record<number, number> = {}, undated = 0): SpineYear => ({ year: y, months: Array.from({ length: 12 }, (_, i) => months[i + 1] ?? 0), undated });
const spine = (...years: SpineYear[]): SpineResponse => ({ years, hidden_private: 0 });

describe("TopBar", () => {
  it("marks the view showing, and goes to the others", () => {
    const go = vi.fn();
    render(<TopBar route={{ view: "health", date: "2026-02-03" }} go={go} />);
    const tab = (name: string) => screen.getByRole("button", { name });
    expect(tab("Health").getAttribute("aria-current")).toBe("page");
    expect(tab("Today").getAttribute("aria-current")).toBeNull();
    fireEvent.click(tab("Health"));
    expect(go).not.toHaveBeenCalled(); // it would lose the day
    for (const [name, view] of [["Today", "today"], ["Explore", "explore"], ["Projects", "projects"]]) {
      fireEvent.click(tab(name));
      expect(go).toHaveBeenLastCalledWith({ view });
    }
    expect(screen.queryByRole("button", { name: /Assistant/ })).toBeNull(); // it's a pane, not a view
  });

  it("on a phone the Assistant is a view, with a dot for an answer not seen", () => {
    const go = vi.fn();
    render(<TopBar route={{ view: "today" }} go={go} assistant={{ unseen: true }} />);
    fireEvent.click(screen.getByRole("button", { name: /Assistant.*New reply/ }));
    expect(go).toHaveBeenCalledWith({ view: "assistant" });
  });

  it("under a maximized Assistant no view is showing, and its tab brings it back", () => {
    const go = vi.fn(), onUncover = vi.fn();
    render(<TopBar route={{ view: "health", date: "2026-02-03" }} go={go} covered onUncover={onUncover} />);
    const tab = screen.getByRole("button", { name: "Health" });
    expect(tab.getAttribute("aria-current")).toBeNull();
    fireEvent.click(tab);
    expect(onUncover).toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
  });

  it("the lock says which way it goes, and isn't there without a private tier", () => {
    const ctx = (private_tier: string) => ({ private_tier, unlock_seconds_left: 700 }) as ContextResponse;
    const onToggle = vi.fn();
    const { rerender } = render(<LockButton ctx={ctx("locked")} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button", { name: /locked\. Unlock/ }));
    rerender(<LockButton ctx={ctx("unlocked")} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button", { name: /unlocked for 12 more min\. Lock now/ }));
    expect(onToggle).toHaveBeenCalledTimes(2);
    rerender(<LockButton ctx={ctx("not set up")} onToggle={onToggle} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("SettingsMenu", () => {
  const menu = (props: Partial<Parameters<typeof SettingsMenu>[0]> = {}) => {
    render(<SettingsMenu ctx={null} onLock={vi.fn()} onOpen={vi.fn()} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /^Settings/ }));
  };

  it("sets the theme on this device; System is the default and stores nothing", () => {
    menu();
    const pick = (name: string) => screen.getByRole("button", { name });
    expect(pick("System").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pick("Light"));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem(KEY)).toBe("light");
    expect(pick("Light").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pick("System"));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBeNull();
    setChoice("system");
  });

  it("has the lock, signing out and an update at hand, and Settings for the rest", () => {
    const onOpen = vi.fn(), onLock = vi.fn(), onSignOut = vi.fn();
    menu({ onOpen, onLock, onSignOut, update: "0.2.0", ctx: { private_tier: "unlocked", unlock_seconds_left: 700 } as ContextResponse });
    const again = (name: string) => {
      if (!screen.queryByRole("dialog")) fireEvent.click(screen.getByRole("button", { name: /^Settings/ }));
      fireEvent.click(screen.getByRole("button", { name }));
      expect(screen.queryByRole("dialog")).toBeNull();
    };
    again("Settings…");
    expect(onOpen).toHaveBeenLastCalledWith();
    again("Update to 0.2.0…");
    expect(onOpen).toHaveBeenLastCalledWith("about");
    again("Lock private data");
    expect(onLock).toHaveBeenCalled();
    again("Sign out");
    expect(onSignOut).toHaveBeenCalled();
  });
});

describe("the time spine", () => {
  it("puts fewer months in a bar the more room there is", () => {
    expect(monthsPerBar(8, 1400)).toBe(1);
    expect(monthsPerBar(40, 1400)).toBe(3);
    expect(monthsPerBar(90, 1400)).toBe(12);
    expect(barsOf([year(2024, { 1: 2, 3: 1, 12: 4 }, 5)], 3).map((b) => b.n)).toEqual([3, 0, 0, 4]);
    expect(barsOf([year(2024, { 1: 2 }, 5)], 12)).toEqual([{ year: 2024, month: 0, months: 12, n: 7 }]);
  });

  it("opens the river, or moves the timeline when it's showing", () => {
    expect(spineJump({ view: "today" }, "2024-03")).toEqual({ view: "explore", sel: { kind: "date", id: "2024-03" } });
    expect(spineJump({ view: "health" }, "2024")).toEqual({ view: "explore", lens: "river", year: 2024 });
    const timeline: Route = { view: "explore", lens: "timeline", zoom: "days", at: "2026-01-01", filter: { people: ["theo"] } };
    expect(spineJump(timeline, "2024-03")).toEqual({ ...timeline, zoom: "months", at: "2024-03" });
    expect(spineJump(timeline, "2024")).toEqual({ ...timeline, zoom: "years", at: "2024" });
  });

  it("knows the month or year on screen", () => {
    expect(periodOf(parseRoute("/today/2025-07-04"))).toBe("2025-07");
    expect(periodOf(parseRoute("/explore/date/2024-03"))).toBe("2024-03");
    expect(periodOf(parseRoute("/explore/river/2024"))).toBe("2024");
    expect(periodOf(parseRoute("/explore/timeline", "?z=days&at=2024-03-05"))).toBe("2024-03");
    expect(periodOf(parseRoute("/explore/people"))).toBeUndefined();
    expect(periodOf(parseRoute("/"))).toBeUndefined();
  });

  it("knows the window People › Drift shows, and moves it, or the timeline, along the strip", () => {
    const drift = parseRoute("/explore/people", "?at=2025-06-30&span=1");
    expect(windowOf(drift, "2026-12")).toEqual(["2024-07", "2025-06"]);
    expect(windowOf(parseRoute("/explore/people"), "2026-12")).toEqual(["2025-01", "2026-12"]);
    expect(windowOf(parseRoute("/explore/people", "?mode=trace"), "2026-12")).toBeUndefined();
    expect(windowOf(parseRoute("/explore/river"), "2026-12")).toBeUndefined();
    // The month is the window's middle, the span stays, and the window never ends after today.
    expect(spineDrag(drift, "2024-08", "2026-12")).toEqual({ ...drift, at: "2025-02-28" });
    expect(spineDrag(drift, "2026-10", "2026-12")).toEqual({ ...drift, at: undefined });
    const timeline: Route = { view: "explore", lens: "timeline", zoom: "months", at: "2026-01" };
    expect(spineDrag(timeline, "2024-03", "2026-12")).toEqual({ ...timeline, at: "2024-03" });
    expect(spineDrag({ view: "explore", lens: "river" }, "2024-03", "2026-12")).toBeUndefined();
    expect(spineDrag({ view: "today" }, "2024-03", "2026-12")).toBeUndefined();
  });

  it("a drag moves the view as it goes and isn't a click at its end; where there's nothing to move it does nothing", async () => {
    api.explore.spine.mockResolvedValue(spine(year(2024, { 3: 2 }), year(2025, { 1: 1 })));
    const go = vi.fn();
    const timeline: Route = { view: "explore", lens: "timeline", zoom: "months", at: "2025-01" };
    const { container, rerender } = render(<Spine reloadKey="locked:3" route={timeline} go={go} />);
    await screen.findByRole("button", { name: "2025" });
    const bars = container.querySelector(".spine-bars")!;
    const x = (month: number) => ({ clientX: ((month - 0.5) / 24) * WIDTH, clientY: 5, buttons: 1 });
    const drag = () => {
      fireEvent.pointerDown(bars, x(3));
      fireEvent.pointerMove(bars, x(5));
      fireEvent.pointerUp(bars, x(5));
    };
    drag();
    fireEvent.click(bars, x(5));
    expect(go.mock.calls).toEqual([[{ ...timeline, at: "2024-05" }, { replace: true }]]);
    // Let go off the strip: the pointer coming back doesn't go on with it.
    drag();
    fireEvent.pointerMove(bars, { ...x(9), buttons: 0 });
    expect(go).toHaveBeenCalledTimes(2);
    rerender(<Spine reloadKey="locked:3" route={{ view: "today" }} go={go} />);
    drag();
    expect(go).toHaveBeenCalledTimes(2);
  });

  it("moves a timeline that still shows everything, and it stays there", async () => {
    api.explore.timeline.mockResolvedValue({ first: "2019-08-01", last: "2026-12-24", items: [], bars: [], gaps: [], hidden_private: 0, people: [], tags: [], places: [] });
    let jump = (_at: string) => {};
    const seen: string[] = [];
    function Lens() {
      const [r, setR] = useState<{ zoom?: "years" | "months"; at?: string }>({});
      jump = (at) => setR({ zoom: "months", at });
      return <Timeline reloadKey="" {...r} onView={(zoom, at) => { seen.push(`${zoom} ${at.slice(0, 7)}`); setR({ zoom: zoom as "years", at }); }} onFilter={() => {}} onItem={() => {}} onUnlock={() => {}} />;
    }
    render(<Lens />);
    await waitFor(() => expect(seen).toHaveLength(1), { timeout: 3000 }); // the fit, written to the address
    act(() => jump("2025-05"));
    // Two address writes' time, in steps: a state change inside act only applies when it ends.
    for (let i = 0; i < 6; i++) await act(() => new Promise((r) => setTimeout(r, 200)));
    expect(seen.slice(1)).toEqual(["months 2025-05"]);
  });

  it("a click on a bar opens its month, and a year's label the year", async () => {
    api.explore.spine.mockResolvedValue(spine(year(2025, { 3: 2 }), year(2026, { 1: 1 })));
    const go = vi.fn();
    const { container } = render(<Spine reloadKey="locked:3" route={{ view: "today" }} go={go} />);
    fireEvent.click(await screen.findByRole("button", { name: "2025" }));
    expect(go).toHaveBeenLastCalledWith({ view: "explore", lens: "river", year: 2025 });
    const bars = container.querySelector(".spine-bars")!;
    fireEvent.click(bars, { clientX: (2.5 / 24) * WIDTH, clientY: 5 }); // the third of 24 months
    expect(go).toHaveBeenLastCalledWith({ view: "explore", sel: { kind: "date", id: "2025-03" } });
  });

  it("asks for nothing until the vault's state is known, says so when it's empty, and clears on an error", async () => {
    api.explore.spine.mockResolvedValue(spine());
    const { rerender, container } = render(<Spine reloadKey="" route={{ view: "today" }} go={() => {}} />);
    expect(api.explore.spine).not.toHaveBeenCalled();
    rerender(<Spine reloadKey="locked:0" route={{ view: "today" }} go={() => {}} />);
    expect(await screen.findByText(/fills in here as you journal/)).toBeTruthy();
    api.explore.spine.mockResolvedValue(spine(year(2026, { 1: 1 })));
    rerender(<Spine reloadKey="unlocked:1" route={{ view: "today" }} go={() => {}} />);
    await waitFor(() => expect(container.querySelector("svg")).not.toBeNull());
    api.explore.spine.mockRejectedValue(new Error("offline"));
    rerender(<Spine reloadKey="locked:1" route={{ view: "today" }} go={() => {}} />);
    await waitFor(() => expect(container.querySelector("svg")).toBeNull()); // the old bars counted private entries
  });
});

describe("what a device keeps", () => {
  it("Settings has an address for each category", () => {
    expect(parseRoute("/settings/about")).toEqual({ view: "settings", category: "about" });
    expect(formatRoute({ view: "settings", category: "about" })).toBe("/settings/about");
    expect(formatRoute({ view: "settings" })).toBe("/settings");
  });

  it("opens on the view chosen in Settings, unless the address names one", () => {
    let route!: Route;
    const Probe = () => { [route] = useRoute(); return null; };
    const at = (address: string) => { history.replaceState(null, "", address); const { unmount } = render(<Probe />); unmount(); return route.view; };
    expect(at("/")).toBe("today");
    startView.set("health");
    expect([at("/"), at("/?new"), at("/projects"), at("/today")]).toEqual(["health", "health", "projects", "today"]);
    startView.set("today");
    history.replaceState(null, "", "/");
  });

  it("the pane follows a width reset in another window, and doesn't undo it", () => {
    let pane!: ReturnType<typeof usePane>;
    const Probe = () => { pane = usePane(); return null; };
    render(<Probe />);
    act(() => pane[1]({ width: 600, open: true }));
    const other = { open: false, width: DEFAULT_WIDTH, maximized: false };
    localStorage.setItem(PANE_KEY, JSON.stringify(other)); // the Settings window
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: PANE_KEY })); });
    expect([pane[0].width, pane[0].open]).toEqual([DEFAULT_WIDTH, true]);
    act(() => pane[1]({ maximized: true }));
    expect(JSON.parse(localStorage.getItem(PANE_KEY)!)).toEqual({ ...other, maximized: true });
  });
});

describe("Shell", () => {
  it("gives the pane a column beside the view, and none when there's no pane", () => {
    const { container, rerender } = render(<Shell view="today" top={<header />} pane={<p>Assistant</p>}><p>View</p></Shell>);
    expect(container.querySelector(".shell-body > .shell-pane")!.textContent).toBe("Assistant");
    expect(container.querySelector(".shell-body > .shell-main")!.textContent).toBe("View");
    rerender(<Shell view="today" top={<header />}><p>View</p></Shell>);
    expect(container.querySelector(".shell-pane")).toBeNull();
  });

  it("keeps a time strip that shows on hover in a place of its own", () => {
    const { container, rerender } = render(<Shell view="today" top={<header />} spine={<footer>Years</footer>}><p>View</p></Shell>);
    expect(container.querySelector(".spine-peek")).toBeNull();
    rerender(<Shell view="today" top={<header />} spine={<footer>Years</footer>} spineOnHover><p>View</p></Shell>);
    expect(container.querySelector(".spine-peek")!.textContent).toBe("Years");
  });

  it("puts the strip in a hidden pane's place, and keeps the view under a maximized one", () => {
    const { container, rerender } = render(<Shell view="today" top={<header />} strip={<p>Strip</p>}><p>View</p></Shell>);
    expect(screen.getByText("Strip")).toBeTruthy();
    rerender(<Shell view="today" top={<header />} strip={<p>Strip</p>} pane={<p>Assistant</p>} maximized onPaneWidth={() => {}}><p>View</p></Shell>);
    expect(screen.queryByText("Strip")).toBeNull();
    expect(screen.getByText("View")).toBeTruthy();
    expect(container.querySelector(".shell-body")!.className).toContain("maximized");
    expect(screen.queryByRole("separator")).toBeNull(); // nothing to resize
  });

  it("drags the pane's edge between its narrowest and half the window, and says so once, at the end", () => {
    const onPaneWidth = vi.fn();
    const { container } = render(<Shell view="today" top={<header />} pane={<p>Assistant</p>} paneWidth={400} onPaneWidth={onPaneWidth}><p>View</p></Shell>);
    const edge = screen.getByRole("separator", { name: "Resize the assistant" });
    const drag = (to: number) => {
      fireEvent.pointerDown(edge, { button: 0, clientX: 560 });
      fireEvent.pointerMove(edge, { clientX: to });
    };
    drag(520);
    expect(container.querySelector<HTMLElement>(".shell-body")!.style.getPropertyValue("--pane-w")).toBe("440px");
    expect(onPaneWidth).not.toHaveBeenCalled();
    fireEvent.pointerUp(edge);
    expect(onPaneWidth.mock.calls).toEqual([[440]]);
    drag(20); fireEvent.pointerUp(edge);
    expect(onPaneWidth).toHaveBeenLastCalledWith(WIDTH / 2);
    drag(900); fireEvent.pointerUp(edge);
    expect(onPaneWidth).toHaveBeenLastCalledWith(MIN_WIDTH);
    fireEvent.keyDown(edge, { key: "ArrowLeft" });
    expect(onPaneWidth).toHaveBeenLastCalledWith(424);
    fireEvent.doubleClick(edge);
    expect(onPaneWidth).toHaveBeenLastCalledWith(DEFAULT_WIDTH);
  });
});
