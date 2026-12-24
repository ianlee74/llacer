// The Settings dialog, from the masthead's gear: AI (which Claude the chat uses, how hard it thinks,
// the web, the API key), Voice (VoiceSettings.tsx) and About (this copy's version, and updating it).
// They belong to the computer llacer runs on, so other devices can look but not change them.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, Unreachable, type AboutResponse, type AiField, type AiSettings, type AiSettingsPatch, type ContextResponse } from "./api.ts";
import { Modal } from "./Dialogs.tsx";
import { VoiceSettings } from "./VoiceSettings.tsx";

export type SettingsTab = "ai" | "voice" | "about";
type Choice = [value: string, label: string];

const MODELS: Choice[] = [
  ["claude-fable-5-2", "Fable 5.2: most capable"],
  ["claude-opus-5-6", "Opus 5.6"],
  ["claude-sonnet-5-6", "Sonnet 5.6"],
  ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-haiku-5-5", "Haiku 5.5: fastest"],
];
const EFFORTS: Choice[] = [["low", "Low: quickest"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["max", "Max: thinks hardest"]];
const CLI_DEFAULT: Choice = ["default", "Claude Code's own default"];
const WEB: Choice[] = [["auto", "With my subscription only"], ["on", "Always (API searches are billed)"], ["off", "Never"]];
const OTHER = "\0other";

export function SettingsDialog({ tab, onTab, engine, onClose }: {
  tab: SettingsTab; onTab(tab: SettingsTab): void; engine?: ContextResponse["engine"]; onClose(): void;
}) {
  return (
    <Modal label="Settings" onClose={onClose} className="settings-dialog">
      <h2>Settings</h2>
      <div className="seg" role="group" aria-label="Settings section">
        <button type="button" aria-pressed={tab === "ai"} onClick={() => onTab("ai")}>AI</button>
        <button type="button" aria-pressed={tab === "voice"} onClick={() => onTab("voice")}>Voice</button>
        <button type="button" aria-pressed={tab === "about"} onClick={() => onTab("about")}>About</button>
      </div>
      {tab === "ai" ? <Ai engine={engine} /> : tab === "voice" ? <VoiceSettings /> : <About />}
      <div className="row"><button type="button" className="btn-ghost" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

function Ai({ engine }: { engine?: ContextResponse["engine"] }) {
  const [ai, setAi] = useState<AiSettings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [key, setKey] = useState("");
  useEffect(() => { api.ai.get().then(setAi, (err) => setError(err.message)); }, []);

  async function save(patch: AiSettingsPatch, done = "Saved. New conversations use it."): Promise<boolean> {
    setBusy(true);
    setError("");
    setNote("");
    try {
      setAi(await api.ai.save(patch));
      setNote(done);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function saveKey(e: FormEvent) {
    e.preventDefault();
    if (key.trim() && await save({ api_key: key.trim() }, "Key saved on this PC.")) setKey("");
  }

  if (!ai) return error ? <p className="error" role="alert">{error}</p> : <p>Loading…</p>;
  const pick = (field: AiField, label: string, choices: Choice[], custom = false) => (
    <Pick key={field} label={label} setting={ai[field]} choices={choices} custom={custom} disabled={busy || !ai.editable} onSave={(v) => void save({ [field]: v })} />
  );
  return (
    <div className="settings-pane">
      {!ai.editable && <p>These can only be changed on the PC llacer runs on.</p>}
      <h3>Claude Code (your subscription)</h3>
      {engine && <p>{engine.ok ? `Ready${engine.reason ? `: ${engine.reason}` : "."}` : `Not available: ${engine.reason ?? "llacer's worker isn't running."}`}</p>}
      <div className="pair">
        {pick("claude_model", "Model", [CLI_DEFAULT, ...MODELS], true)}
        {pick("claude_effort", "Effort", [CLI_DEFAULT, ...EFFORTS])}
      </div>
      {pick("web", "Search the web", WEB)}
      <h3>API key (fallback)</h3>
      <p>Used only while Claude Code isn't available. It spends API credits, so llacer asks first in each conversation.</p>
      {ai.api_key === "env" && <p>The key is set by the <code>ANTHROPIC_API_KEY</code> environment variable.</p>}
      {ai.api_key === "saved" && (
        <p>A key is saved on this PC. {ai.editable && <button type="button" className="linkbtn" disabled={busy} onClick={() => void save({ api_key: null }, "Key removed.")}>Remove it</button>}</p>
      )}
      {ai.api_key === "none" && !ai.editable && <p>No key is set.</p>}
      {ai.api_key !== "env" && ai.editable && (
        <form className="inline-form" onSubmit={saveKey}>
          <label className="field">{ai.api_key === "saved" ? "Replace the key" : "API key"}
            <input type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} />
          </label>
          <div className="row"><button type="submit" className="btn-primary" disabled={busy || !key.trim()}>Save key</button></div>
        </form>
      )}
      {ai.api_key !== "none" && (
        <div className="pair">
          {pick("api_model", "API model", MODELS, true)}
          {pick("api_effort", "API effort", EFFORTS)}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <p role="status">{note}</p>
    </div>
  );
}

/** One setting as a list: its default first, then the choices, then (for models) one typed in. */
function Pick({ label, setting, choices, custom, disabled, onSave }: {
  label: string; setting: AiSettings[AiField]; choices: Choice[]; custom: boolean; disabled: boolean; onSave(value: string | null): void;
}) {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const fixed = setting.source === "env" || setting.source === "flag";
  const nameOf = (v: string) => choices.find(([c]) => c === v)?.[1] ?? v;
  const rest = choices.filter(([v]) => v !== setting.default);
  const isDefault = setting.value === setting.default;
  if (!isDefault && !rest.some(([v]) => v === setting.value)) rest.push([setting.value, setting.value]);
  return (
    <div className="field">
      <label className="field">{label}
        <select value={typing ? OTHER : isDefault ? "" : setting.value} disabled={disabled || fixed}
          onChange={(e) => {
            const v = e.target.value;
            setTyping(v === OTHER);
            if (v !== OTHER) onSave(v || null);
          }}>
          <option value="">{nameOf(setting.default)} (default)</option>
          {rest.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
          {custom && <option value={OTHER}>Another model…</option>}
        </select>
      </label>
      {typing && (
        <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) { onSave(text.trim()); setTyping(false); } }}>
          <input aria-label={`${label} id`} placeholder="Model id, then Enter" value={text} onChange={(e) => setText(e.target.value)} autoFocus spellCheck={false} />
        </form>
      )}
      {fixed && <span className="fine">Set by {setting.source === "flag" ? "the --model option" : setting.variable}</span>}
    </div>
  );
}

/** How often About asks while llacer checks, downloads or restarts. */
const POLL_MS = 1000;

function About() {
  const [about, setAbout] = useState<AboutResponse | null>(null);
  const [error, setError] = useState("");
  const [restarting, setRestarting] = useState(false);
  const working = !!about && about.phase !== "idle";

  useEffect(() => { api.about.get().then(setAbout, (err) => setError(err.message)); }, []);
  // The server goes away while the new version is installed; once it's back, the page is from the old one.
  useEffect(() => {
    if (!working && !restarting) return;
    const t = setInterval(() => {
      api.about.get().then((a) => {
        if (restarting && a.phase === "idle") location.reload();
        else setAbout(a);
      }, (err) => { if (err instanceof Unreachable) setRestarting(true); });
    }, POLL_MS);
    return () => clearInterval(t);
  }, [working, restarting]);

  const run = (what: Promise<AboutResponse>) => { setError(""); what.then(setAbout, (err) => setError(err.message)); };
  function check() {
    setAbout((a) => a && { ...a, phase: "checking", error: undefined });
    run(api.about.check());
  }

  if (!about) return error ? <p className="error" role="alert">{error}</p> : <p>Loading…</p>;
  let status: ReactNode = null;
  if (restarting || about.phase === "installing") status = "Installing. llacer closes and opens again by itself…";
  else if (about.phase === "downloading") status = `Downloading llacer ${about.latest?.version}…`;
  else if (about.phase === "checking") status = "Checking for updates…";
  else if (about.newer) status = `llacer ${about.latest!.version} is available.`;
  else if (about.latest && about.version) status = "You have the latest version.";
  return (
    <div className="settings-pane">
      <dl>
        <dt>Version</dt><dd>{about.version ?? "unknown"}{about.build === "source" && " (run from source)"}</dd>
        {about.latest && <><dt>Latest</dt><dd>{about.latest.version}{about.latest.published && `, ${new Date(about.latest.published).toLocaleDateString()}`} · <a href={about.latest.url} target="_blank" rel="noreferrer">What's new</a></dd></>}
        {about.checked_at && <><dt>Checked</dt><dd>{new Date(about.checked_at).toLocaleString()}</dd></>}
      </dl>
      <p role="status">{status}</p>
      {about.phase === "downloading" && <progress value={about.progress ?? 0} max={1} aria-label="Download" />}
      {(error || about.error) && <p className="error" role="alert">{error || about.error}</p>}
      {about.newer && about.build === "source" && <p>This copy runs from source: update it with <code>git pull</code> (or a new container image).</p>}
      {about.editable && (
        <div className="row">
          <button type="button" className="btn-ghost" disabled={working || restarting} onClick={check}>Check for updates</button>
          {about.newer && about.can_install && <button type="button" className="btn-primary" disabled={working || restarting} onClick={() => run(api.about.install())}>Update and restart</button>}
        </div>
      )}
      {about.editable && about.build === "app" && (
        <label className="check"><input type="checkbox" checked={about.auto_check} onChange={(e) => run(api.about.autoCheck(e.target.checked))} /> Check for updates once a day</label>
      )}
    </div>
  );
}
