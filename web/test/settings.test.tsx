// The Settings dialog: AI settings that save, ones fixed by the environment, the API key, and About's update.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AboutResponse, AiSetting, AiSettings, VoiceSettings } from "../src/api.ts";

const { api } = vi.hoisted(() => ({ api: { ai: { get: vi.fn(), save: vi.fn() }, about: { get: vi.fn(), check: vi.fn(), install: vi.fn(), autoCheck: vi.fn() }, voice: { get: vi.fn(), download: vi.fn(), cancel: vi.fn(), use: vi.fn(), remove: vi.fn(), warm: vi.fn(), transcribe: vi.fn() } } }));
vi.mock("../src/api.ts", async () => ({ ...(await vi.importActual<typeof import("../src/api.ts")>("../src/api.ts")), api }));

import { SettingsDialog, type SettingsTab } from "../src/Settings.tsx";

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
const open = (tab: SettingsTab) => render(<SettingsDialog tab={tab} onTab={vi.fn()} onClose={vi.fn()} />);

describe("SettingsDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.ai.get.mockResolvedValue(ai());
    api.ai.save.mockResolvedValue(ai());
    api.about.get.mockResolvedValue(about());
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
