// Settings: a list of categories, and the picked one's page beside it (SettingsPages.tsx). It takes the
// app's place at /settings/<category> (App.tsx), in a browser and in the desktop app. In a narrow window
// the list comes first and a page covers it. A phone gets a short list: what's about the PC is set there.
//
// Adding a category is an entry in CATEGORIES: a page, who sees it, and a few words on how it
// stands for the list. A summary only ever says something true: none is better than a guess.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, type AiSettings, type ContextResponse, type DevicesResponse, type ReminderSettings, type ResearchView } from "./api.ts";
import { inDesktopApp } from "./desktop.ts";
import { PHONE, useMedia } from "./hooks.ts";
import { losing, mayLeave } from "./leaving.ts";
import { OnDesktop } from "./phone/OnDesktop.tsx";
import { needsVoiceSetup, useListensWith } from "./speech.ts";
import { tellOthers } from "./sync.ts";
import { useThemeChoice } from "./theme.ts";
import { AboutPage, AiPage, AppearancePage, DevicesPage, GeneralPage, modelName, NotificationsPage, PrivacyPage, ResearchPage, VaultsPage, VoicePage, type PageProps } from "./SettingsPages.tsx";

/** What the app gives it. */
export interface SettingsProps {
  ctx: ContextResponse | null;
  /** This device's journal reminders (usePush). */
  notifications: { available: boolean; on: boolean; busy: boolean; toggle(): unknown };
  paneWidth: number;
  setPaneWidth(width: number): void;
  /** Something kept on the PC changed: ask again. */
  onChanged(): void;
  signOut(): void;
}
/** What a page gets: that, and what the list's summaries need too. */
export interface Host extends Omit<SettingsProps, "onChanged"> {
  local: boolean;
  /** Another device, with a phone's width. */
  phone: boolean;
  /** onChanged, here and in llacer's other windows. */
  changed(): void;
  /** Goes to another category, as picking it in the list does. */
  openCategory(id: string): void;
  data: Data;
  /** For the summaries. */
  theme: string;
  listens: string | undefined;
}

interface Category {
  id: string;
  label: string;
  /** Under "This device", under the PC's name, or at the foot of the list. */
  group: "device" | "pc" | "foot";
  /** The line under the page's title. */
  lead(h: Host): ReactNode;
  /** Left out where it returns false. */
  shown?(h: Host): boolean;
  /** On a phone's short list too. */
  phone?: boolean;
  /** A few words on how it stands, at the right of the list. */
  summary?(h: Host): string | undefined;
  Page(p: PageProps): ReactNode;
}

const pc = (h: Host) => (h.local ? "this PC" : "the PC llacer runs on");
const onPc = (h: Host, rest: string) => (h.local ? rest : `${rest} They can only be changed on the PC llacer runs on.`);

/** In the order they're listed. */
export const CATEGORIES: Category[] = [
  { id: "general", label: "General", group: "device", Page: GeneralPage, lead: () => "How llacer starts." },
  {
    id: "appearance", label: "Appearance", group: "device", phone: true, Page: AppearancePage, summary: (h) => h.theme,
    lead: () => `How llacer looks in this ${inDesktopApp() ? "app" : "browser"}. Other devices keep their own choice.`,
  },
  {
    id: "notifications", label: "Notifications", group: "device", phone: true, Page: NotificationsPage, lead: () => "A nudge when you haven't journaled for a while.",
    summary: (h) => {
      if (!h.data.reminders) return undefined;
      if (h.data.reminders.hours === null) return "Off";
      return inDesktopApp() ? "On" : h.notifications.available ? (h.notifications.on ? "On" : "Off") : undefined;
    },
  },
  { id: "voice", label: "Voice", group: "device", phone: true, Page: VoicePage, lead: () => "Talking to llacer, and hearing it answer.", summary: (h) => h.listens },
  {
    id: "vaults", label: "Vaults", group: "pc", Page: VaultsPage, shown: (h) => h.local, summary: (h) => h.ctx?.vaults && String(h.ctx.vaults.length),
    lead: () => "Separate vaults (personal, work, demo…). Enabled vaults are read together unless a tab picks others; new entries go to the default vault (★).",
  },
  {
    id: "privacy", label: "Privacy and lock", group: "pc", phone: true, Page: PrivacyPage, lead: (h) => `Private data is encrypted in the vault on ${pc(h)}.`,
    summary: (h) => (h.ctx?.private_tier === "unlocked" ? "Unlocked" : h.ctx?.private_tier === "locked" ? "Locked" : undefined),
  },
  {
    id: "ai", label: "AI", group: "pc", Page: AiPage,
    lead: (h) => (h.local ? "Which Claude answers your chats and does research, and when it may use API credits." : onPc(h, "Which Claude answers, and how.")),
    summary: (h) => h.data.ai && modelName(h.data.ai.claude_model.value),
  },
  {
    id: "research", label: "Research", group: "pc", Page: ResearchPage, shown: (h) => h.local,
    lead: () => "Goes through the sources you add, on this PC, and journals what's worth remembering. It reads nothing you haven't added.",
    summary: (h) => h.data.research && !h.data.research.unavailable ? (!h.data.research.sources.some((s) => s.on) ? "Off" : { nightly: "Nightly", idle: "Hourly", manual: "Manual" }[h.data.research.schedule]) : undefined,
  },
  {
    id: "devices", label: "Devices", group: "pc", Page: DevicesPage, lead: () => "The phones and laptops that can use this llacer.",
    summary: (h) => (h.data.devices?.length ? String(h.data.devices.length) : undefined),
  },
  {
    id: "about", label: "About and updates", group: "foot", Page: AboutPage, lead: (h) => `The version on ${pc(h)}, and newer ones.`,
    summary: (h) => h.ctx?.update && `${h.ctx.update} is out`,
  },
];
/** Categories by the names they had, for old links. */
const RENAMED: Record<string, string> = { assistant: "ai" };

