// Settings → Assistant: the chat's models, effort, web use and API key, saved in the app folder. An
// environment variable (or `--model`) wins over what's saved, so the web app shows it as fixed.
// Changes apply to new conversations, without a restart.
import { readAppConfig, writeAppConfig, type AppConfig } from "../core/app-config.ts";
import { apiKeySource, saveApiKey } from "../core/api-key.ts";
import { API_EFFORTS, DEFAULT_API_EFFORT, DEFAULT_API_MODEL, apiSettings } from "../agent/api.ts";
import { CLAUDE_EFFORTS, DEFAULT_CLAUDE_EFFORT, DEFAULT_CLAUDE_MODEL, claudeSettings } from "../agent/claude-code.ts";
import { WEB_MODES, webSettings } from "../agent/prompts.ts";
import type { AiField, AiSetting, AiSettings } from "../shared/api.ts";

export class AiSettingsError extends Error {}

/** A model id or alias. Never starts with a dash: it becomes a command-line argument. */
const MODEL = /^[a-z0-9][\w.:@\/\[\]-]{0,99}$/i;
const FIELDS: Record<AiField, { variable: string; default: string; ok: (v: string) => boolean; want: string }> = {
  claude_model: { variable: "LLACER_CLAUDE_MODEL", default: DEFAULT_CLAUDE_MODEL, ok: (v) => MODEL.test(v), want: "a model id" },
  claude_effort: { variable: "LLACER_CLAUDE_EFFORT", default: DEFAULT_CLAUDE_EFFORT, ok: (v) => CLAUDE_EFFORTS.includes(v), want: CLAUDE_EFFORTS.join(", ") },
  api_model: { variable: "LLACER_API_MODEL", default: DEFAULT_API_MODEL, ok: (v) => MODEL.test(v) && v !== "default", want: "a model id" },
  api_effort: { variable: "LLACER_API_EFFORT", default: DEFAULT_API_EFFORT, ok: (v) => (API_EFFORTS as readonly string[]).includes(v), want: API_EFFORTS.join(", ") },
  web: { variable: "LLACER_WEB", default: "auto", ok: (v) => (WEB_MODES as readonly string[]).includes(v), want: WEB_MODES.join(", ") },
};
const NAMES = Object.keys(FIELDS) as AiField[];

/** `flagModel`: `llacer serve --model`. */
export function aiSettings(flagModel?: string): Omit<AiSettings, "editable"> {
  const cfg = readAppConfig();
  const claude = claudeSettings({ model: flagModel }), api = apiSettings();
  const now: Record<AiField, string> = {
    claude_model: claude.model, claude_effort: claude.effort, api_model: api.model, api_effort: api.effort, web: webSettings().web ?? "auto",
  };
  const one = (k: AiField): AiSetting => {
    const f = FIELDS[k], saved = cfg[k];
    const source = k === "claude_model" && flagModel ? "flag" : process.env[f.variable]?.trim() ? "env" : saved && f.ok(saved) ? "saved" : "default";
    return { value: now[k], source, default: f.default, variable: f.variable };
  };
  return { ...(Object.fromEntries(NAMES.map((k) => [k, one(k)])) as Record<AiField, AiSetting>), api_key: apiKeySource() };
}

/** Saves what `patch` names; null puts a setting back to its default. All of it, or (when something is wrong) none. */
export async function saveAiSettings(patch: Record<string, unknown>, flagModel?: string): Promise<void> {
  const current = aiSettings(flagModel);
  const next: AppConfig = {};
  for (const k of NAMES) {
    if (!(k in patch)) continue;
    const { source, variable } = current[k];
    if (source === "env" || source === "flag") throw new AiSettingsError(`${source === "flag" ? "--model" : variable} sets this, and wins over Settings. Unset it and restart llacer to change it here.`);
    const v = patch[k];
    if (v === null) { next[k] = undefined; continue; }
    if (typeof v !== "string" || !FIELDS[k].ok(v.trim())) throw new AiSettingsError(`${k} must be ${FIELDS[k].want}.`);
    next[k] = v.trim();
  }
  let key: string | null | undefined;
  if ("api_key" in patch) {
    if (current.api_key === "env") throw new AiSettingsError("ANTHROPIC_API_KEY sets the key, and wins over Settings. Unset it and restart llacer to change it here.");
    key = patch.api_key === null ? null : typeof patch.api_key === "string" ? patch.api_key.trim() : "";
    // Never repeat what was typed: it may be a real key with a slip in it.
    if (key !== null && (!/^sk-ant-[\w-]{10,300}$/.test(key) || key.startsWith("sk-ant-admin"))) throw new AiSettingsError("That doesn't look like a Claude API key (sk-ant-…).");
  }
  if (Object.keys(next).length) await writeAppConfig(next);
  if (key !== undefined) await saveApiKey(key);
}
