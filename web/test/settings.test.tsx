// Settings: its list (keyboard, summaries, what a phone or another device gets), leaving it, and its
// pages: AI settings that save or are fixed by the environment, the API key, reminders, the update.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AboutResponse, AiSetting, AiSettings, ContextResponse, ResearchView, VoiceSettings } from "../src/api.ts";

const { api, passkeyUnlock } = vi.hoisted(() => ({
  api: {
    accounts: { get: vi.fn() }, ai: { get: vi.fn(), save: vi.fn() }, about: { get: vi.fn(), check: vi.fn(), install: vi.fn(), autoCheck: vi.fn() },
    voice: { get: vi.fn(), download: vi.fn(), cancel: vi.fn(), use: vi.fn(), remove: vi.fn(), warm: vi.fn(), transcribe: vi.fn() },
    reminders: { get: vi.fn(), save: vi.fn() }, startup: { get: vi.fn(), save: vi.fn() }, devices: vi.fn(), research: { get: vi.fn(), save: vi.fn() }, vaults: { list: vi.fn() }, auth: vi.fn(), lock: vi.fn(),
  },
  passkeyUnlock: { state: vi.fn() },
}));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api, passkeyUnlock }));

import { PHONE } from "../src/hooks.ts";
import { DEFAULT_WIDTH } from "../src/pane.ts";
import { startView, timeStrip } from "../src/prefs.ts";
import { Settings, type SettingsProps } from "../src/Settings.tsx";

