// One message in a conversation with llacer: the user's bubble, or llacer's reply as it streams
// in (tool activity, a card for each entry it put in the journal, Markdown with chips and draft
// cards, what else it changed, and the asks for an unlock or API credits). The Assistant shows these,
// and so does a draft reviewed on Today.
import { FIX_CLAUDE_CODE, type TurnUsage } from "./api.ts";
import { toolWords, type Change, type Item, type Reply } from "./chat.ts";
import { cardsOf } from "./journal.ts";
import { JournalCard } from "./JournalCard.tsx";
import { Chip, Markdown } from "./Markdown.tsx";
import { uploadUrl } from "./photos.ts";

const CHANGE_WORDS: Record<string, Record<Change["change"], string>> = {
  entry: { created: "Saved entry", updated: "Updated entry", resolved: "Updated entry" },
  topic: { created: "New record", updated: "Updated record", resolved: "Updated record" },
  todo: { created: "Added to-do", updated: "Updated to-do", resolved: "Closed to-do" },
};

export function Message({ item, last, busy, unlockedNow, onJournal, onSave, onChange, onCardChanges, wasPublic, onUnlock, onRecheck, onApproval, onUnqueue, onReadAloud, stamp = when }: {
  item: Item; last: boolean; busy: boolean; unlockedNow: boolean;
  /** How a message's time reads. Default: with its date. */
  stamp?: (iso: string) => string;
  /** "Journal this" under the user's message (left out where it wouldn't make sense). */
  onJournal?: (text: string) => void; onSave(r: Reply, message?: string): void; onChange(): void;
  /** The latest draft card's unsaved changes (Markdown.tsx DraftActions.report). */
  onCardChanges?: (changes: string, parts: { text: string; isPrivate: boolean }[]) => void;
  /** Parts the user made public on earlier cards (useChat's cardPublic). */
  wasPublic?: readonly string[];
  onUnlock(r: Reply): void; onRecheck(r: Reply): void; onApproval(r: Reply, yes: boolean): void; onUnqueue(key: string): void; onReadAloud?: (r: Reply) => void;
}) {
  if (item.role === "me") {
    return (
      <div className="mine">
      <div className={`msg-me${item.queued ? " queued" : ""}`}>
        {item.photos?.length ? (
          <span className="msg-photos">
            {item.photos.map((id) => (
              <a key={id} href={uploadUrl(id)} target="_blank" rel="noreferrer">
                <img src={uploadUrl(id)} alt="Photo sent" loading="lazy" onError={(e) => { e.currentTarget.parentElement!.classList.add("gone"); }} />
              </a>
            ))}
          </span>
        ) : null}
        {item.text}
      </div>
        <span className="via">
          {item.at && <time dateTime={item.at} title={when(item.at)}>{stamp(item.at)}</time>}
          {item.voice && <span>🎙 spoken</span>}
          {item.queued
            ? <span>sends when llacer is done · <button type="button" className="linkbtn" onClick={() => onUnqueue(item.key)}>Take back</button></span>
            : onJournal && item.text && <button type="button" className="linkbtn" onClick={() => onJournal(item.text)}>Journal this</button>}
        </span>
      </div>
    );
  }
  const r = item;
  const draftActive = last && r.done && !busy;
  const { cards, rest } = cardsOf(r);
  return (
    <div className="answer">
      <div className="who"><i />llacer</div>
      {r.tools.length > 0 && (
        <ul className="tools" aria-label="What llacer did">
          {r.tools.map((t, j) => (
            <li key={j} title={t.summary} className={t.ok === false ? "failed" : ""}>
              {toolWords(t.name, t.summary)}{t.ok === undefined ? (r.done ? "" : "…") : t.ok ? " ✓" : " ✗"}
            </li>
          ))}
        </ul>
      )}
      {cards.map((c) => <JournalCard key={c.key} card={c} />)}
      {(r.text || !r.done) && (
        <div className={r.done ? "" : "streaming"}>
          <Markdown text={r.text} draft={{ active: draftActive, save: (message) => onSave(r, message), change: onChange, report: onCardChanges, wasPublic }} />
          {!r.done && !r.text && <span className="cursor" aria-hidden="true" />}
        </div>
      )}
      {rest.length > 0 && (
        <div className="changes">
          {rest.map((c, j) => (
            <div key={j} className="change">
              <span className="k">✓ {CHANGE_WORDS[c.ref.kind][c.change]}</span>
              {c.ref.kind === "todo" ? <span>{c.ref.title}</span> : <Chip target={{ kind: c.ref.kind, id: c.ref.id }} label={c.ref.title ?? c.ref.id} />}
              {c.ref.private && <span className="mono">· encrypted</span>}
            </div>
          ))}
        </div>
      )}
      {r.waiting && !unlockedNow && (
        <div className="banner lock">◌ llacer is waiting for you to unlock. <button type="button" className="linkbtn" onClick={() => onUnlock(r)}>Unlock</button></div>
      )}
      {r.hidden && !r.waiting && (
        <div className="banner lock">
          {unlockedNow
            ? <>◌ Private entries weren't included in this answer. Now unlocked: {last ? <button type="button" className="linkbtn" onClick={() => onRecheck(r)} disabled={busy}>check again</button> : "ask again"}.</>
            : <>◌ Private entries weren't included (locked). <button type="button" className="linkbtn" onClick={() => onUnlock(r)}>Unlock</button> to include them.</>}
        </div>
      )}
      {r.approval && !r.declined && (
        <div className="approval" role="group" aria-label="Use API credits?">
          <p><b>Claude Code isn't available.</b> {r.approval.reason}</p>
          <p><b>Use API credits for this conversation?</b></p>
          <p className="fine">Your API key pays for it ({r.approval.model}). Tokens and an estimated cost show under each reply. You'll be asked again in the next conversation.</p>
          {last
            ? <div className="approval-actions">
                <button type="button" className="btn-primary" disabled={busy} onClick={() => onApproval(r, true)}>Use API credits</button>
                <button type="button" className="pill-btn" disabled={busy} onClick={() => onApproval(r, false)}>Not now</button>
              </div>
            : <p className="fine">Send a new message to be asked again.</p>}
        </div>
      )}
      {r.approval && r.declined && <div className="error">Not sent. {FIX_CLAUDE_CODE}</div>}
      {r.status && <div className="status">{r.status}</div>}
      {r.error && <div className="error">{r.error}</div>}
      {r.usage && <UsageLine usage={r.usage} />}
      {r.done && r.sent && <time className="sent" dateTime={r.sent} title={when(r.sent)}>{stamp(r.sent)}</time>}
      {r.done && r.text && onReadAloud && (
        <div className="answer-actions"><button type="button" className="linkbtn" onClick={() => onReadAloud(r)}>▶ Read aloud</button></div>
      )}
    </div>
  );
}

/** "Oct 13, 2026, 3:42 PM": when a message or a reply was sent. */
export const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

const tokens = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Under a reply that used the API key: tokens, and roughly what they cost. */
function UsageLine({ usage: u }: { usage: TurnUsage }) {
  const input = u.input_tokens + u.cache_read_tokens + u.cache_write_tokens;
  const cost = u.cost_usd === undefined ? "cost unknown" : u.cost_usd < 0.01 ? "≈ <$0.01" : `≈ $${u.cost_usd.toFixed(2)}`;
  const title = `${u.requests} request${u.requests === 1 ? "" : "s"} · ${u.input_tokens} uncached input, ${u.cache_read_tokens} cache read, `
    + `${u.cache_write_tokens} cache write, ${u.output_tokens} output tokens. Estimated from list prices${u.web_searches ? ", search fees included" : ""}.`;
  const searches = u.web_searches ? ` · ${u.web_searches} web search${u.web_searches === 1 ? "" : "es"}` : "";
  return (
    <div className="usage" title={title}>
      API credits · {u.model} · {tokens(input)} in{u.cache_read_tokens ? ` (${tokens(u.cache_read_tokens)} cached)` : ""} · {tokens(u.output_tokens)} out{searches} · {cost}
    </div>
  );
}
