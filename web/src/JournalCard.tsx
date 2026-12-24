// An entry a chat put in the journal, as a card in the chat: when it happened, what it is and what
// it's linked to, with Edit and "Don't journal". A private one can't be mistaken for the rest: a rose
// border, and "Private · encrypted" over it. What was added to an entry that was already there says
// so, and "Don't journal" takes out only that. Out of the journal, the card says so and offers Undo.
import { useEffect, useState } from "react";
import { cardWhen, kindOf, useJournal, type Card } from "./journal.ts";

export const Lock = ({ size = 12 }: { size?: number }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);

const list = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "));
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function JournalCard({ card }: { card: Card }) {
  const journal = useJournal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => journal.watch({ key: card.key, id: card.id }), [journal.watch, card.key, card.id]);

  const live = journal.live(card.id);
  const added = card.facts?.added;
  const facts = live?.card ?? card.facts;
  const title = live?.title ?? card.title ?? "Journal entry";
  const isPrivate = live ? !!live.private : !!card.private;
  const name = added ? `Added to ${title}` : title;
  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    setError("");
    await f().catch((err: Error) => setError(err.message));
    setBusy(false);
  };

  if (journal.status(card) === "gone") {
    return (
      <div className="jcard out" role="group" aria-label={`Not in the journal: ${name}`}>
        <div className="jc-row">
          <div className="jc-main"><s>{name}</s><div className="jc-detail" role="status">{added ? "What was added is out of the entry" : "Not in the journal"}</div></div>
          {journal.canUndo(card) && <div className="jc-acts"><button type="button" disabled={busy} onClick={() => void act(() => journal.undo(card))}>Undo</button></div>}
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }
  const when = facts && cardWhen(facts);
  const parts = facts?.parts ? `${facts.parts} private part${facts.parts === 1 ? "" : "s"}` : undefined;
  const detail = isPrivate ? "Hidden in Today while locked"
    : added?.text ?? capital([when?.time, facts?.links?.length ? `linked ${list(facts.links)}` : undefined, parts].filter(Boolean).join(" · "));
  return (
    <div className={`jcard${isPrivate ? " private" : ""}`} role="group" aria-label={`${isPrivate ? "Private journal entry" : "Journal entry"}: ${name}`}>
      {isPrivate && <div className="jc-band"><Lock />Private · encrypted</div>}
      <div className="jc-row">
        {when && <time className="jc-when" dateTime={facts!.occurred}><b>{when.day}</b><span>{when.at}</span></time>}
        <div className="jc-main">
          <div className="jc-kind">{kindOf(facts?.type)}</div>
          <div className="jc-title">{name}</div>
          {detail && <div className="jc-detail">{detail}</div>}
        </div>
        <div className="jc-acts">
          {journal.edit && <button type="button" aria-label={`Edit ${title}`} onClick={() => journal.edit!(card)}>Edit</button>}
          <button type="button" disabled={busy} title={added ? "Takes what was added back out of the entry" : "Takes it out of the journal (you can undo it)"} onClick={() => void act(() => journal.remove(card))}>Don't journal</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