const s = (value: string, variable: string, over: Partial<AiSetting> = {}): AiSetting => ({ value, source: "default", default: value, variable, ...over });
const ai = (over: Partial<AiSettings> = {}): AiSettings => ({
  claude_model: s("claude-sonnet-5-5", "LLACER_CLAUDE_MODEL"), claude_effort: s("medium", "LLACER_CLAUDE_EFFORT"),
  api_model: s("claude-sonnet-5-5", "LLACER_API_MODEL"), api_effort: s("medium", "LLACER_API_EFFORT"), web: s("auto", "LLACER_WEB"),
  api_key: "none", editable: true, ...over,
});
const about = (over: Partial<AboutResponse> = {}): AboutResponse => ({ version: "0.1.1", build: "app", newer: false, can_install: true, phase: "idle", auto_check: true, editable: true, ...over });
const voice = (over: Partial<VoiceSettings> = {}): VoiceSettings => ({
  supported: true, ready: false, model: null, engine: { version: "1", bytes: 9_000_000, source: "https://code.example", installed: false }, editable: true,
  models: [
    { id: "one", name: "English", note: "Quick", bytes: 60_000_000, english: true, installed: false, recommended: true, source: "https://models.example" },
    { id: "two", name: "Any language", note: "Slower", bytes: 190_000_000, english: false, installed: false, recommended: false, source: "https://models.example" },
  ], ...over,
});
const research = (over: Partial<ResearchView> = {}): ResearchView => ({
  state: "idle", schedule: "manual", at: "02:00", line: { line: 80, tune: true, reason: "" }, ask: [], ask_total: 0, added: [], added_total: 0,
  locked: false, use_api: false, can_pick: false, sources: [], ...over,
});
const LOCAL = { access: { where: "local" }, private_tier: "locked", unlock_seconds_left: 0, vaults: [{}, {}] } as unknown as ContextResponse;
const REMOTE = { ...LOCAL, access: { where: "remote", passkey: "Maya's phone" } } as unknown as ContextResponse;
const onClose = vi.fn(), onCategory = vi.fn(), onChanged = vi.fn(), signOut = vi.fn(), setPaneWidth = vi.fn();
function Host({ start, ...props }: Partial<SettingsProps> & { start?: string }) {
  const [category, setCategory] = useState(start);
  return (
    <Settings ctx={LOCAL} notifications={{ available: false, on: false, busy: false, toggle: vi.fn() }} paneWidth={DEFAULT_WIDTH} setPaneWidth={setPaneWidth}
      onChanged={onChanged} signOut={signOut} onClose={onClose} category={category} onCategory={(id, replace) => { onCategory(id, replace); setCategory(id); }} {...props} />
  );
}
const open = (start?: string, props: Partial<SettingsProps> = {}) => render(<Host start={start} {...props} />);
const items = () => within(screen.getByRole("navigation", { name: "Settings" })).getAllByRole("button");
const item = (name: string) => items().find((b) => b.firstChild!.textContent === name)!;
const names = () => items().map((b) => b.firstChild!.textContent);
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
/** Media queries that match, for one test. */
const media = (...on: string[]) => vi.spyOn(window, "matchMedia").mockImplementation((q) => ({ matches: on.includes(q), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  api.ai.get.mockResolvedValue(ai());
  api.accounts.get.mockResolvedValue({ accounts: [], providers: { google: { registered: false } }, encrypted: true });
  api.research.get.mockResolvedValue({ unavailable: "Not here.", sources: [] });
  api.ai.save.mockResolvedValue(ai());
  api.about.get.mockResolvedValue(about());
  api.voice.get.mockResolvedValue(voice());
  api.reminders.get.mockResolvedValue({ hours: 4, source: "default", variable: "LLACER_JOURNAL_NUDGE_HOURS", editable: true });
  api.startup.get.mockResolvedValue({ available: false, on: false });
  api.devices.mockResolvedValue({ devices: [] });
  api.vaults.list.mockResolvedValue({ vaults: [] });
  api.auth.mockResolvedValue({ where: "local", signed_in: true, passkeys: 0 });
  passkeyUnlock.state.mockResolvedValue({ available: false, passkeys: [] });
});

describe("Settings", () => {
  it("lists every category on the PC, with how each stands, and opens on the first", async () => {
    open();
    expect(names()).toEqual(["General", "Appearance", "Notifications", "Voice", "Vaults", "Privacy and lock", "AI", "Research", "Devices", "About and updates"]);
    screen.getByRole("group", { name: "This device" });
    screen.getByRole("group", { name: "This PC" });
    expect(title()).toBe("General");
    expect(document.activeElement).toBe(item("General"));
    await waitFor(() => expect(item("AI").textContent).toBe("AISonnet 5.5"));
    expect(item("Vaults").textContent).toBe("Vaults2");
    expect(item("Privacy and lock").textContent).toBe("Privacy and lockLocked");
    expect(item("Devices").textContent).toBe("Devices"); // none: nothing to say
    expect(document.title).toBe("General · llacer settings");
  });

  it("goes through the list with the arrow keys, around its ends, as one stop for Tab", () => {
    open("devices");
    expect(items().filter((b) => b.tabIndex === 0)).toEqual([item("Devices")]);
    const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
    key("ArrowDown");
    expect([title(), document.activeElement]).toEqual(["About and updates", item("About and updates")]);
    key("ArrowDown");
    expect(title()).toBe("General");
    key("End");
    expect(title()).toBe("About and updates");
    key("Home");
    expect(title()).toBe("General");
    expect(item("General").getAttribute("aria-current")).toBe("page");
    expect(onCategory).toHaveBeenLastCalledWith("general", true); // Back doesn't walk through them
  });

  it("an address that names no category shows the first", () => {
    const { unmount } = open("nonsense");
    expect(title()).toBe("General");
    unmount();
    open("constructor"); // nor what every object has
    expect(title()).toBe("General");
  });

  it("the AI page's old address, assistant, still opens it", () => {
    const { unmount } = open("assistant");
    expect([title(), item("AI").getAttribute("aria-current")]).toEqual(["AI", "page"]);
    expect(onCategory).not.toHaveBeenCalled();
    unmount();
    media(PHONE);
    open("assistant", { ctx: REMOTE });
    screen.getByText(/Settings › AI/);
  });

  it("Escape closes it, but not from a field with something in it or under a dialog", async () => {
    open("ai");
    const key = await screen.findByLabelText("API key");
    fireEvent.change(key, { target: { value: "sk-ant-invented" } });
    fireEvent.keyDown(key, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    const over = document.body.appendChild(document.createElement("div"));
    over.setAttribute("aria-modal", "true");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    over.remove();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks before leaving a recovery passphrase that's shown once", () => {
    const { container } = open("vaults");
    const shown = container.querySelector(".set-page")!.appendChild(document.createElement("div"));
    shown.className = "recovery";
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(item("General"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(item("Vaults"), { key: "ArrowDown" });
    expect(title()).toBe("Vaults");
    expect(onClose).not.toHaveBeenCalled();
    const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(unload()).toBe(true); // the window's own close button too
    confirm.mockReturnValue(true);
    fireEvent.click(item("General"));
    expect(title()).toBe("General");
    shown.remove();
    expect(unload()).toBe(false);
  });

  it("on a phone: a short list first, then a page over it, and back to where it was", () => {
    media(PHONE);
    open(undefined, { ctx: REMOTE });
    expect(names()).toEqual(["Appearance", "Notifications", "Voice", "Privacy and lock", "Sign out"]);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    fireEvent.click(item("Voice"));
    expect(onCategory).toHaveBeenLastCalledWith("voice", false);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(screen.queryByRole("navigation")).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(item("Voice"));
    fireEvent.click(item("Sign out"));
    expect(signOut).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "‹ Back to llacer" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("on a phone, an old link to a page it hasn't got says where it is", () => {
    media(PHONE);
    open("vaults", { ctx: REMOTE });
    expect(screen.getByRole("heading").textContent).toBe("This is on the desktop app");
    fireEvent.click(screen.getByRole("button", { name: "All settings here" }));
    expect(names()).toContain("Voice");
  });

  it("a narrow window on the PC still has everything, and a wide one elsewhere all but the vaults", () => {
    media(PHONE);
    const { unmount } = open();
    expect(names()).toHaveLength(10);
    unmount();
    vi.restoreAllMocks();
    open(undefined, { ctx: REMOTE });
    expect(names()).toEqual(["General", "Appearance", "Notifications", "Voice", "Privacy and lock", "AI", "Devices", "About and updates"]);
    screen.getByRole("group", { name: "The PC llacer runs on" });
    expect(api.devices).toHaveBeenCalledTimes(1); // the PC's only
  });
});

describe("the pages of Settings", () => {
  it("General: the first view, and starting at sign-in only where that works", async () => {
    const { unmount } = open("general");
    fireEvent.change(screen.getByLabelText("Opens on"), { target: { value: "health" } });
    expect([startView.read(), localStorage.getItem("llacer.start")]).toEqual(["health", "health"]);
    fireEvent.change(screen.getByLabelText("Opens on"), { target: { value: "today" } });
    expect(localStorage.getItem("llacer.start")).toBeNull();
    await waitFor(() => expect(api.startup.get).toHaveBeenCalled());
    expect(screen.queryByRole("switch")).toBeNull();
    unmount();
    api.startup.get.mockResolvedValue({ available: true, on: false });
    api.startup.save.mockResolvedValue({ available: true, on: true });
    open("general");
    fireEvent.click(await screen.findByRole("switch", { name: "Start at sign-in" }));
    await waitFor(() => expect((screen.getByRole("switch") as HTMLInputElement).checked).toBe(true));
    expect(api.startup.save).toHaveBeenCalledWith(true);
  });

  it("Appearance: theme, zoom, the pane's width and the time strip", () => {
    media("(hover: hover)");
    open("appearance", { paneWidth: 600 });
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(item("Appearance").textContent).toBe("AppearanceLight");
    fireEvent.click(screen.getByRole("radio", { name: "System · default" }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    screen.getByText("110 %");
    fireEvent.click(screen.getByRole("button", { name: "Reset zoom" }));
    screen.getByText("100 %");
    fireEvent.click(screen.getByRole("button", { name: "Reset width" }));
    expect(setPaneWidth).toHaveBeenCalledWith(DEFAULT_WIDTH);
    fireEvent.click(screen.getByRole("button", { name: "On hover" }));
    expect(timeStrip.read()).toBe("hover");
    fireEvent.click(screen.getByRole("button", { name: "Always" }));
    expect(localStorage.getItem("llacer.strip")).toBeNull();
  });

  it("Appearance: no time strip choice where nothing hovers", () => {
    open("appearance");
    expect(screen.queryByRole("group", { name: "Time strip" })).toBeNull();
  });

  it("Notifications: the hours are saved on the PC; fixed by a variable or from another device", async () => {
    api.reminders.save.mockResolvedValue({ hours: null, source: "saved", variable: "LLACER_JOURNAL_NUDGE_HOURS", editable: true });
    const { unmount } = open("notifications");
    const hours = await screen.findByLabelText("Remind me to journal") as HTMLSelectElement;
    expect(hours.value).toBe("4");
    fireEvent.change(hours, { target: { value: "" } });
    await waitFor(() => expect(item("Notifications").textContent).toBe("NotificationsOff"));
    expect(api.reminders.save).toHaveBeenCalledWith(null);
    unmount();
    api.reminders.get.mockResolvedValue({ hours: 5, source: "env", variable: "LLACER_JOURNAL_NUDGE_HOURS", editable: true });
    open("notifications");
    const fixed = await screen.findByLabelText("Remind me to journal") as HTMLSelectElement;
    expect([fixed.disabled, fixed.value]).toEqual([true, "5"]);
    screen.getByText(/Set by LLACER_JOURNAL_NUDGE_HOURS/);
  });

  it("Privacy and lock: locks at once, and unlocking asks", async () => {
    api.lock.mockResolvedValue({});
    const { rerender } = render(<Host start="privacy" ctx={{ ...LOCAL, private_tier: "unlocked", unlock_seconds_left: 700 }} />);
    screen.getByText(/in 12 min/);
    fireEvent.click(screen.getByRole("button", { name: "Lock now" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    rerender(<Host start="privacy" />);
    fireEvent.click(screen.getByRole("button", { name: "Unlock…" }));
    await screen.findByRole("dialog");
  });

  it("Devices: the PC lists them and adds one once remote access is set up; elsewhere it signs out", async () => {
    api.devices.mockResolvedValue({ devices: [{ name: "Maya's phone", created: "2026-01-02T10:00:00Z" }] });
    const { unmount } = open("devices");
    await screen.findByText("Maya's phone");
    screen.getByText(/isn't set up on this PC yet/);
    expect(screen.queryByRole("button", { name: "Add a device…" })).toBeNull();
    unmount();
    api.auth.mockResolvedValue({ where: "local", signed_in: true, passkeys: 1, remote_origin: "https://llacer.example.com" });
    const second = open("devices");
    await screen.findByRole("button", { name: "Add a device…" });
    second.unmount();
    open("devices", { ctx: REMOTE });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalled();
  });

  it("saves a model, the default as null, and one typed in", async () => {
    open("ai");
    const model = await screen.findByLabelText("Model");
    fireEvent.change(model, { target: { value: "claude-opus-5-6" } });
    await waitFor(() => expect(api.ai.save).toHaveBeenLastCalledWith({ claude_model: "claude-opus-5-6" }));
    await screen.findByText(/New conversations use it/);
    fireEvent.change(screen.getByLabelText("Effort"), { target: { value: "" } });
    await waitFor(() => expect(api.ai.save).toHaveBeenLastCalledWith({ claude_effort: null }));
    await screen.findByText(/New conversations use it/);
    fireEvent.change(screen.getByLabelText("Model"), { target: { value: "\0other" } });
    const id = screen.getByLabelText("Model id");
    fireEvent.change(id, { target: { value: "my-model" } });
    fireEvent.submit(id.closest("form")!);
    await waitFor(() => expect(api.ai.save).toHaveBeenLastCalledWith({ claude_model: "my-model" }));
  });

  it("shows what the environment fixes, and can't change it", async () => {
    api.ai.get.mockResolvedValue(ai({ claude_model: s("claude-opus-5-6", "LLACER_CLAUDE_MODEL", { source: "env", default: "claude-sonnet-5-5" }), api_key: "env" }));
    open("ai");
    const model = await screen.findByLabelText("Model") as HTMLSelectElement;
    expect([model.disabled, model.value]).toEqual([true, "claude-opus-5-6"]);
    screen.getByText("Set by LLACER_CLAUDE_MODEL");
    expect(screen.queryByPlaceholderText("sk-ant-…")).toBeNull();
  });

  it("saves an API key and clears what was typed", async () => {
    open("ai");
    const key = await screen.findByLabelText("API key") as HTMLInputElement;
    expect(key.type).toBe("password");
    fireEvent.change(key, { target: { value: "sk-ant-invented" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(api.ai.save).toHaveBeenCalledWith({ api_key: "sk-ant-invented" }));
    await waitFor(() => expect(key.value).toBe(""));
  });

  it("AI: research's model and effort show what's saved, and save apart from the chat's", async () => {
    api.research.get.mockResolvedValue(research({ model: "claude-opus-5-6", effort: "high" }));
    api.research.save.mockImplementation(async (patch) => research({ model: "claude-opus-5-6", effort: "high", ...patch }));
    open("ai");
    screen.getByText(/answers your chats and does research/);
    const list = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;
    await screen.findByLabelText("Research model");
    expect([list("Research model").value, list("Research effort").value]).toEqual(["claude-opus-5-6", "high"]);
    fireEvent.change(list("Research model"), { target: { value: "claude-haiku-5-5" } });
    await waitFor(() => expect(api.research.save).toHaveBeenLastCalledWith({ model: "claude-haiku-5-5" }));
    await waitFor(() => expect([list("Research model").value, list("Research model").disabled]).toEqual(["claude-haiku-5-5", false]));
    fireEvent.change(list("Research effort"), { target: { value: "" } });
    await waitFor(() => expect(api.research.save).toHaveBeenLastCalledWith({ effort: null }));
    await waitFor(() => expect(list("Research effort").disabled).toBe(false));
    fireEvent.change(list("Research model"), { target: { value: "" } });
    await waitFor(() => expect(api.research.save).toHaveBeenLastCalledWith({ model: null }));
    await waitFor(() => expect(list("Research model").selectedOptions[0].textContent).toBe("Same as your chats"));
    expect(api.ai.save).not.toHaveBeenCalled();
  });

  it("AI: a research model that isn't in the list shows as itself", async () => {
    api.research.get.mockResolvedValue(research({ model: "my-model" }));
    open("ai");
    const model = await screen.findByLabelText("Research model") as HTMLSelectElement;
    expect([model.value, model.selectedOptions[0].textContent]).toEqual(["my-model", "my-model"]);
  });

  it("AI: research may use API credits once there's a key, and can always be turned off", async () => {
    const credits = () => screen.queryByRole("switch", { name: "Use API credits without Claude Code" }) as HTMLInputElement | null;
    api.research.get.mockResolvedValue(research());
    api.research.save.mockResolvedValue(research({ use_api: true }));
    api.ai.save.mockResolvedValue(ai({ api_key: "saved" }));
    const { unmount } = open("ai");
    await screen.findByLabelText("Research model");
    const key = await screen.findByLabelText("API key");
    expect(credits()).toBeNull();
    fireEvent.change(key, { target: { value: "sk-ant-invented" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(credits()?.checked).toBe(false)); // without a reload
    fireEvent.click(credits()!);
    await waitFor(() => expect(credits()!.checked).toBe(true));
    expect(api.research.save.mock.calls).toEqual([[{ use_api: true }]]);
    unmount();
    api.research.get.mockResolvedValue(research({ use_api: true })); // the key is gone since
    open("ai");
    await waitFor(() => expect(credits()?.checked).toBe(true));
  });

  it("AI: says Gmail and Calendar need a connected account to go on with an API key, until there's one", async () => {
    api.research.get.mockResolvedValue(research({ use_api: true }));
    const { unmount } = open("ai");
    await screen.findByText(/Gmail and Calendar need a connected Google account for this/);
    unmount();
    api.research.get.mockResolvedValue(research({ use_api: true, sources: [{ id: "gmail", on: true, folders: [], account: { id: "a1", email: "maya@example.com", state: "ok" } }] as unknown as ResearchView["sources"] }));
    open("ai");
    await screen.findByText(/research goes on with your API key/);
    expect(screen.queryByText(/need a connected Google account/)).toBeNull();
  });

  it("AI: no Research section on another device, or where research can't run", async () => {
    const { unmount } = open("ai", { ctx: REMOTE });
    await screen.findByLabelText("Model");
    screen.getByText(/can only be changed on the PC llacer runs on\./, { selector: ".set-lead" });
    expect(screen.queryByRole("heading", { name: "Research" })).toBeNull();
    expect(api.research.get).not.toHaveBeenCalled();
    unmount();
    open("ai"); // unavailable, as beforeEach has it
    const model = await screen.findByLabelText("Model") as HTMLSelectElement;
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Research" })).toBeNull());
    expect(model.disabled).toBe(false);
  });

  it("AI: the chat's part and research's fail by themselves", async () => {
    const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);
    api.research.get.mockResolvedValue(research());
    api.research.save.mockRejectedValue(new Error("Not saved."));
    const first = open("ai");
    fireEvent.change(await screen.findByLabelText("Research model"), { target: { value: "claude-opus-5-6" } });
    await waitFor(() => expect(alerts()).toEqual(["Not saved."]));
    expect((screen.getByLabelText("Research model") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Model") as HTMLSelectElement).disabled).toBe(false);
    first.unmount();
    api.research.get.mockRejectedValue(new Error("No research."));
    const second = open("ai");
    expect((await screen.findByLabelText("Model") as HTMLSelectElement).disabled).toBe(false);
    await waitFor(() => expect(alerts()).toEqual(["No research."]));
    screen.getByRole("heading", { name: "Research" });
    second.unmount();
    api.research.get.mockResolvedValue(research());
    api.ai.get.mockRejectedValue(new Error("No AI."));
    open("ai");
    expect((await screen.findByLabelText("Research model") as HTMLSelectElement).disabled).toBe(false);
    await waitFor(() => expect(alerts()).toEqual(["No AI."]));
  });

  it("Research links to the AI page, and the keyboard goes along", async () => {
    api.research.get.mockResolvedValue(research());
    open("research");
    fireEvent.click(await screen.findByRole("button", { name: "Settings → AI" }));
    expect(title()).toBe("AI");
    expect(onCategory).toHaveBeenLastCalledWith("ai", true);
    expect(document.activeElement).toBe(item("AI"));
  });

  it("checks for updates, then updates", async () => {
    api.about.check.mockResolvedValue(about({ newer: true, latest: { version: "0.2.0", url: "https://example.com" } }));
    api.about.install.mockResolvedValue(about({ phase: "downloading", progress: 0.5, latest: { version: "0.2.0", url: "https://example.com" } }));
    open("about");
    await screen.findByText("0.1.1");
    expect(screen.queryByRole("button", { name: "Update and restart" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update and restart" }));
    await screen.findByText("Downloading llacer 0.2.0…");
  });

  it("on another device, shows the version without the buttons", async () => {
    api.about.get.mockResolvedValue(about({ editable: false }));
    open("about");
    await screen.findByText("0.1.1");
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
  });

  it("Voice: says what a download brings and from where, and downloads only when asked", async () => {
    api.voice.get.mockResolvedValue(voice());
    api.voice.download.mockResolvedValue(voice({ downloading: { model: "one", progress: 0.4, checking: false } }));
    api.voice.cancel.mockResolvedValue(voice());
    open("voice");
    await screen.findByText(/60 MB/);
    screen.getByText(/isn't set up yet/);
    expect((screen.getByText("Hugging Face") as HTMLAnchorElement).href).toBe("https://models.example/");
    expect(api.voice.download).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Download English" }));
    expect(api.voice.download).toHaveBeenCalledWith("one");
    const bar = await screen.findByRole("progressbar") as HTMLProgressElement;
    expect(bar.value).toBe(0.4);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
  });

  it("Voice: chooses and deletes models, and from another device only shows them", async () => {
    vi.stubGlobal("isSecureContext", true);
    const both = voice().models.map((m) => ({ ...m, installed: true }));
    const has = voice({ ready: true, model: "one", models: both, engine: { ...voice().engine, installed: true } });
    api.voice.get.mockResolvedValue(has);
    api.voice.use.mockResolvedValue({ ...has, model: "two" });
    api.voice.remove.mockResolvedValue(has);
    const { unmount } = open("voice");
    fireEvent.click(await screen.findByRole("button", { name: "Use" }));
    await waitFor(() => expect(api.voice.use).toHaveBeenCalledWith("two"));
    fireEvent.click(screen.getByRole("button", { name: "Delete Any language" }));
    expect(api.voice.remove).toHaveBeenCalledWith("two");
    unmount();
    api.voice.get.mockResolvedValue({ ...has, editable: false });
    open("voice");
    await screen.findByText(/on the PC llacer runs on, with Whisper/);
    expect(screen.queryByRole("button", { name: /Delete|Use|Download/ })).toBeNull();
    vi.unstubAllGlobals();
  });
});
