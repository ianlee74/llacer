// The pages of Settings (Settings.tsx has the window around them, and the list they're picked from).
// "This device" ones are kept by the browser or the desktop app's window; the others belong to the
// computer llacer runs on, so other devices can look but not change them.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Accounts } from "./Accounts.tsx";
import { api, passkeys, passkeyUnlock, Unreachable, type AboutResponse, type AccountSourceId, type AiField, type AiSettings, type AiSettingsPatch, type PasskeyUnlockState, type ResearchPatch, type ResearchSchedule, type ResearchSource, type ResearchView, type StartupSettings } from "./api.ts";
import { AddDeviceDialog, UnlockDialog } from "./Dialogs.tsx";
import { inDesktopApp } from "./desktop.ts";
import { GitAccounts } from "./GitAccounts.tsx";
import { DEFAULT_WIDTH } from "./pane.ts";
import { startView, timeStrip } from "./prefs.ts";
import { useMedia } from "./hooks.ts";
import { scheduleName, SOURCE_NAMES } from "./Research.tsx";
import type { Host } from "./Settings.tsx";
import { canSpeak, useReadPrivate } from "./speech.ts";
import { setChoice, useThemeChoice, type ThemeChoice } from "./theme.ts";
import { ManageVaults } from "./Vaults.tsx";
import { VoiceSettings } from "./VoiceSettings.tsx";
import { canStep, DEFAULT as DEFAULT_ZOOM, IS_MAC, setZoom, useZoom, zoomBy } from "./zoom.ts";

export interface PageProps { host: Host }

/** A setting: its name, what it does, and its control on the right. */
function Row({ name, note, children }: { name: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div><b>{name}</b>{note && <p>{note}</p>}</div>
      {children && <div className="set-control">{children}</div>}
    </div>
  );
}