interface Data {
  ai?: AiSettings;
  setAi(ai: AiSettings): void;
  /** Why `ai` couldn't be read. */
  aiError: string;
  reminders?: ReminderSettings;
  setReminders(r: ReminderSettings): void;
  /** This PC only. */
  research?: ResearchView;
  setResearch(r: ResearchView): void;
  /** Why `research` couldn't be read. */
  researchError: string;
  /** This PC only. */
  devices?: DevicesResponse["devices"];
  reloadDevices(): void;
  /** Where other devices reach llacer, once remote access is set up. */
  origin?: string;
  /** The last of the others that couldn't be read. */
  error: string;
}

const whyNot = (err: Error) => err.message || "That couldn't be read.";

/** What more than one part of Settings shows, asked for once. */
function useData(ready: boolean, local: boolean, phone: boolean): Data {
  const [ai, setAi] = useState<AiSettings>();
  const [reminders, setReminders] = useState<ReminderSettings>();
  const [devices, setDevices] = useState<DevicesResponse["devices"]>();
  const [research, setResearch] = useState<ResearchView>();
  const [origin, setOrigin] = useState<string>();
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState("");
  const [researchError, setResearchError] = useState("");
  const failed = useCallback((err: Error) => setError(whyNot(err)), []);
  const reloadDevices = useCallback(() => { api.devices().then((r) => setDevices(r.devices), failed); }, [failed]);
  useEffect(() => { if (ready) api.reminders.get().then(setReminders, failed); }, [ready, failed]);
  useEffect(() => { if (ready && !phone) api.ai.get().then(setAi, (err) => setAiError(whyNot(err))); }, [ready, phone]);
  useEffect(() => {
    if (!ready || !local) return;
    reloadDevices();
    api.research.get().then(setResearch, (err) => setResearchError(whyNot(err)));
    api.auth().then((a) => setOrigin(a.remote_origin), failed);
  }, [ready, local, reloadDevices, failed]);
  return { ai, setAi, aiError, reminders, setReminders, research, setResearch, researchError, devices, reloadDevices, origin, error };
}

const THEME_NAMES = { system: "System", dark: "Dark", light: "Light" };

