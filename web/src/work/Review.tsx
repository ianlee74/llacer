// A draft reviewed with llacer before it's saved (Today). "Review with llacer" sends what was
// written, with its template, type and project, into a conversation of its own: llacer asks about
// what's unclear or missing, then shows a draft entry to approve. Saving it writes the entry the
// journal way (dated facts as events on the timeline, people and places linked), and the review
// leaves Today: the draft is gone, its conversation archived. The draft remembers its conversation,
// so a reload (or another device) picks the review up where it was.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Opening, type VaultRef, type WorkDraft, type WorkEntry, type WorkProject } from "../api.ts";
import { useChat, type Reply } from "../chat.ts";
import { useJournal } from "../journal.ts";
import { Markdown } from "../Markdown.tsx";
import { Message } from "../Message.tsx";
import { ReplyBox } from "./ReplyBox.tsx";
import { waitsForAnswer } from "./waiting.ts";

/** Between the user's notes and what Today tells llacer about them, in the first message. */
const FROM_TODAY = "\n\n[From the Today page's journal editor.";

/** The first message of a review: "Journal this:", the notes, then how to treat them. */
export function reviewMessage(d: WorkDraft, projects: WorkProject[]): string {
  const project = d.project ? projects.find((p) => p.slug === d.project) : undefined;
  const details = [
    d.template && `template: ${d.template}`,
    d.type && `type: ${d.type}`,
    d.project && `project: ${project ? `${project.title} (${d.project})` : d.project}`,
  ].filter(Boolean).join(" · ");
  const notes = [d.title.trim() && `# ${d.title.trim()}`, d.body.trim()].filter(Boolean).join("\n\n");
  return `Journal this: ${notes}${FROM_TODAY} I started writing at ${d.started.slice(11, 16)} on ${d.started.slice(0, 10)}${details ? ` (${details})` : ""}.`
    + " Review it with me before anything is saved: ask about whatever is unclear or missing that's worth recording"
    + " (who was there, where, when things happened, how it went), a few short questions at a time, then show the draft."
    + " Keep my words and the template's sections. Put the dated facts it mentions in events so they land on the timeline,"
    + ` and link the people, places and topics. Save it with occurred ${d.started}${d.type ? `, type ${d.type}` : ""}${d.project ? `, project ${d.project}` : ""};`
    + " each unchecked \"- [ ]\" item also becomes a to-do linked to the entry.]";
}

/** The most an opening's question or context may be (the server's limit). */
const OPENING_MAX = 2000;

/**
 * How a talk about a flagged entry (⚑) opens: its flags, as llacer's own questions, straight from
 * the background review that raised them. Nothing goes to Claude until the user answers.
 */
export function discussOpening(e: WorkEntry): Opening {
  const flags = (e.flags ?? []).map((f) => `- ${f}`).join("\n");
  const ask = `I flagged “${e.title}”:\n${flags}`;
  return {
    ask: ask.length > OPENING_MAX ? `${ask.slice(0, OPENING_MAX - 1)}…` : ask,
    context: `your flags on journal entry “${e.title}”, id ${e.id}, occurred ${e.occurred}, from its ⚑ on the Today page.`
      + " Read the entry and apply what the user answers or agrees to: add new people and places as topics and link them, fix the metadata, or edit the text if they ask."
      + " Then go on with any flags they didn't answer, a few at a time."
      + " Once they're all covered (or the user says to drop the rest), clear the flags with update_entry_meta flags: []",
  };
}

/** The notes in a review's first message (without what Today told llacer). */
const notesOf = (text: string) => {
  const t = text.replace(/^Journal this:\s*/, "");
  const at = t.indexOf(FROM_TODAY);
  return at < 0 ? t : t.slice(0, at);
};

/** The entry llacer saved from the review, if this reply saved it. */
const savedEntry = (r: Reply): VaultRef | undefined =>
  r.changes.find((c) => c.ref.kind === "entry" && (c.change === "created" || c.tool === "append_to_entry"))?.ref;

export function DraftReview({ draft, seed, unlockedNow, onUnlock, onSaved, onBack, onSignedOut }: {
  draft: WorkDraft & { conversation: string };
  /** The first message, when the review starts now (otherwise it's read back from the server). */
  seed?: string;
  unlockedNow: boolean; onUnlock(): void;
  /** llacer saved the entry: the review is over. */
  onSaved(entry: VaultRef): void;
  /** Back to writing the draft (the conversation stays in the Assistant's history, archived). */
  onBack(): void;
  onSignedOut?: () => void;
}) {
  const journal = useJournal();
  const chat = useChat({ id: draft.conversation, remember: false, onSignedOut: () => onSignedOut?.(), onChange: journal.noted });
  const [placeholder, setPlaceholder] = useState("Answer llacer…");
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (seed) void chat.send(seed);
    else void chat.reload();
  }, []);

  const { items, busy, current } = chat;
  const lastReply = useMemo(() => items.findLast((i): i is Reply => i.role === "llacer"), [items]);
  const firstMe = items.find((i) => i.role === "me");

  // The entry is saved: once that reply is done, the review is over.
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    const saved = items.map((i) => (i.role === "llacer" && i.done ? savedEntry(i) : undefined)).find(Boolean);
    if (!saved || busy) return;
    done.current = true;
    void Promise.allSettled([api.work.discardDraft(draft.id), api.archiveConversation(draft.conversation, true)]).then(() => onSaved(saved));
  }, [items, busy]);

  // Follow the conversation as it grows.
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, lastReply?.text.length]);

  function send(t: string) {
    setPlaceholder("Answer llacer…");
    void chat.send(t);
  }

  return (
    <div className="review">
      <div className="rv-log" ref={log} aria-live="polite">
        {current.state === "loading" && <div className="skel" />}
        {current.state === "locked" && (
          <div className="banner lock">◌ This review touched private data, so it's encrypted. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button> to carry on.</div>
        )}
        {current.state === "error" && (
          <div className="banner err" role="alert">
            Couldn't load this review: {current.error} <button type="button" className="linkbtn" onClick={() => void chat.reload()}>Try again</button> · <button type="button" className="linkbtn" onClick={onBack}>Back to editing</button>
          </div>
        )}
        {items.map((m) => m === firstMe
          ? (
            <details key={m.key} className="rv-notes">
              <summary>What you wrote</summary>
              <Markdown text={notesOf(m.text)} />
            </details>
          )
          : (
            <Message key={m.key} item={m} last={m === lastReply} busy={busy} unlockedNow={unlockedNow}
              onSave={(_r, message) => void chat.send(message ?? "save")} onCardChanges={chat.noteCard} wasPublic={chat.cardPublic}
              onChange={() => { setPlaceholder("What should change?"); input.current?.focus(); }}
              onUnlock={onUnlock}
              onRecheck={() => void chat.send("I've unlocked. Please check again.")}
              onApproval={(r, yes) => void chat.answerApproval(r, yes)}
              onUnqueue={chat.unqueue} />
          ))}
      </div>
      <ReplyBox title={`Review of “${draft.title || "your draft"}”`} waiting={waitsForAnswer(busy, current.state, lastReply)} busy={busy} placeholder={placeholder} inputRef={input} onSend={send} />
    </div>
  );
}
