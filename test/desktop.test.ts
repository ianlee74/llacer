// The desktop app's parts that don't need Electron: where the window opens, and its menus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_SIZE, SETTINGS_SIZE, nextState, placeWindow, readState, writeState, type Bounds } from "../desktop/src/window-state.ts";
import { appMenu, contextMenu, settingsCategory, type Clicked, type Item, type PageCommand } from "../desktop/src/menus.ts";

const main: Bounds = { x: 0, y: 0, width: 1920, height: 1040 };
const second: Bounds = { x: -1280, y: 100, width: 1280, height: 984 };

test("the window opens where it was, while a screen is still there", () => {
  assert.deepEqual(placeWindow(undefined, [main]), DEFAULT_SIZE);
  assert.deepEqual(placeWindow(undefined, [main], SETTINGS_SIZE), { width: 1100, height: 720 }, "the Settings window has its own size");
  const right = { x: 300, y: 80, width: 1400, height: 900 };
  assert.deepEqual(placeWindow(right, [main]), right);
  const left = { x: -1200, y: 150, width: 1000, height: 800 };
  assert.deepEqual(placeWindow(left, [main, second]), left, "on the second screen");
  assert.deepEqual(placeWindow(left, [main]), { width: 1000, height: 800 }, "the second screen is gone: only the size, centered");
  assert.deepEqual(placeWindow({ ...right, x: 1880 }, [main]), { width: 1400, height: 900 }, "a sliver isn't enough to grab");
  assert.deepEqual(placeWindow({ ...right, y: -400 }, [main]), { width: 1400, height: 900 }, "nor is a window whose top bar is off the screen");
  assert.deepEqual(placeWindow({ x: -8, y: -8, width: 1936, height: 1056 }, [main]), { x: -8, y: -8, width: 1920, height: 1040 }, "never larger than the screen");
});

test("the window's place survives a round trip; a broken file is no place", async () => {
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), "llacer-window-")), "window.json");
  assert.equal(readState(file), null);
  const state = { bounds: { x: 10, y: 20, width: 900, height: 700 }, maximized: true };
  writeState(file, state);
  assert.deepEqual(readState(file), state);
  for (const junk of ["", "{", "null", "{}", '{"bounds":{"x":1,"y":2,"width":"wide","height":3}}', '{"bounds":{"x":1,"y":2,"width":0,"height":3}}']) {
    await writeFile(file, junk);
    assert.equal(readState(file), null, junk);
  }
});

test("a scaled display's rounding doesn't make the window creep", () => {
  const before = { bounds: { x: 140, y: 90, width: 1100, height: 760 }, maximized: false };
  assert.deepEqual(nextState(before, { bounds: { x: 140, y: 90, width: 1104, height: 763 }, maximized: true }), { ...before, maximized: true });
  const moved = { bounds: { x: 200, y: 90, width: 1100, height: 760 }, maximized: false };
  assert.deepEqual(nextState(before, moved), moved);
  assert.deepEqual(nextState(null, moved), moved);
});

const find = (items: Item[], label: string): Item => items.flatMap((i) => [i, ...(i.submenu ?? [])]).find((i) => i.label === label)!;

test("the application menu asks the page, and leaves the zoom keys to it", () => {
  const asked: PageCommand[] = [];
  const quits: string[] = [];
  const opened: (string | undefined)[] = [];
  const a = { page: (c: PageCommand) => { asked.push(c); }, settings: (c?: string) => { opened.push(c); }, journal() {}, openInBrowser() {}, showLog() {}, quit: () => { quits.push("quit"); } };
  const menu = appMenu(a);
  assert.deepEqual(menu.map((m) => m.label), ["&File", "&Edit", "&View", "&Window", "&Help"]);
  for (const l of ["New chat", "Settings…", "Zoom in", "Zoom out", "Actual size", "About llacer"]) find(menu, l).click!();
  assert.deepEqual(asked, ["new-chat", "zoom-in", "zoom-out", "zoom-reset"]);
  assert.deepEqual(opened, [undefined, "about"], "Settings has a window of its own, whatever the page is doing");
  assert.equal(find(menu, "Settings…").accelerator, "CmdOrCtrl+,");
  for (const l of ["Zoom in", "Zoom out", "Actual size"]) assert.equal(find(menu, l).registerAccelerator, false, l);
  find(menu, "Quit llacer").click!();
  assert.deepEqual(quits, ["quit"], "through the clean stop, not Electron's own quit");
  assert.equal(appMenu(a, true)[0].label, "llacer", "a Mac has the app's own menu first");
});

test("a page asks for the Settings window by opening one of its addresses", () => {
  const at = (p: string) => settingsCategory(`http://localhost:4823${p}`);
  assert.deepEqual([at("/settings"), at("/settings/"), at("/settings/about"), at("/settings/about?x=1")], ["", "", "about", "about"]);
  for (const other of ["/", "/today", "/settingsx", "/settings/a/b", "/settings/%22", "/explore/settings"]) assert.equal(at(other), null, other);
  assert.equal(settingsCategory("not an address"), null);
});

test("right-click menus: fields, selected text and links", () => {
  const none: Clicked = { isEditable: false, selectionText: "", linkURL: "", misspelledWord: "", dictionarySuggestions: [], editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } };
  const did: string[] = [];
  const act = { replaceMisspelling: (w: string) => { did.push(`spell ${w}`); }, copyText: (t: string) => { did.push(`copy ${t}`); }, openExternal: (u: string) => { did.push(`open ${u}`); } };
  const ours = (u: string) => u.startsWith("http://localhost:4823/");
  const menu = (p: Partial<Clicked>) => contextMenu({ ...none, ...p }, act, ours);
  const names = (items: Item[]) => items.map((i) => i.label ?? i.role ?? i.type);

  assert.deepEqual(menu({}), [], "nothing to offer, no menu");
  assert.deepEqual(names(menu({ selectionText: "some words" })), ["copy"]);
  const field = menu({ isEditable: true, misspelledWord: "canoo", dictionarySuggestions: ["canoe"] });
  assert.deepEqual(names(field), ["canoe", "separator", "cut", "copy", "paste", "selectAll"]);
  assert.equal(field[2].enabled, false, "nothing selected, nothing to cut");
  field[0].click!();
  const link = menu({ linkURL: "https://example.com/a" });
  assert.deepEqual(names(link), ["Open link in browser", "Copy link"]);
  for (const i of link) i.click!();
  assert.deepEqual(did, ["spell canoe", "open https://example.com/a", "copy https://example.com/a"]);
  assert.deepEqual(names(menu({ linkURL: "http://localhost:4823/today" })), ["Copy link"], "llacer's own page isn't signed in to in the browser");
  assert.deepEqual(menu({ linkURL: "file:///C:/x.exe" }), [], "never hands the system anything but web, mail and phone links");
});
