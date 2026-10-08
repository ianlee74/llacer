// Voice mode: a full-screen, eyes-free conversation. Turns pass back and forth on their own:
// llacer listens until you pause, thinks, answers aloud, then listens again. Tap anywhere to
// interrupt it. The screen stays on (wake lock) and goes to pocket mode (black, a dim ring)
// after 20 seconds without a touch. Everything said lands in the Converse thread, and ending
// shows what llacer did, from the job's tool results.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { JobMode } from "./api.ts";
import type { Change, Item, Reply } from "./chat.ts";
import { Chip, llacerLinks, type LinkTarget } from "./Markdown.tsx";
import { LoopOrb, type OrbState } from "./Orb.tsx";
import { canSpeak, Listener, Speaker, speakable, useReadAloud, useWakeLock } from "./speech.ts";

const END_PHRASE = /^(ok(ay)?,? )?(that'?s all|that is all|bye|good ?bye|bye bye|end (the )?(call|conversation)|stop listening)( for now)?[.!]*$/i;
const POCKET_AFTER_MS = 20_000;
const STILL_THERE_MS = 120_000;
const GIVE_UP_MS = 150_000;

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export function VoiceMode({ items, mode, send, onClose, onOpen }: {
  items: Item[];
  mode: JobMode;
  send(text: string, how: { mode: JobMode; voice?: boolean }): Promise<string | null>;
  onClose(): void;
  onOpen(target: LinkTarget, label: string): void;
}) {
  const [turn, setTurn] = useState<"user" | "llacer">("user");
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [lastHeard, setLastHeard] = useState("");
  const [replyKey, setReplyKey] = useState<string | null>(null);
  const [cut, setCut] = useState(false);
  const [muted, setMuted] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [pocket, setPocket] = useState(false);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const started = useRef(Date.now());
  const sessionKeys = useRef<string[]>([]);
  const energy = useRef(0);
  const listener = useRef(new Listener());
  const lastSpeech = useRef(Date.now());
  const lastTouch = useRef(Date.now());
  const askedStillThere = useRef(false);
  const nudge = useRef<Speaker | null>(null);

  const reply = items.find((i): i is Reply => i.role === "llacer" && i.key === replyKey);
  const aloud = useReadAloud(ended ? null : replyKey, reply?.text ?? "", !!reply?.done, { onWord: () => { energy.current = 1; } });

  useWakeLock(ended === null);

  const end = useCallback(() => {
    listener.current.abort();
    nudge.current?.cancel();
    aloud.stop();
    setListening(false);
    setEnded(Date.now());
  }, [aloud]);

  const listen = useCallback(() => {
    if (listener.current.active) return;
    setError("");
    setHeard("");
    setListening(true);
    listener.current.start({
      onInterim: (t) => { setHeard(t); energy.current = 1; },
      onFinal: (t) => {
        setListening(false);
        lastSpeech.current = Date.now();
        askedStillThere.current = false;
        setHeard("");
        setLastHeard(t);
        if (END_PHRASE.test(t.trim())) return end();
        setCut(false);
        setReplyKey(null); // until the new reply exists, the last one (already done) mustn't end this turn
        setTurn("llacer");
        void send(t, { mode, voice: true }).then((key) => {
          if (!key) { setTurn("user"); return; } // still busy with the last turn
          sessionKeys.current.push(key);
          setReplyKey(key);
        });
      },
      onEmpty: () => {
        setListening(false);
        silence();
      },
      onError: (message) => {
        setListening(false);
        setError(message);
        setMuted(true);
      },
    });
  }, [send, mode, end]);

  // Nothing was said: listen again, ask once after two minutes, then end.
  const silence = () => {
    const quiet = Date.now() - lastSpeech.current;
    if (quiet > GIVE_UP_MS && askedStillThere.current) return end();
    if (quiet > STILL_THERE_MS && !askedStillThere.current && canSpeak) {
      askedStillThere.current = true;
      nudge.current ??= new Speaker();
      nudge.current.onIdle = () => setTimeout(() => listenRef.current(), 200);
      nudge.current.say("Are you still there?");
      return;
    }
    setTimeout(() => listenRef.current(), 250);
  };
  const listenRef = useRef(listen);
  listenRef.current = () => { if (!mutedRef.current && endedRef.current === null && turnRef.current === "user") listen(); };
  const mutedRef = useRef(muted); mutedRef.current = muted;
  const endedRef = useRef(ended); endedRef.current = ended;
  const turnRef = useRef(turn); turnRef.current = turn;

  // Start by listening.
  useEffect(() => {
    listen();
    return () => {
      listener.current.abort();
      nudge.current?.cancel();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // llacer's turn ends once the reply is in and has been read out; then it's the user's turn.
  useEffect(() => {
    if (turn !== "llacer" || !reply?.done || aloud.busy() || ended !== null) return;
    setTurn("user");
    lastSpeech.current = Date.now();
    if (!muted) listen();
  }, [turn, reply?.done, aloud.speaking, ended, muted, listen, aloud]);

  // The clock, and pocket mode after 20 seconds without a touch.
  useEffect(() => {
    if (ended !== null) return;
    const t = setInterval(() => {
      setNow(Date.now());
      if (Date.now() - lastTouch.current > POCKET_AFTER_MS) setPocket(true);
    }, 1000);
    return () => clearInterval(t);
  }, [ended]);

  function touch(e: PointerEvent) {
    lastTouch.current = Date.now();
    if (pocket) {
      setPocket(false);
      e.preventDefault();
      return;
    }
    // Tapping anywhere (but the controls) interrupts llacer.
    if ((e.target as HTMLElement).closest("button")) return;
    if (aloud.speaking || aloud.busy()) {
      aloud.stop();
      setCut(true);
      setTurn("user");
      if (!muted) listen();
    }
  }

  function toggleMute() {
    if (muted) {
      setMuted(false);
      setError("");
      if (turn === "user") listen();
    } else {
      setMuted(true);
      listener.current.abort();
      setListening(false);
      setHeard("");
    }
  }

  const state: OrbState = muted ? "muted" : listening ? "listening" : aloud.speaking ? "speaking" : turn === "llacer" ? "thinking" : "idle";
  const label = error || {
    muted: "Mic muted", listening: cut ? "Interrupted · listening" : "Listening", speaking: "llacer",
    thinking: reply?.waiting ? "Waiting for unlock" : "Thinking", idle: "Tap the mic to talk",
  }[state];
  const replyText = reply ? speakable(reply.text) : "";
  const chips = reply ? llacerLinks(reply.text).slice(0, 5) : [];

  if (ended !== null) {
    return <Summary replies={sessionKeys.current.map((k) => items.find((i): i is Reply => i.role === "llacer" && i.key === k)).filter((r): r is Reply => !!r)}
      ms={ended - started.current} onClose={onClose} onOpen={onOpen} />;
  }

  return (
    <div className={`voice${pocket ? " pocket" : ""}`} data-state={state} role="dialog" aria-modal="true" aria-label="Voice mode" onPointerDown={touch}>
      <div className="vtop">
        <span className="eyebrow">Voice · {mode === "ask" ? "Ask" : mode === "journal" ? "Journal" : "Private"}</span>
        <span className="mono">{clock(now - started.current)}</span>
        <button type="button" className="pill-btn" onClick={() => setPocket(true)}>Pocket</button>
      </div>
      <div className="vstage">
        <LoopOrb state={state} energy={energy} />
        <span className="vstate" aria-live="polite">{label}</span>
      </div>
      <div className="vchips">{chips.map((c) => <Chip key={`${c.kind}/${c.id}`} target={c} label={c.label} />)}</div>
      <div className={`vcap${captions ? "" : " off"}`} aria-live="polite">
        <div className="prev">{turn === "llacer" ? (lastHeard ? `You: ${lastHeard}` : "") : replyText ? `llacer: ${replyText.slice(-160)}${cut ? " —" : ""}` : ""}</div>
        <div>
          <span className="spk">{turn === "llacer" ? "llacer" : "You"}</span>
          <div className={`cur${turn === "user" ? " me" : ""}`}>
            {turn === "llacer"
              ? (reply?.approval ? "Claude Code isn't available. End the call to choose whether to use API credits." : replyText || reply?.status || "…")
              : heard ? `“${heard}”` : ""}
          </div>
        </div>
      </div>
      <div className="vctl">
        <button type="button" className="vbtn" aria-pressed={captions} aria-label="Captions" onClick={() => setCaptions(!captions)}>CC</button>
        <button type="button" className="vbtn end" aria-label="End conversation" onClick={end}>✕</button>
        <button type="button" className="vbtn" aria-pressed={muted} aria-label={muted ? "Unmute microphone" : "Mute microphone"} onClick={toggleMute}>
          {muted ? <MicOff /> : <Mic />}
        </button>
      </div>
    </div>
  );
}

const Mic = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);
const MicOff = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16" />
  </svg>
);

const CHANGE_LABEL: Record<string, Record<Change["change"], string>> = {
  entry: { created: "Saved entry", updated: "Updated entry", resolved: "Updated entry" },
  topic: { created: "New record", updated: "Updated record", resolved: "Updated record" },
  todo: { created: "Added to-do", updated: "Updated to-do", resolved: "Closed to-do" },
};

/** What happened during the call: everything llacer wrote, and everything it mentioned. */
function Summary({ replies, ms, onClose, onOpen }: { replies: Reply[]; ms: number; onClose(): void; onOpen(target: LinkTarget, label: string): void }) {
  const { changes, mentioned } = useMemo(() => {
    const byRef = new Map<string, Change>();
    for (const c of replies.flatMap((r) => r.changes)) {
      const k = `${c.ref.kind}/${c.ref.id}`;
      const prev = byRef.get(k);
      if (!prev || prev.change !== "created") byRef.set(k, c); // "saved" beats a later "updated"
    }
    const seen = new Set<string>();
    const mentioned = replies.flatMap((r) => llacerLinks(r.text)).filter((l) => !seen.has(`${l.kind}/${l.id}`) && seen.add(`${l.kind}/${l.id}`));
    return { changes: [...byRef.values()], mentioned };
  }, [replies]);
  const firstEntry = changes.find((c) => c.ref.kind === "entry");
  const min = Math.floor(ms / 60000), sec = Math.round((ms % 60000) / 1000);

  return (
    <div className="voice summary" role="dialog" aria-modal="true" aria-label="Conversation summary">
      <div className="sum">
        <span className="eyebrow">Conversation ended · {min ? `${min} min ` : ""}{sec} s</span>
        <h2>{changes.length ? "Here's what we did" : "Nothing was saved"}</h2>
        {changes.map((c) => (
          <div key={`${c.ref.kind}/${c.ref.id}`} className="sum-item done">
            <span className="k">✓ {CHANGE_LABEL[c.ref.kind][c.change]}{c.ref.kind === "todo" && c.ref.type ? ` · ${c.ref.type}` : ""}</span>
            {c.ref.kind === "todo"
              ? <span>{c.ref.title ?? c.ref.id}</span>
              : <span><Chip target={{ kind: c.ref.kind, id: c.ref.id }} label={c.ref.title ?? c.ref.id} /></span>}
            {c.ref.private && <span className="mono muted">private · encrypted</span>}
          </div>
        ))}
        {!replies.length && <p className="muted">No questions were asked.</p>}
        {mentioned.length > 0 && (
          <div className="sum-item">
            <span className="k">Mentioned</span>
            <div className="chips">{mentioned.map((m) => <Chip key={`${m.kind}/${m.id}`} target={m} label={m.label} />)}</div>
          </div>
        )}
        <p className="muted fine">The whole conversation is in the Converse thread.</p>
        <div className="sum-actions">
          {firstEntry && <button type="button" onClick={() => onOpen({ kind: "entry", id: firstEntry.ref.id }, firstEntry.ref.title ?? "Entry")}>Review entry</button>}
          <button type="button" className="primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