/** Something that's on or off, as a row. */
function SwitchRow({ name, note, on, disabled, onChange }: { name: string; note?: ReactNode; on: boolean; disabled?: boolean; onChange(on: boolean): void }) {
  const id = useId();
  return (
    <div className="set-row">
      <div><label htmlFor={id}><b>{name}</b></label>{note && <p id={`${id}-note`}>{note}</p>}</div>
      <input id={id} type="checkbox" role="switch" className="switch" checked={on} disabled={disabled} aria-describedby={note ? `${id}-note` : undefined} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

/** What a page shows until its settings are here, or why they aren't. */
function Waiting({ error }: { error: string }) {
  return error ? <p className="error" role="alert">{error}</p> : <p>Loading…</p>;
}

// --- This device ---------------------------------------------------------------------------------

const VIEWS = { today: "Today", explore: "Explore", projects: "Projects", health: "Health" };

export function GeneralPage({ host }: PageProps) {
  const view = startView.use();
  const [startup, setStartup] = useState<StartupSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (host.local) api.startup.get().then(setStartup, () => {}); }, [host.local]);
  function start(on: boolean) {
    setBusy(true);
    setError("");
    api.startup.save(on).then(setStartup, (err) => setError(err.message)).finally(() => setBusy(false));
  }
  return (
    <>
      <Row name="Opens on" note={`The view llacer starts on in this ${inDesktopApp() ? "app" : "browser"}.`}>
        <select aria-label="Opens on" value={view} onChange={(e) => startView.set(e.target.value as typeof view)}>
          {Object.entries(VIEWS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </Row>
      {startup?.available && (
        <SwitchRow name="Start at sign-in" note="Starts llacer in the tray when you sign in to this PC, so your other devices can reach it."
          on={startup.on} disabled={busy} onChange={start} />
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {inDesktopApp() && <Row name="Closing the window" note="llacer stays in the tray, so your other devices still reach it. To stop it, use Quit llacer in the tray's menu." />}
    </>
  );
}

const THEMES: [ThemeChoice, string][] = [["system", "System · default"], ["dark", "Dark"], ["light", "Light"]];

export function AppearancePage({ host }: PageProps) {
  const theme = useThemeChoice();
  const zoom = useZoom();
  const strip = timeStrip.use();
  const hovers = useMedia("(hover: hover)");
  return (
    <>
      <fieldset className="themes">
        <legend className="section-label">Theme</legend>
        {THEMES.map(([value, label]) => (
          <label key={value} className="theme-card">
            <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => setChoice(value)} />
            <span className={`theme-look ${value}`} aria-hidden="true">{value !== "system" && <><i /><i /><i /><i /></>}</span>
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <Row name="Zoom" note={hovers && (IS_MAC ? "Also pinch or Ctrl + scroll, or ⌘ + / − / 0." : "Also Ctrl + scroll, or Ctrl + / − / 0.")}>
        <div className="stepper">
          <button type="button" onClick={() => zoomBy(-1)} disabled={!canStep(zoom, -1)} aria-label="Zoom out">−</button>
          <span aria-live="polite">{zoom} %</span>
          <button type="button" onClick={() => zoomBy(1)} disabled={!canStep(zoom, 1)} aria-label="Zoom in">+</button>
        </div>
        <button type="button" className="pill-btn" onClick={() => setZoom(DEFAULT_ZOOM)} disabled={zoom === DEFAULT_ZOOM} aria-label="Reset zoom">Reset</button>
      </Row>
      {!host.phone && (
        <Row name="Assistant pane" note="Remembers its width and whether it was open. Drag its edge to resize it.">
          <button type="button" className="pill-btn" disabled={host.paneWidth === DEFAULT_WIDTH} onClick={() => host.setPaneWidth(DEFAULT_WIDTH)}>Reset width</button>
        </Row>
      )}
      {!host.phone && hovers && (
        <Row name="Time strip" note="The strip of your whole timeline along the bottom of the window. On hover, it comes up when the pointer or the Tab key gets there.">
          <div className="seg" role="group" aria-label="Time strip">
            <button type="button" aria-pressed={strip === "always"} onClick={() => timeStrip.set("always")}>Always</button>
            <button type="button" aria-pressed={strip === "hover"} onClick={() => timeStrip.set("hover")}>On hover</button>
          </div>
        </Row>
      )}
    </>
  );
}

const HOURS = [2, 3, 4, 6, 8, 12, 24];
const every = (h: number) => `After ${h} hour${h === 1 ? "" : "s"}`;

export function NotificationsPage({ host }: PageProps) {
  const { reminders, setReminders } = host.data;
  const { available, on, busy, toggle } = host.notifications;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  function save(hours: number | null) {
    setSaving(true);
    setError("");
    api.reminders.save(hours).then((r) => { setReminders(r); host.changed(); }, (err) => setError(err.message)).finally(() => setSaving(false));
  }
  const hours = reminders?.hours ?? null;
  const choices = hours === null || HOURS.includes(hours) ? HOURS : [...HOURS, hours].sort((a, b) => a - b);
  return (
    <>
      {available
        ? <SwitchRow name="Journal reminders on this device" note="Even with llacer closed." on={on} disabled={busy} onChange={() => void toggle()} />
        : <Row name="On this device" note={inDesktopApp() ? "The desktop app shows reminders as this PC's own notifications, also while it's in the tray." : "This browser can't get notifications from llacer. That takes a secure connection, and a browser that allows them."} />}
      {!reminders ? <Waiting error={host.data.error} /> : (
        <Row name="Remind me to journal" note={<>
          When there's been no entry for a while. {reminders.source === "env" ? `Set by ${reminders.variable}.` : reminders.editable ? "Set on this PC, for all your devices." : "Set on the PC llacer runs on, for all your devices."}
        </>}>
          <select aria-label="Remind me to journal" value={hours ?? ""} disabled={saving || !reminders.editable || reminders.source === "env"} onChange={(e) => save(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Never</option>
            {choices.map((h) => <option key={h} value={h}>{every(h)}</option>)}
          </select>
        </Row>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

export function VoicePage(_: PageProps) {
  const [readPrivate, setReadPrivate] = useReadPrivate();
  return (
    <>
      <VoiceSettings />
      {canSpeak && (
        <SwitchRow name="Read private things aloud" note="In voice mode, on this device. Off, what's private is only shown on the screen." on={readPrivate} onChange={setReadPrivate} />
      )}
    </>
  );
}

// --- The PC llacer runs on -----------------------------------------------------------------------

export function VaultsPage({ host }: PageProps) {
  return <ManageVaults onChanged={host.changed} />;
}

export function PrivacyPage({ host }: PageProps) {
  const { ctx } = host;
  const [dialog, setDialog] = useState<"unlock" | "passkeys" | null>(null);
  const [pk, setPk] = useState<PasskeyUnlockState | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { if (!dialog) passkeyUnlock.state().then(setPk, () => setPk(null)); }, [dialog]);
  if (!ctx) return <Waiting error={host.data.error} />;
  if (ctx.private_tier === "not set up") return <p>The vaults open now have no private data to lock.</p>;
  const open = ctx.private_tier === "unlocked";
  const min = Math.max(1, Math.ceil(ctx.unlock_seconds_left / 60));
  const names = pk?.passkeys.map((p) => p.name) ?? [];
  const canManage = !!pk?.available && passkeys.supported();
  return (
    <>
      <Row name={open ? "Private data is unlocked" : "Private data is locked"}
        note={open ? `It locks again by itself: in ${min} min, or later while you're using llacer.` : "Private entries, private notes and ID numbers stay encrypted until you unlock them."}>
        <button type="button" className={open ? "btn-ghost" : "btn-primary"}
          onClick={() => { if (open) { setError(""); api.lock().then(host.changed, (err) => setError(err.message)); } else setDialog("unlock"); }}>{open ? "Lock now" : "Unlock…"}</button>
      </Row>
      {error && <p className="error" role="alert">{error}</p>}
      <Row name="Unlock with a passkey" note={<>
        {names.length ? `Set up: ${names.join(", ")}.` : "Windows Hello, a phone or a security key, instead of typing the passphrase."}
        {pk && !pk.available && pk.localhost_url && passkeys.supported() && <> Passkeys need a host name: <a href={pk.localhost_url}>open llacer at localhost</a>.</>}
      </>}>
        {canManage && <button type="button" className="btn-ghost" onClick={() => setDialog("passkeys")}>{names.length ? "Manage passkeys…" : "Set one up…"}</button>}
      </Row>
      <Row name="Vault passphrase" note={<>It's how you recover, so keep it somewhere safe. To change it, run <code>llacer passphrase</code> on {host.local ? "this PC" : "the PC"}.</>} />
      {dialog && (
        <UnlockDialog start={dialog === "passkeys" ? "setup" : undefined} access={ctx.access} vaults={ctx.vaults} onClose={() => setDialog(null)}
          onUnlocked={() => { setDialog(null); host.changed(); }} onProgress={host.changed} />
      )}
    </>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

export function DevicesPage({ host }: PageProps) {
  const { ctx, data } = host;
  const [adding, setAdding] = useState(false);
  if (ctx?.access.where === "remote") {
    return (
      <Row name="This device" note={`Signed in with the passkey “${ctx.access.passkey}”. Other devices are added on the PC llacer runs on.`}>
        <button type="button" className="btn-ghost" onClick={host.signOut}>Sign out</button>
      </Row>
    );
  }
  if (!data.devices) return <Waiting error={data.error} />;
  return (
    <>
      {data.origin
        ? (
          <Row name="Add a device" note={<>A phone or laptop signs in with a passkey of its own, at <b>{data.origin.replace(/^https:\/\//, "")}</b>.</>}>
            <button type="button" className="btn-primary" onClick={() => setAdding(true)}>Add a device…</button>
          </Row>
        )
        : <Row name="Add a device" note="A phone reaches llacer through remote access (HTTPS on your own host name, over your VPN), which isn't set up on this PC yet. See docs/remote-access.md, then add the phone from here." />}
      {data.devices.length > 0 && (
        <>
          <h3 className="section-label">Can sign in</h3>
          <ul className="set-list">
            {data.devices.map((d, i) => <li key={i}><b>{d.name}</b> <span className="fine">added {day(d.created)} {d.last_used && ` · last signed in ${day(d.last_used)}`}</span></li>)}
          </ul>
          <p className="fine">To remove one, and sign out its browsers, run <code>llacer passkey remove</code> with its name on this PC.</p>
        </>
      )}
      {adding && data.origin && <AddDeviceDialog origin={data.origin} onClose={() => { setAdding(false); data.reloadDevices(); }} />}
    </>
  );
}

type Choice = [value: string, label: string];

const MODELS: Choice[] = [
  ["claude-fable-5-2", "Fable 5.2: most capable"],
  ["claude-opus-5-6", "Opus 5.6"],
  ["claude-sonnet-5-6", "Sonnet 5.6"],
  ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-haiku-5-5", "Haiku 5.5: fastest"],
];
/** A model in a word or two, for the list: "Sonnet 5.6". */
export const modelName = (id: string): string => (id === "default" ? "Default" : MODELS.find(([m]) => m === id)?.[1].split(":")[0] ?? id);
const EFFORTS: Choice[] = [["low", "Low: quickest"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["max", "Max: thinks hardest"]];
const CLI_DEFAULT: Choice = ["default", "Claude Code's own default"];
const WEB: Choice[] = [["auto", "With my subscription only"], ["on", "Always (API searches are billed)"], ["off", "Never"]];
const OTHER = "\0other";

/** Folders on this PC (git: GitHub too). What the account ones say depends on how they're read. */
const FOLDER_NOTES: Partial<Record<ResearchSource["id"], string>> = {
  git: "Your own commits: dates and messages, not code. Connect GitHub to read repositories that aren't on this PC; add folders for work that isn't pushed or merged yet.",
  photos: "Dates and places from the photos' own data. The pictures aren't sent anywhere.",
  files: "File names, folders and dates. The files aren't opened.",
  contacts: "A Google Contacts export (Export → vCard). It goes into your contact records without an AI reading it.",
};
function sourceNote(s: ResearchSource, apiOnly: boolean): string | undefined {
  if (s.account) return `Read-only, from ${s.account.email}. ${s.id === "google_contacts" ? "Goes into your contact records without an AI reading it." : "Works with any AI model."}`;
  if (!s.connector) return FOLDER_NOTES[s.id];
  return apiOnly
    ? "Not available through your Claude account without Claude Code. Connect Google above to use it with an API key."
    : "Through your Claude account, so only with Claude Code. Connect Google above to use any AI model.";
}

/** Saving research's settings, for the part of a page that shows them. */
function useResearchSave(host: Host) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(patch: ResearchPatch): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      host.data.setResearch(await api.research.save(patch));
      host.changed();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { save, busy, error, setError };
}

export function ResearchPage({ host }: PageProps) {
  const { research: r, setResearch, researchError } = host.data;
  const { save, busy, error, setError } = useResearchSave(host);
  const [line, setLine] = useState("");
  /** A new object each time a source's Reconnect is pressed: Accounts then opens its setup. */
  const [reconnect, setReconnect] = useState<{ source: AccountSourceId }>();
  if (!r) return <Waiting error={researchError} />;
  if (r.unavailable) return <p>{r.unavailable}</p>;
  const pinned = Number(line);
  const reload = () => { api.research.get().then(setResearch, (err: Error) => setError(err.message)); host.changed(); };
  return (
    <>
      <h3 className="section-label">Accounts</h3>
      <Accounts reconnect={reconnect} onChanged={reload} />

      <h3 className="section-label">Sources</h3>
      {r.sources.filter((s) => s.id !== "google_contacts" || s.account).map((s) => (
        <SourceRow key={s.id} s={s} apiOnly={!!r.api_only} canPick={r.can_pick} busy={busy} save={(v) => save({ sources: { [s.id]: v } })} onView={(v) => { setResearch(v); host.changed(); }} onError={setError} onReconnect={(source) => setReconnect({ source })} />
      ))}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="fine">What a source gives goes to the AI model you use, to be summarized, like what you write in a chat, and nowhere else. Contacts aren't sent.</p>

      <h3 className="section-label">When it runs</h3>
      <Row name="Schedule" note="A scheduled run waits while you're using Claude or llacer, and stops at 80% of your Claude limits, so there's room left for your chats.">
        <select aria-label="Schedule" value={r.schedule} disabled={busy} onChange={(e) => void save({ schedule: e.target.value as ResearchSchedule })}>
          {(["nightly", "idle", "manual"] as const).map((x) => <option key={x} value={x}>{x === "nightly" ? "Every night" : scheduleName(x, r.at)}</option>)}
        </select>
        {r.schedule === "nightly" && <input type="time" aria-label="Time" defaultValue={r.at} key={r.at} disabled={busy} onBlur={(e) => { if (e.target.value && e.target.value !== r.at) void save({ at: e.target.value }); }} />}
      </Row>

      <h3 className="section-label">What it adds by itself</h3>
      <Row name={`Adds what it's at least ${r.line.line}% sure of`} note={<>Below that, it asks you. Private and sensitive finds always wait for you.{r.line.tune && ` Now: ${r.line.reason}.`}</>}>
        <form className="set-control" onSubmit={(e) => { e.preventDefault(); void save({ line: pinned, tune: false }).then((ok) => { if (ok) setLine(""); }); }}>
          <input type="number" aria-label="How sure, in percent" min={50} max={100} step={1} placeholder={String(r.line.line)} value={line} disabled={busy} onChange={(e) => setLine(e.target.value)} />
          <button type="submit" className="btn-ghost" disabled={busy || !line || pinned < 50 || pinned > 100}>Set</button>
        </form>
      </Row>
      <SwitchRow name="Tune by itself" note="Keeping most of what it asks about makes it ask less; taking out something it added makes it ask more. Setting the number yourself turns this off."
        on={r.line.tune} disabled={busy} onChange={(tune) => void save({ tune })} />

      <p>Its model, effort and use of API credits are in <button type="button" className="linkbtn" onClick={() => host.openCategory("ai")}>Settings → AI</button>.</p>
    </>
  );
}

function SourceRow({ s, apiOnly, canPick, busy, save, onView, onError, onReconnect }: {
  s: ResearchSource; apiOnly: boolean; canPick: boolean; busy: boolean;
  save(v: { on?: boolean; folders?: string[] }): Promise<boolean>;
  /** Something else changed research: what it looks like now. */
  onView(v: ResearchView): void;
  onError(message: string): void;
  onReconnect(source: AccountSourceId): void;
}) {
  const [typed, setTyped] = useState("");
  // Git: the form a GitHub account is connected with, and what gets the focus after it.
  const [form, setForm] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ to: string } | null>(null);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focus) row.current?.querySelector<HTMLElement>(`[data-focus="${focus.to}"]`)?.focus(); }, [focus]);
  const git = s.id === "git", accounts = s.accounts?.length ?? 0;
  const name = SOURCE_NAMES[s.id];
  /** From an account, llacer's or Claude's: a switch and no folders. */
  const remote = s.connector || !!s.account;
  const off = !!s.connector && apiOnly;
  const expired = s.account?.state === "expired", denied = s.account?.state === "denied";
  const cant = off ? undefined : expired ? "Google sign-in has expired." : denied ? "Not allowed. Reconnect to allow it." : s.problem; // `off`: the note says so
  const add = (folder: string) => save({ folders: [...s.folders, folder] });
  const pick = () => api.research.pickFolder().then(({ folder }) => { if (folder) void add(folder); }, (err: Error) => onError(err.message));
  const folders = (
    <>
      {s.folders.length > 0 && (
        <ul className="set-folders">
          {s.folders.map((f) => <li key={f}><span>{f}</span><button type="button" className="linkbtn" disabled={busy} aria-label={`Remove ${f}`} onClick={() => void save({ folders: s.folders.filter((x) => x !== f) })}>Remove</button></li>)}
        </ul>
      )}
      {!remote && !canPick && (
        <form className="set-addfolder" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void add(typed.trim()).then((ok) => { if (ok) setTyped(""); }); }}>
          <input aria-label={`A folder for ${name}`} placeholder={s.id === "contacts" ? "The folder or .vcf file, with its whole path" : "The folder, with its whole path"} spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
          <button type="submit" className="btn-ghost" disabled={busy || !typed.trim()}>Add</button>
        </form>
      )}
    </>
  );
  return (
    <div className={`set-row${git ? " set-git" : ""}`} role="group" aria-label={name} ref={row}>
      <div>
        <b>{name}</b>
        <p>{sourceNote(s, apiOnly)}</p>
        {cant && <p className="warn">{cant}</p>}
        {!git && folders}
      </div>
      <div className="set-control">
        {(expired || denied) && <button type="button" className="btn-ghost" aria-label={`Reconnect ${name}`} onClick={() => onReconnect(s.id as AccountSourceId)}>Reconnect</button>}
        {git && !form && <button type="button" className="btn-ghost" data-focus="connect" disabled={busy} onClick={() => setForm("new")}>{accounts ? "Connect another…" : "Connect GitHub…"}</button>}
        {!remote && canPick && <button type="button" className="btn-ghost" disabled={busy} aria-label={`Add a folder to ${name}`} onClick={() => void pick()}>Add a folder…</button>}
        {(remote || s.folders.length > 0 || accounts > 0) && (
          <input type="checkbox" role="switch" className="switch" aria-label={`Read ${name}`} checked={s.on} disabled={busy || (off && !s.on)} onChange={(e) => void save({ on: e.target.checked })} />
        )}
      </div>
      {git && <div className="set-wide"><GitAccounts s={s} form={form} setForm={setForm} onView={onView} focus={(to) => setFocus({ to })} />{folders}</div>}
    </div>
  );
}

/** The chat's Claude, then research's: each loads, fails and saves by itself. */
export function AiPage({ host }: PageProps) {
  return <><ChatAi host={host} /><ResearchAi host={host} /></>;
}

/** Research's own model and effort, and whether it may spend API credits. Only on the PC, and only where research can run. */
function ResearchAi({ host }: PageProps) {
  const { research: r, researchError, ai } = host.data;
  const { save, busy, error } = useResearchSave(host);
  if (!host.local || r?.unavailable) return null;
  if (!r) return <><h3>Research</h3><Waiting error={researchError} /></>;
  // One set by hand in research.json, which mustn't look like the default.
  const models: Choice[] = r.model && !MODELS.some(([v]) => v === r.model) ? [...MODELS, [r.model, r.model]] : MODELS;
  const google = r.sources.some((s) => s.account);
  return (
    <>
      <h3>Research</h3>
      <p>For research into your default vault. The choices above are for your chats.</p>
      <Row name="Research model">
        <select aria-label="Research model" value={r.model ?? ""} disabled={busy} onChange={(e) => void save({ model: e.target.value || null })}>
          <option value="">Same as your chats</option>
          {models.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </Row>
      <Row name="Research effort">
        <select aria-label="Research effort" value={r.effort ?? ""} disabled={busy} onChange={(e) => void save({ effort: e.target.value || null })}>
          <option value="">Same as your chats</option>
          {EFFORTS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
      </Row>
      {(r.use_api || (ai && ai.api_key !== "none")) && (
        <SwitchRow name="Use API credits without Claude Code" note={`While Claude Code isn't available, research goes on with your API key, which costs credits.${google ? "" : " Gmail and Calendar need a connected Google account for this."}`}
          on={r.use_api} disabled={busy} onChange={(use_api) => void save({ use_api })} />
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

function ChatAi({ host }: PageProps) {
  const { ai, setAi, aiError } = host.data;
  const engine = host.ctx?.engine;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [key, setKey] = useState("");

  async function save(patch: AiSettingsPatch, done = "Saved. New conversations use it."): Promise<boolean> {
    setBusy(true);
    setError("");
    setNote("");
    try {
      setAi(await api.ai.save(patch));
      setNote(done);
      host.changed();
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

  if (!ai) return <Waiting error={aiError} />;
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

export function AboutPage(_: PageProps) {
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
      {about.newer && about.build === "app" && !about.can_install && <p>Quit llacer, then install the new version over this one: <a href={about.latest!.url} target="_blank" rel="noreferrer">get llacer {about.latest!.version}</a>.</p>}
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
