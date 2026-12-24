// Whether the PC can transcribe (Settings → Voice), told to speech.ts, which then listens with it.
import { useCallback, useEffect, useState } from "react";
import { api, type VoiceSettings } from "./api.ts";
import { setPc } from "./speech.ts";
import { tellOthers, useOthers } from "./sync.ts";

/** The language Whisper should expect: this browser's. */
const lang = () => (navigator.language || "en").slice(0, 2).toLowerCase();

let latest: VoiceSettings | null = null;
const watchers = new Set<(v: VoiceSettings) => void>();

export function noteVoice(settings: VoiceSettings): VoiceSettings {
  const was = latest;
  latest = settings;
  // The Settings window sets it up; the main window has to know (and the other way round).
  if (was && (was.model !== settings.model || was.ready !== settings.ready || !was.downloading !== !settings.downloading)) tellOthers("voice");
  setPc({ settings, speech: { warm: () => void api.voice.warm().catch(() => {}), transcribe: (pcm, signal) => api.voice.transcribe(pcm, lang(), signal) } });
  for (const w of watchers) w(settings);
  return settings;
}

const POLL_MS = 700;

/** What's set up on the PC: asked at the start, and followed while something downloads. */
export function useVoiceSettings(signedIn = true): { voice: VoiceSettings | null; error: string; run(what: Promise<VoiceSettings>): void } {
  const [voice, setVoice] = useState(latest);
  const [error, setError] = useState("");
  const run = useCallback((what: Promise<VoiceSettings>) => {
    setError("");
    what.then(noteVoice, (err) => setError((err as Error).message));
  }, []);
  useOthers((what) => { if (what === "voice") api.voice.get().then(noteVoice, () => {}); });
  useEffect(() => { watchers.add(setVoice); return () => { watchers.delete(setVoice); }; }, []);
  useEffect(() => { if (signedIn) run(api.voice.get()); }, [signedIn, run]);
  const downloading = !!voice?.downloading;
  useEffect(() => {
    if (!downloading) return;
    const t = setInterval(() => { api.voice.get().then(noteVoice, () => {}); }, POLL_MS);
    return () => clearInterval(t);
  }, [downloading]);
  return { voice, error, run };
}
