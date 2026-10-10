// Beside Converse on a wide screen: everything the conversation has touched (what llacer cited
// and what it changed), and the whole record of whatever is opened from it, in place of the peek
// sheet. On the widest screens a rail on the other side holds the conversations so far, ideas to
// ask and the brain's counts.
import { useMemo } from "react";
import type { ContextResponse, Suggestion } from "./api.ts";
import type { Item } from "./chat.ts";
import { Chip, llacerLinks, type LinkTarget } from "./Markdown.tsx";
import { ConversationList, type ConversationListProps } from "./Conversations.tsx";
import { RecordPanel, type RecordActions } from "./Record.tsx";

type Ref = LinkTarget & { label: string };

/** What the conversation mentioned or changed, newest first, once each. */
function touched(items: Item[]): { changed: Ref[]; topics: Ref[]; entries: Ref[]; dates: Ref[] } {
  const seen = new Set<string>();
  const out = { changed: [] as Ref[], topics: [] as Ref[], entries: [] as Ref[], dates: [] as Ref[] };
  const add = (list: Ref[], r: Ref) => {
    const k = `${r.kind}/${r.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    list.push(r);
  };
  for (const i of [...items].reverse()) {
    if (i.role !== "llacer") continue;
    for (const c of i.changes) if (c.ref.kind !== "todo") add(out.changed, { kind: c.ref.kind, id: c.ref.id, label: c.ref.title ?? c.ref.id });
    for (const l of llacerLinks(i.text)) add(l.kind === "topic" ? out.topics : l.kind === "entry" ? out.entries : out.dates, l);
  }
  return out;
}

export function ConverseContext({ items, open, reloadKey, actions, onBack, onExplore }: {
  items: Item[];
  /** What's opened in the panel, if anything. */
  open: LinkTarget | null;
  reloadKey: string;
  actions: RecordActions;
  onBack(): void;
  onExplore(target: LinkTarget): void;
}) {
  const t = useMemo(() => touched(items), [items]);
  const groups: [string, Ref[]][] = [["Changed", t.changed], ["Mentioned", t.topics], ["Entries", t.entries], ["Dates", t.dates]];
  const any = groups.some(([, list]) => list.length);
  return (
    <aside className="conv-context" aria-label="In this conversation">
      {open ? (
        <>
          <div className="cc-bar">
            <button type="button" className="linkbtn cc-back" onClick={onBack}>← In this conversation</button>
            <button type="button" className="pill-btn" onClick={() => onExplore(open)}>Open in Explore</button>
          </div>
          <RecordPanel sel={open} reloadKey={reloadKey} actions={actions} />
        </>
      ) : (
        <>
          <h2 className="eyebrow cc-h">In this conversation</h2>
          {!any && <p className="muted cc-hint">The people, places and entries llacer mentions gather here. Pick one to read its whole record without leaving the conversation.</p>}
          {groups.map(([name, list]) => list.length > 0 && (
            <section key={name} className="cc-group">
              <h3 className="eyebrow">{name}</h3>
              <div className="chips">{list.map((r) => <Chip key={`${r.kind}/${r.id}`} target={r} label={r.label} />)}</div>
            </section>
          ))}
        </>
      )}
    </aside>
  );
}

export function ConverseRail({ ctx, suggestions, showIdeas, busy, history, onNew, onSuggestion, onSearch, onVoice }: {
  ctx: ContextResponse | null;
  /** The conversations so far. */
  history: ConversationListProps;
  onNew(): void;
  suggestions: Suggestion[];
  /** Ideas sit here once a conversation is going (an empty one shows them in the middle). */
  showIdeas: boolean;
  busy: boolean;
  onSuggestion(s: Suggestion): void;
  onSearch(): void;
  onVoice?: () => void;
}) {
  const todos = ctx?.todos.open ?? 0;
  return (
    <aside className="conv-rail" aria-label="Conversations, ideas and shortcuts">
      <section className="cr-group cr-history">
        <div className="cr-h">
          <h2 className="eyebrow">Conversations</h2>
          <button type="button" className="linkbtn" onClick={onNew}>+ New</button>
        </div>
        <ConversationList {...history} />
      </section>
      {showIdeas && suggestions.length > 0 && (
        <section className="cr-group">
          <h2 className="eyebrow">Ideas</h2>
          <div className="cr-suggest">
            {suggestions.map((s, i) => (
              <button key={i} type="button" disabled={busy} onClick={() => onSuggestion(s)}><small>{s.label}</small>{s.title}</button>
            ))}
          </div>
        </section>
      )}
      {ctx && (
        <section className="cr-group">
          <h2 className="eyebrow">Your brain</h2>
          <dl className="cr-stats">
            <div><dt>Entries</dt><dd className="mono">{ctx.counts.entries}</dd></div>
            <div><dt>Topics</dt><dd className="mono">{ctx.counts.topics}</dd></div>
            <div><dt>Tags</dt><dd className="mono">{ctx.counts.tags}</dd></div>
            {todos > 0 && <div><dt>Open to-dos</dt><dd className="mono">{todos}</dd></div>}
          </dl>
        </section>
      )}
      <section className="cr-group">
        <h2 className="eyebrow">Shortcuts</h2>
        <button type="button" className="cr-key" onClick={onSearch}><span>Jump to anything</span><span className="kbd">Ctrl K</span></button>
        <div className="cr-key"><span>New line</span><span className="kbd">Shift Enter</span></div>
        {onVoice && <button type="button" className="cr-key" onClick={onVoice} disabled={busy}><span>Talk hands-free</span><span className="kbd">◉ Voice</span></button>}
      </section>
    </aside>
  );
}
