// "Jump or ask", in the top bar on every view (under it on a phone): type to jump to a person,
// place, entry or date in Explore, or press Enter to ask, in the chat the Assistant has open.
// Ctrl K and / put the cursor here. While a conversation on Today waits for the user's answer,
// Enter asks first whether this was it (an answer typed in the wrong box still gets there).
import { useEffect, useState, type RefObject } from "react";
import type { SearchHit } from "./api.ts";
import { Omnibox } from "./Omnibox.tsx";
import { useWaiting } from "./work/waiting.ts";

export function AskBox({ inputRef, hint, onAsk, onJump, onUnlock }: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The shortcut, shown at the end of the box. */
  hint?: string;
  onAsk(text: string): void;
  onJump(hit: SearchHit): void;
  onUnlock(): void;
}) {
  const [text, setText] = useState("");
  const waiting = useWaiting();
  /** Enter while llacer waits: asking whether that was the answer. */
  const [catching, setCatching] = useState(false);
  useEffect(() => setCatching(false), [waiting]);

  function done() {
    setText("");
    setCatching(false);
    inputRef.current?.blur();
  }
  function reply() {
    if (!waiting) return;
    const t = text.trim();
    done();
    waiting.focus();
    waiting.send(t);
  }
  function ask() {
    const t = text.trim();
    if (!t) return;
    done();
    onAsk(t);
  }
  return (
    <div className="ask-box" onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { setCatching(false); inputRef.current?.blur(); } }}>
      <svg className="ask-glass" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" /></svg>
      <Omnibox value={text} onChange={(v) => { setText(v); setCatching(false); }} inputRef={inputRef} placeholder="Jump or ask…"
        onAsk={() => { if (!text.trim()) return; if (!waiting) ask(); else if (catching) reply(); else setCatching(true); }}
        onJump={(hit) => { done(); onJump(hit); }} onUnlock={onUnlock} />
      {hint && !text && <span className="kbd" aria-hidden="true">{hint}</span>}
      {catching && waiting && (
        <div className="ask-catch" role="alert">
          <span>llacer is waiting for your answer in <b>{waiting.title}</b>. Is this it?</span>
          <button type="button" className="btn-primary" onClick={reply}>Reply there <span className="kbd">Enter</span></button>
          <button type="button" className="btn-ghost" onClick={ask}>Ask separately</button>
        </div>
      )}
    </div>
  );
}
