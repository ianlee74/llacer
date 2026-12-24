// Settings → Voice: what turns speech into text on this device, and setting up Whisper on the PC
// (src/server/voice.ts): its models with their sizes and sources, downloading, choosing, deleting.
import type { VoiceSettings as Voice } from "./api.ts";
import { api } from "./api.ts";
import { browserListens, onPcSetting, setOnPc, useListensWith } from "./speech.ts";
import { useVoiceSettings } from "./voiceSetup.ts";

const mb = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

export function VoiceSettings() {
  const { voice, error, run } = useVoiceSettings();
  const how = useListensWith();
  if (!voice) return error ? <p className="error" role="alert">{error}</p> : <p>Loading…</p>;
  const choice = browserListens(), onPc = !choice || onPcSetting();
  const pcName = voice.editable ? "this PC" : "the PC llacer runs on";
  return (
    <div className="settings-pane">
      <p role="status">{how === "pc" ? `Speech is turned into text on ${pcName}, with Whisper. The sound isn't kept and goes nowhere else.`
        : how === "browser" ? "Speech is turned into text by this browser. Most browsers send the sound to their maker's servers for that."
        : voice.supported ? `Voice isn't set up yet. Whisper turns speech into text on ${pcName}: the sound isn't kept and goes nowhere else. ${voice.editable ? "It needs a download, once." : "Download it there: Settings → Voice."}`
        : "The PC llacer runs on can't turn speech into text: that needs Windows (x64) so far."}</p>
      {choice && (voice.supported || onPc) && (
        <label className="check"><input type="checkbox" checked={onPc} onChange={(e) => setOnPc(e.target.checked)} /> Transcribe on {pcName} instead (for this browser)</label>
      )}
      {voice.supported && (
        <>
          <h3>Whisper on {pcName}</h3>
          <ul className="voice-models">
            {voice.models.map((m) => <Model key={m.id} m={m} voice={voice} run={run} />)}
          </ul>
          {(error || voice.error) && <p className="error" role="alert">{error || voice.error}</p>}
          <p className="fine">
            The models are OpenAI's Whisper, from <a href={voice.models[0].source} target="_blank" rel="noreferrer">Hugging Face</a>. The program that runs them
            is <a href={voice.engine.source} target="_blank" rel="noreferrer">whisper.cpp {voice.engine.version}</a> from GitHub{voice.engine.installed ? "" : ` (${mb(voice.engine.bytes)} more, once)`}.
            Both are free (MIT license), and llacer checks each download. They're kept in llacer's app folder, not in your vault.
          </p>
        </>
      )}
    </div>
  );
}

function Model({ m, voice, run }: { m: Voice["models"][number]; voice: Voice; run(what: Promise<Voice>): void }) {
  const now = voice.downloading?.model === m.id ? voice.downloading : null;
  const using = voice.model === m.id;
  return (
    <li>
      <div>
        <b>{m.name}</b> <span className="fine">{mb(m.bytes)}{using ? " · in use" : m.recommended && !m.installed ? " · a good start" : ""}</span>
        <div className="fine">{m.note}</div>
        {now && <progress value={now.checking ? undefined : now.progress} max={1} aria-label={now.checking ? "Starting it" : `Downloading ${m.name}`} />}
        {now?.checking && <div className="fine">Trying it out…</div>}
      </div>
      {voice.editable && (now
        ? <button type="button" className="btn-ghost" disabled={now.checking} onClick={() => run(api.voice.cancel())}>Cancel</button>
        : m.installed
          ? (
            <>
              {!using && <button type="button" className="btn-ghost" disabled={!!voice.downloading} onClick={() => run(m.installed && voice.engine.installed ? api.voice.use(m.id) : api.voice.download(m.id))}>Use</button>}
              <button type="button" className="btn-ghost" disabled={!!voice.downloading} aria-label={`Delete ${m.name}`} onClick={() => run(api.voice.remove(m.id))}>Delete</button>
            </>
          )
          : <button type="button" className={m.recommended ? "btn-primary" : "btn-ghost"} disabled={!!voice.downloading} aria-label={`Download ${m.name}`} onClick={() => run(api.voice.download(m.id))}>Download</button>)}
    </li>
  );
}