export function Settings({ category, onCategory, onClose, banner, onChanged, ...props }: SettingsProps & {
  category?: string;
  /** None: the list, in a narrow window. `replace`: not a step to go back through. */
  onCategory(id: string | undefined, replace?: boolean): void;
  onClose(): void;
  banner?: ReactNode;
}) {
  const { ctx } = props;
  const local = ctx?.access.where === "local";
  const narrow = useMedia(PHONE);
  const phone = narrow && ctx?.access.where === "remote";
  const theme = THEME_NAMES[useThemeChoice()];
  const how = useListensWith();
  const listens = how === "pc" ? "Whisper" : how === "browser" ? "Browser" : needsVoiceSetup() ? "Not set up" : undefined;
  const changed = useCallback(() => { onChanged(); tellOthers("context"); }, [onChanged]);
  const nav = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  /** From a page: beside it, the keyboard goes to the list, as the link it was on is gone. */
  const openCategory = (id: string) => { pick(id); if (!narrow) nav.current?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus(); };
  const host: Host = { ...props, changed, openCategory, local, phone, theme, listens, data: useData(!!ctx, local, phone) };

  const wanted = category && Object.hasOwn(RENAMED, category) ? RENAMED[category] : category;
  const list = CATEGORIES.filter((c) => (!phone || c.phone) && (c.shown?.(host) ?? true));
  const current = list.find((c) => c.id === wanted) ?? (narrow ? undefined : list[0]);
  /** One a phone leaves out, from an old link. */
  const elsewhere = phone && !current ? CATEGORIES.find((c) => c.id === wanted) : undefined;

  // Leaving asks first while a new vault's recovery passphrase shows (leaving.ts).
  const pick = (id: string | undefined) => { if ((id !== current?.id || elsewhere) && mayLeave()) onCategory(id, !narrow); };
  const close = () => { if (mayLeave()) onClose(); };
  // Closing the tab, or a reload. (In the desktop app main.ts asks.)
  useEffect(() => {
    const ask = (e: BeforeUnloadEvent) => { if (losing()) e.preventDefault(); };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, []);

  useEffect(() => {
    const before = document.title;
    return () => { document.title = before; };
  }, []);
  useEffect(() => { document.title = current ? `${current.label} · llacer settings` : "llacer settings"; }, [current]);

  // The keyboard starts on the picked category; in a narrow window it follows to the page, and back.
  const last = useRef<string | undefined>(undefined);
  const loaded = !!ctx;
  useLayoutEffect(() => {
    if (!loaded) return;
    if (narrow && current) title.current?.focus();
    else if (!nav.current?.contains(document.activeElement)) nav.current?.querySelector<HTMLElement>(`[data-id="${(narrow ? last.current : current?.id) ?? list[0].id}"]`)?.focus();
    last.current = current?.id;
  }, [loaded, narrow, narrow && current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Beside a page the keyboard's place in the list is the picked one, also when the menu or tray picked it.
  useLayoutEffect(() => {
    if (!narrow && nav.current?.contains(document.activeElement)) nav.current.querySelector<HTMLElement>("[aria-current]")?.focus();
  }, [narrow, current?.id]);

  const escape = useRef(() => {});
  escape.current = () => (narrow && (current || elsewhere) ? pick(undefined) : close());
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      const el = e.target as HTMLInputElement;
      if (el.matches?.("textarea, input:not([type=checkbox], [type=radio])") && el.value) return; // don't lose what's typed
      escape.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** Up and down go through the list, across its groups; beside a page they show it too. */
  function arrows(e: KeyboardEvent) {
    const items = [...nav.current!.querySelectorAll<HTMLButtonElement>("[data-id]")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = items[(to + items.length) % items.length];
    if (!narrow) {
      if (!mayLeave()) return;
      onCategory(next.dataset.id, true);
    }
    next.focus();
  }

  const item = (c: Category) => {
    const summary = c.summary?.(host);
    return (
      <button key={c.id} type="button" data-id={c.id} aria-current={c.id === current?.id ? "page" : undefined}
        tabIndex={c.id === (current ?? list[0]).id ? 0 : -1} onClick={() => pick(c.id)}>
        {c.label}{summary && <span>{summary}</span>}
      </button>
    );
  };
  const group = (name: string, id: Category["group"]) => {
    const items = list.filter((c) => c.group === id);
    return items.length > 0 && <div role="group" aria-label={name}><p className="section-label" aria-hidden="true">{name}</p>{items.map(item)}</div>;
  };
  return (
    <div className="set">
      <header className="set-top">
        {narrow && (current || elsewhere)
          ? <button type="button" className="set-back" onClick={() => pick(undefined)}>‹ Settings</button>
          : <button type="button" className="set-back" onClick={close}>‹ Back to llacer</button>}
        {!(narrow && (current || elsewhere)) && <span className="set-title">Settings</span>}
      </header>
      {banner}
      {elsewhere && <OnDesktop what={`Settings › ${elsewhere.label}`} toLabel="All settings here" onGo={() => pick(undefined)} />}
      {ctx && !elsewhere && (
        <div className="set-body">
          {!(narrow && current) && (
            <nav className="set-nav" aria-label="Settings" ref={nav} onKeyDown={arrows}>
              {group("This device", "device")}
              {group(local ? "This PC" : "The PC llacer runs on", "pc")}
              <div className="set-foot">
                {list.filter((c) => c.group === "foot").map(item)}
                {phone && <button type="button" onClick={props.signOut}>Sign out</button>}
              </div>
            </nav>
          )}
          {current && (
            <main className="set-page" key={current.id} aria-labelledby="set-page-title">
              <h1 id="set-page-title" ref={title} tabIndex={-1}>{current.label}</h1>
              <p className="set-lead">{current.lead(host)}</p>
              <div className="settings-pane"><current.Page host={host} /></div>
            </main>
          )}
        </div>
      )}
    </div>
  );
}
