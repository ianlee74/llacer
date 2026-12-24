// Voice mode: an eyes-free conversation in the chat that's open. It runs in the Assistant's pane, in
// the composer's place under the messages, or over the whole screen (always on a phone: a modal
// dialog, with pocket mode); with the pane hidden mid-call it's a small card. Beside Explore, the
// newest chip of each reply is selected there as llacer mentions it. The layout can change mid-call
// without restarting anything. Turns pass back and forth on their own: llacer listens until you
// pause (1.2 s), thinks, answers aloud, then listens again. The microphone stays open throughout:
// start talking and llacer goes quiet and listens (barge-in), carrying on if what it heard was only
// noise; talk while it's thinking and what you say goes next. Tapping it interrupts too.
// What you say goes to llacer like anything typed, so what belongs in the journal is saved at once.
// Private vault data isn't read aloud unless the user allows it: it's on screen instead.
// The screen stays on (wake lock) and, on the whole screen, goes to pocket mode (black, a dim ring)
// after 20 seconds without a touch. Ending shows what llacer did, from the job's tool results.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { noteActivity } from "./api.ts";
import type { Change, Item, Reply } from "./chat.ts";
import { Chip, llacerLinks, type LinkTarget } from "./Markdown.tsx";
import { LoopOrb, type OrbState } from "./Orb.tsx";
import { followKey, nextFollow } from "./voiceFollow.ts";
import {
  canSpeak, dropEcho, saysCutIn, END_OF_TURN_MS, EndOfTurn, fromUser, Listener, READ_PRIVATE, Speaker, speakable, speakLimit,
  useReadAloud, useReadPrivate, useWakeLock,
} from "./speech.ts";

