// The reply box under a conversation on Today (the check-in, a ⚑ talk, a draft review). While
// llacer waits for an answer it's tinted and labeled, so it doesn't pass for the ask box, and it
// says so to the ask box (waiting.ts). It sticks to the foot of whatever scrolls it while its
// conversation is on screen (app.css), and when llacer finishes a turn the caret goes into it,
// unless it's scrolled away or you're typing somewhere else.
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { useWaitingFor } from "./waiting.ts";

/** Whether the user is typing somewhere other than `el`. */
const typingElsewhere = (el: HTMLElement) => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && a !== el && (a.isContentEditable || a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && (a as HTMLInputElement).type !== "checkbox"));
};
/** Whether any of `el` shows in the window. */
const onScreen = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < innerHeight && r.height > 0;
};

export function ReplyBox({ title, waiting, busy, placeholder, inputRef, onSend }: {
  /** What the conversation is about (the ask box's "Reply to …"). */
  title: string;
  /** llacer has finished its turn and the conversation is waiting for the user. */
  waiting: boolean;
  busy: boolean;
  placeholder: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSend(text: string): void;
}) {
  const [text, setText] = useState("");
  const form = useRef<HTMLFormElement>(null);

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    onSend(t);
  }

  useWaitingFor(waiting, {
    title,
    send: onSend,
    focus: () => { form.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); inputRef.current?.focus({ preventScroll: true }); },
  });

  // llacer finished a turn: the answer goes here.
  const wasBusy = useRef(false);
  useEffect(() => {
    const el = inputRef.current;
    if (busy) { wasBusy.current = true; return; }
    if (!waiting || !wasBusy.current || !el) return;
    wasBusy.current = false;
    if (!typingElsewhere(el) && onScreen(el)) el.focus({ preventScroll: true });
  }, [busy, waiting]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <form ref={form} className={`rv-ask${waiting ? " waiting" : ""}`} onSubmit={submit}>
      {waiting && <div className="rv-wait" aria-hidden="true">↳ llacer is waiting for you</div>}
      <div className="rv-row">
        <textarea ref={inputRef} rows={2} value={text} placeholder={placeholder} aria-label="Reply to llacer"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e); }} />
        <button type="submit" className="btn-primary" disabled={!text.trim()}>{busy ? "Add" : "Send"}</button>
      </div>
    </form>
  );
}
