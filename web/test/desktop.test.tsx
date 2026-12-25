// What the desktop app's menu and tray ask of the page, and leaving Settings while a new vault's
// recovery passphrase shows, by a command or by Back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { runCommand, usePageCommands, type PageCommand } from "../src/desktop.ts";
import { formatRoute, useRoute, type Route } from "../src/router.ts";

const put = (set: (el: HTMLElement) => void) => { const el = document.createElement("div"); set(el); document.body.append(el); return el; };
const showPassphrase = () => put((el) => { el.className = "recovery"; });
const openDialog = () => put((el) => { el.setAttribute("aria-modal", "true"); });
const answer = (leave: boolean) => vi.spyOn(window, "confirm").mockReturnValue(leave);

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

describe("a command from the desktop app", () => {
  const today: Route = { view: "today" }, vaults: Route = { view: "settings", category: "vaults" };
  /** What it did, in order. */
  function run(c: PageCommand, route: Route, narrow = false) {
    const did: unknown[][] = [];
    const note = (name: string) => (...args: unknown[]) => { did.push([name, ...args]); };
    runCommand(c, route, narrow, { openSettings: note("open"), toCategory: note("to"), closeSettings: note("close"), newChat: note("new"), zoom: note("zoom") });
    return did;
  }

  it("opens Settings from another view, on a category or none", () => {
    expect(run("settings:", today)).toEqual([["open", undefined]]);
    expect(run("settings:about", today)).toEqual([["open", "about"]]);
  });

  it("with Settings showing, goes to a category, and otherwise changes nothing", () => {
    expect(run("settings:", vaults)).toEqual([]);
    expect(run("settings:vaults", vaults)).toEqual([]);
    expect(run("settings:about", vaults)).toEqual([["to", "about", true]]);
    expect(run("settings:about", vaults, true)).toEqual([["to", "about", false]]); // narrow: Back goes to where it was
  });

  it("starts a chat, from Settings once that's closed", () => {
    expect(run("new-chat", today)).toEqual([["new"]]);
    expect(run("new-chat", vaults)).toEqual([["close"], ["new"]]);
  });

  it("zooms, whatever is showing", () => {
    openDialog();
    expect([run("zoom-in", today), run("zoom-out", vaults), run("zoom-reset", vaults)]).toEqual([[["zoom", 1]], [["zoom", -1]], [["zoom", 0]]]);
  });

  it("asks before leaving a recovery passphrase", () => {
    showPassphrase();
    const confirm = answer(false);
    expect([run("settings:about", vaults), run("new-chat", vaults)]).toEqual([[], []]);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect([run("settings:", vaults), run("settings:vaults", vaults)]).toEqual([[], []]);
    expect(confirm).toHaveBeenCalledTimes(2); // those don't leave it
    confirm.mockReturnValue(true);
    expect(run("settings:about", vaults)).toEqual([["to", "about", true]]);
    expect(run("new-chat", vaults)).toEqual([["close"], ["new"]]);
  });

  it("leaves what's under a dialog alone, without asking", () => {
    showPassphrase();
    openDialog();
    const confirm = answer(true);
    expect([run("settings:", today), run("settings:about", today), run("settings:about", vaults), run("new-chat", vaults)]).toEqual([[], [], [], []]);
    expect(confirm).not.toHaveBeenCalled();
    expect(run("new-chat", today)).toEqual([["new"]]); // as before
  });

  it("arrives as an event", () => {
    const on = vi.fn();
    const { unmount } = renderHook(() => usePageCommands(on));
    const send = () => window.dispatchEvent(new CustomEvent("llacer:command", { detail: "settings:about" }));
    send();
    unmount();
    send();
    expect(on.mock.calls).toEqual([["settings:about"]]);
  });
});

describe("Back with Settings showing", () => {
  const settings: Route = { view: "settings", category: "vaults" };
  beforeEach(() => { history.replaceState(null, "", "/health"); });
  function start() {
    const { result } = renderHook(() => useRoute());
    act(() => result.current[1](settings));
    return () => [formatRoute(result.current[0]), location.pathname];
  }
  /** Back, once the browser has gone there. */
  async function back() {
    const popped = new Promise((r) => window.addEventListener("popstate", r, { once: true }));
    await act(async () => { history.back(); await popped; });
  }

  it("goes back without asking when nothing would be lost", async () => {
    const at = start(), confirm = answer(false);
    await back();
    expect(at()).toEqual(["/health", "/health"]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks over a recovery passphrase: staying puts the address back, and leaving goes", async () => {
    const at = start(), confirm = answer(false);
    showPassphrase();
    await back();
    expect(at()).toEqual(["/settings/vaults", "/settings/vaults"]);
    await back(); // and there's still a step to go back through
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(at()).toEqual(["/settings/vaults", "/settings/vaults"]);
    confirm.mockReturnValue(true);
    await back();
    await waitFor(() => expect(at()).toEqual(["/health", "/health"]));
  });

  it("doesn't ask when only something over the view closes", async () => {
    const at = start(), confirm = answer(false);
    showPassphrase();
    history.pushState({ depth: 2, over: true }, ""); // as phone/back.ts does
    await back();
    expect(at()).toEqual(["/settings/vaults", "/settings/vaults"]);
    expect(confirm).not.toHaveBeenCalled();
  });
});