const END_PHRASE = /^(ok(ay)?,? )?(that'?s all|that is all|bye|good ?bye|bye bye|end (the )?(call|conversation)|stop listening)( for now)?[.!]*$/i;
const POCKET_AFTER_MS = 20_000;
const STILL_THERE_MS = 120_000;
const GIVE_UP_MS = 150_000;
/** How long after llacer stops talking its own voice may still turn up in what's heard. */
const ECHO_TAIL_MS = 2500;
/** Speech that begins this long after llacer went quiet isn't its echo. */
const ECHO_STARTS_MS = 600;
/** What llacer said this long ago can't be echo any more. */
const SAID_FOR_MS = 60_000;

const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** Where voice mode shows: `pane` in the Assistant's, `full` the whole screen, `float` a card over the view. */
export type VoiceLayout = "pane" | "full" | "float";

export function VoiceMode({ items, chatId, said: everything, send, onClose, onOpen, layout, onLayout, onMention }: {
  /** The open chat's messages. */
  items: Item[];
  chatId: string;
  /** Every open chat's messages: the summary has what was done in all of them. */
  said: () => Item[];
  send(text: string, how: { voice?: boolean }): Promise<string | null>;
  onClose(): void;
  onOpen(target: LinkTarget, label: string): void;
  /** Switching never remounts. */
  layout: VoiceLayout;
  /** To the whole screen or back, where there's a choice. */
  onLayout?(full: boolean): void;
  /** Not on the whole screen: a new chip in llacer's reply, for Explore to select. */
  onMention?(target: LinkTarget): void;
}) {
  const full = layout === "full";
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
  /** Private read-aloud: the stored setting, or allowed for this call by saying "read it aloud". */
  const [readPrivate, setReadPrivate] = useReadPrivate();
  const [callAllowed, setCallAllowed] = useState(false);
  const allowed = readPrivate || callAllowed;
  /** The last reply was partly withheld as private: captions say how to hear it. */
  const [withheldHint, setWithheldHint] = useState(false);
  const started = useRef(Date.now());
  /** The chat the call is in. */
  const chat = useRef(chatId);
  const sessionKeys = useRef<string[]>([]);
  const energy = useRef(0);
  const listener = useRef(new Listener());
  const lastSpeech = useRef(Date.now());
  const lastTouch = useRef(Date.now());
  const askedStillThere = useRef(false);
  const nudge = useRef<Speaker | null>(null);
  /** The user cut in on this recognition turn. */
  const barged = useRef(false);
  /** What was heard last over llacer's voice may be the user: the next words decide. */
  const suspected = useRef(false);
  /** The words it cut in with ("stop"), which stand even if the whole of it comes out blurred with llacer's voice. */
  const cutWords = useRef("");
  /** What llacer said lately, and when it last went quiet: for telling the user from its echo. */
  const said = useRef<{ text: string; at: number }[]>([]);
  const quietSince = useRef(0);
  const noteSaid = (text: string) => {
    said.current = [...said.current.filter((x) => Date.now() - x.at < SAID_FOR_MS), { text, at: Date.now() }];
  };
  const saidText = () => said.current.map((x) => x.text).join(" ");

  const reply = items.find((i): i is Reply => i.role === "llacer" && i.key === replyKey);
  const limit = speakLimit(reply, items, allowed);
  const aloud = useReadAloud(ended ? null : replyKey, reply?.text ?? "", !!reply?.done, {
    onWord: () => { energy.current = 1; noteActivity(); }, onSay: noteSaid, limit,
    onWithheld: () => { setCaptions(true); setWithheldHint(true); },
  });
  /** When the speech being heard began, where the recognizer says so. */
  const speechFrom = useRef(0);
  const talking = () => aloud.busy() || !!nudge.current?.busy;
  /** llacer is talking, or only just stopped: what the mic hears may be llacer itself. */
  const audible = () => talking() || (speechFrom.current ? speechFrom.current - quietSince.current < ECHO_STARTS_MS : Date.now() - quietSince.current < ECHO_TAIL_MS);
  useEffect(() => { if (!aloud.speaking) quietSince.current = Date.now(); }, [aloud.speaking]);
  useEffect(() => { setWithheldHint(false); }, [replyKey, allowed]);

  /** A cut-in held until the user has finished (they may carry on after a pause). */
  const eot = useRef<EndOfTurn | null>(null);
  eot.current ??= new EndOfTurn((t) => sendRef.current(t), END_OF_TURN_MS);

  useWakeLock(ended === null);

  const end = useCallback(() => {
    listener.current.release();
    eot.current?.clear();
    nudge.current?.cancel();
    aloud.stop();
    setListening(false);
    setEnded(Date.now());
  }, [aloud]);

  /**
   * Something that may be the user started over llacer: it goes quiet, keeping its place, and
   * listens. Only words in the end make it a real cut-in; noise (wind, traffic, a door) that
   * comes to nothing lets it carry on.
   */
  const mayBarge = () => {
    barged.current = true;
    lastTouch.current = Date.now();
    if (turnRef.current === "user" && !aloud.busy()) return;
    aloud.hold();
    nudge.current?.cancel();
    setCut(true);
    setListening(true);
  };
  /** It wasn't the user after all: llacer picks up from the sentence it was cut off in. */
  const falseAlarm = () => {
    barged.current = false;
    aloud.resume();
    setCut(false);
    if (turnRef.current === "llacer") setListening(false);
  };

  /** What the user said goes to Claude as a spoken turn. */
  const sendHeard = (t: string) => {
    barged.current = false;
    setListening(false);
    lastSpeech.current = Date.now();
    askedStillThere.current = false;
    setHeard("");
    setLastHeard(t);
    if (END_PHRASE.test(t.trim())) return end();
    setCut(false);
    setReplyKey(null); // until the new reply exists, the last one (already done) mustn't end this turn
    turnRef.current = "llacer";
    setTurn("llacer");
    // While llacer is still on the last turn, this waits and goes next; the key comes once it's sent.
    const at = chat.current;
    void send(t, { voice: true }).then((key) => {
      if (chat.current !== at) { if (key) sessionKeys.current.push(key); return; } // the call moved to another chat meanwhile
      if (!key) { turnRef.current = "user"; setTurn("user"); listenRef.current(); return; }
      sessionKeys.current.push(key);
      setReplyKey(key);
    });
    // Keep listening, so the user can add to it or cut in: on llacer's turn without the timer
    // (continuous recognition would pile up its echo).
    if (listener.current.active && listener.current.timed) listener.current.abort();
    setTimeout(() => listenRef.current(), 150);
  };
  const sendRef = useRef(sendHeard);
  sendRef.current = sendHeard;

  /** "Read it aloud": private read-aloud for the rest of this call, starting with what was withheld. */
  const allowForCall = () => {
    setCallAllowed(true);
    setHeard("");
    lastSpeech.current = Date.now();
    askedStillThere.current = false;
    if (turnRef.current === "user" && aloud.withheld() && !aloud.stopped()) {
      // The rest of the reply is read now (the limit lifts); its end hands the turn back.
      turnRef.current = "llacer";
      setTurn("llacer");
    }
  };

  /**
   * Opens the microphone, or keeps it open. It listens on llacer's turn too (not shown as
   * listening) so the user can cut in; what's heard then only counts once it isn't llacer's echo.
   * On the user's turn the turn ends 1.2 s after the last words, not at the browser's end of speech.
   */
  const listen = useCallback(() => {
    if (turnRef.current === "user") setListening(true);
    if (listener.current.active) return;
    setError("");
    setHeard("");
    barged.current = suspected.current = false;
    speechFrom.current = 0;
    cutWords.current = "";
    const timed = turnRef.current === "user";
    const again = () => setTimeout(() => listenRef.current(), 150);
    /** The turn ended without words. */
    const nothing = () => {
      if (barged.current) falseAlarm();
      if (eot.current!.pending) { eot.current!.ended(); return; } // the cut-in, with nothing added
      if (turnRef.current === "llacer") { again(); return; }
      silence();
    };
    listener.current.start({
      // Only for show: it may be llacer's own voice, or a door. What counts as cutting in is words (below).
      onSpeechStart: () => { speechFrom.current ||= Date.now(); if (turnRef.current === "user") energy.current = 0.6; },
      onInterim: (t) => {
        if (!barged.current) {
          if (audible() && !fromUser(t, saidText(), !talking())) { suspected.current = false; return; } // llacer hearing itself
          // A piece of llacer's voice, cut off mid-word, is easily misheard: more of it has to sound like the user too.
          cutWords.current = saysCutIn(t, saidText());
          if (talking() && !suspected.current && !cutWords.current) { suspected.current = true; return; }
          if (turnRef.current === "llacer" || audible()) mayBarge();
        }
        if (hasWords(t)) eot.current!.hearing();
        const own = barged.current ? dropEcho(t, saidText()) || t : t;
        setHeard(eot.current!.pending ? `${eot.current!.held} ${own}` : own);
        energy.current = 1;
        noteActivity(); // talking keeps an unlock open, like typing
      },
      onFinal: (heardText) => {
        let t = heardText;
        const cutIn = barged.current;
        if (cutIn || audible()) {
          let own = dropEcho(t, saidText());
          if (cutIn && cutWords.current && !fromUser(own, saidText())) own = cutWords.current;
          // Only llacer's echo, also when the first words of it had sounded like the user: never sent as theirs.
          if (!fromUser(own, saidText(), !talking() && !cutIn)) {
            if (cutIn) falseAlarm();
            if (eot.current!.pending) { eot.current!.ended(); return; } // nothing added to the cut-in
            again();
            return;
          }
          t = own || t;
        } else if (turnRef.current === "llacer") {
          again(); // nothing that counts (the turn ended on llacer's side)
          return;
        }
        if (!hasWords(t)) return nothing(); // noise, not words
        if (READ_PRIVATE.test(t.trim())) {
          if (cutIn) falseAlarm(); // llacer carries on, now reading the private part too
          barged.current = false;
          setLastHeard(t);
          allowForCall();
          again();
          return;
        }
        barged.current = false;
        if (cutIn && !timed) {
          // A real cut-in, caught on llacer's turn: the rest of that reply stays unspoken. The user
          // may not be done, so it's held while a timed listener hears whether more comes.
          aloud.stop();
          turnRef.current = "user";
          setTurn("user");
          eot.current!.heard(t);
          setHeard(eot.current!.held);
          listenRef.current();
          return;
        }
        if (eot.current!.pending) {
          eot.current!.heard(t);
          eot.current!.ended();
          return;
        }
        sendHeard(t);
      },
      onEmpty: () => nothing(),
      onError: (message) => {
        if (barged.current) falseAlarm();
        eot.current!.ended(); // a cut-in already heard still goes
        setListening(false);
        setError(message);
        setMuted(true);
      },
    }, timed ? { endAfterMs: END_OF_TURN_MS } : {});
  }, [send, end]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nothing was said: listen again, ask once after two minutes, then end.
  const silence = () => {
    const quiet = Date.now() - lastSpeech.current;
    if (quiet > GIVE_UP_MS && askedStillThere.current) return end();
    if (quiet > STILL_THERE_MS && !askedStillThere.current && canSpeak) {
      askedStillThere.current = true;
      setListening(false);
      nudge.current ??= new Speaker();
      nudge.current.onSay = noteSaid;
      nudge.current.onIdle = () => { quietSince.current = Date.now(); setTimeout(() => listenRef.current(), 200); };
      nudge.current.say("Are you still there?");
      return;
    }
    setTimeout(() => listenRef.current(), 250);
  };
  const listenRef = useRef(listen);
  listenRef.current = () => { if (!mutedRef.current && endedRef.current === null) listen(); };
  const mutedRef = useRef(muted); mutedRef.current = muted;
  const endedRef = useRef(ended); endedRef.current = ended;
  const turnRef = useRef(turn); turnRef.current = turn;
  const errorRef = useRef(error); errorRef.current = error;

  // Start by listening.
  useEffect(() => {
    listen();
    return () => {
      listener.current.release();
      eot.current?.clear();
      nudge.current?.cancel();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // llacer's turn ends once the reply is in and has been read out; then it's the user's turn.
  useEffect(() => {
    if (turn !== "llacer" || !reply?.done || aloud.busy() || ended !== null) return;
    turnRef.current = "user";
    setTurn("user");
    lastSpeech.current = Date.now();
    if (muted) return;
    // The watch kept on llacer's turn has no end-of-turn timer: unless it's hearing the user, start one that has.
    if (listener.current.active && !listener.current.timed && !barged.current) listener.current.abort(false); // llacer's last words aren't the user's first
    listen();
  }, [turn, reply?.done, aloud.speaking, ended, muted, listen, aloud]); // eslint-disable-line react-hooks/exhaustive-deps

  // Another chat's tab: the call goes on there, and it's the user's turn. (A reply still coming is in its own tab.)
  useEffect(() => {
    if (chat.current === chatId) return;
    chat.current = chatId;
    if (ended !== null) return;
    eot.current?.clear();
    aloud.stop();
    barged.current = false;
    setReplyKey(null);
    setCut(false);
    setHeard("");
    setLastHeard("");
    turnRef.current = "user";
    setTurn("user");
    lastSpeech.current = Date.now();
    listener.current.abort();
    listenRef.current();
  }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The clock, and pocket mode after 20 seconds without a touch (full screen only). Going full screen mid-call starts pocket mode's wait from then.
  useEffect(() => {
    if (ended !== null) return;
    if (!full) setPocket(false);
    else lastTouch.current = Date.now();
    const t = setInterval(() => {
      setNow(Date.now());
      if (full && Date.now() - lastTouch.current > POCKET_AFTER_MS) setPocket(true);
    }, 1000);
    return () => clearInterval(t);
  }, [ended, full]);

  // Beside Explore: it follows the newest chip of each reply as it streams in, each one once.
  const followed = useRef(new Set<string>());
  useEffect(() => { followed.current = new Set(); }, [replyKey]);
  const mentionRef = useRef(onMention);
  mentionRef.current = onMention;
  useEffect(() => {
    if (full || !reply || ended !== null) return;
    const hit = nextFollow(llacerLinks(reply.text), followed.current);
    if (!hit) return;
    followed.current.add(followKey(hit));
    mentionRef.current?.({ kind: hit.kind, id: hit.id });
  }, [full, reply?.key, reply?.text, ended]); // eslint-disable-line react-hooks/exhaustive-deps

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
      turnRef.current = "user";
      setTurn("user");
      if (!muted) {
        if (listener.current.active && !listener.current.timed && !barged.current) listener.current.abort();
        listen();
      }
    }
  }

  function toggleMute() {
    if (muted) {
      setMuted(false);
      setError("");
      listen();
    } else {
      setMuted(true);
      listener.current.release();
      if (barged.current) falseAlarm(); // nothing more will be heard, so llacer carries on
      eot.current?.ended();
      setListening(false);
      setHeard("");
    }
  }

  function togglePrivate() {
    if (allowed) { setCallAllowed(false); setReadPrivate(false); }
    else setReadPrivate(true);
  }

  const state: OrbState = muted ? "muted" : listening ? "listening" : aloud.speaking ? "speaking" : turn === "llacer" ? "thinking" : "idle";
  const label = error || {
    muted: "Mic muted", listening: cut ? "Interrupted · listening" : "Listening", speaking: "llacer",
    thinking: reply?.waiting ? "Waiting for unlock" : "Thinking", idle: "Tap the mic to talk",
  }[state];
  const replyText = reply ? speakable(reply.text) : "";
  const chips = reply ? llacerLinks(reply.text).slice(0, 5) : [];
  /** The reply stays up in captions while its private part is on screen instead of read aloud. */
  const showReply = turn === "llacer" || (withheldHint && !heard);

  if (ended !== null) {
    return <Summary replies={sessionKeys.current.map((k) => everything().find((i): i is Reply => i.role === "llacer" && i.key === k)).filter((r): r is Reply => !!r)}
      ms={ended - started.current} onClose={onClose} onOpen={onOpen} layout={layout} />;
  }

  const frame = !full
    ? { className: `voice ${layout}`, role: "region" }
    : { className: `voice${pocket ? " pocket" : ""}`, role: "dialog", "aria-modal": true };
  return (
    <div {...frame} data-state={state} aria-label="Voice mode" onPointerDown={touch}>
      <div className="vtop">
        <span className="eyebrow">Voice</span>
        <span className="mono">{clock(now - started.current)}</span>
        <button type="button" className={`pill-btn${allowed ? " on" : ""}`} aria-pressed={allowed} aria-label="Read private things aloud" onClick={togglePrivate}>
          {allowed ? `Private: read aloud${readPrivate ? "" : " (this call)"}` : "Private: on screen"}
        </button>
        {full && <button type="button" className="pill-btn" onClick={() => setPocket(true)}>Pocket</button>}
        {onLayout && <button type="button" className="pill-btn" onClick={() => onLayout(!full)}>{full ? "Exit full screen" : "Full screen"}</button>}
      </div>
      <div className="vstage">
        <LoopOrb state={state} energy={energy} />
        <span className="vstate" aria-live="polite">{label}</span>
      </div>
      <div className="vchips">{chips.map((c) => <Chip key={`${c.kind}/${c.id}`} target={c} label={c.label} />)}</div>
      <div className={`vcap${captions ? "" : " off"}`} aria-live="polite">
        <div className="prev">{turn === "llacer" ? (lastHeard ? `You: ${lastHeard}` : "") : showReply ? "" : replyText ? `llacer: ${replyText.slice(-160)}${cut ? " —" : ""}` : ""}</div>
        <div>
          <span className="spk">{showReply ? "llacer" : "You"}</span>
          <div className={`cur${showReply ? "" : " me"}`}>
            {showReply
              ? (reply?.approval ? "Claude Code isn't available. End the call to choose whether to use API credits." : replyText || reply?.status || "…")
              : heard ? `“${heard}”` : ""}
          </div>
          {withheldHint && <div className="vhint">Private — not read aloud. Say “read it aloud” to hear it.</div>}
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
function Summary({ replies, ms, onClose, onOpen, layout }: { replies: Reply[]; ms: number; onClose(): void; onOpen(target: LinkTarget, label: string): void; layout: VoiceLayout }) {
  const full = layout === "full";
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
    <div className={`voice${full ? "" : ` ${layout}`} summary`} role={full ? "dialog" : "region"} aria-modal={full ? true : undefined} aria-label="Conversation summary">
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
        <p className="muted fine">The whole conversation is in the assistant.</p>
        <div className="sum-actions">
          {firstEntry && <button type="button" onClick={() => onOpen({ kind: "entry", id: firstEntry.ref.id }, firstEntry.ref.title ?? "Entry")}>Review entry</button>}
          <button type="button" className="primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
