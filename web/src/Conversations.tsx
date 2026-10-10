// Converse's history: the conversations so far, newest first. Open one to read it or carry it on;
// archive what's finished (it comes back if you talk in it again), or delete it for good.
// Shown in Converse's left rail on a wide screen, and in a sheet from the conversation bar otherwise.
import { useState } from "react";
import type { ConversationInfo } from "./api.ts";
import { Modal } from "./Dialogs.tsx";

export interface ConversationListProps {
  items: ConversationInfo[] | null;
  currentId: string;
  /** Conversations with a turn in flight, or a reply not yet seen (in this tab). */
  busyIds: string[];
  unseenIds: string[];
  onOpen(id: string): void;
  onArchive(id: string, archived: boolean): void;
  onDelete(id: string): void;
  /** Absent without a private tier. */
  onMakePrivate?: (id: string) => void;
}

/** "14:05", "Tue", "3 Oct", "3 Oct 2025": when a conversation was last added to. */
function when(iso: string): string {
  const d = new Date(iso), now = new Date();
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (days < 6) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

export function ConversationList({ items, currentId, busyIds, unseenIds, onOpen, onArchive, onDelete, onMakePrivate }: ConversationListProps) {
  const [archived, setArchived] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  if (!items) return <p className="fine conv-list-empty">Loading…</p>;
  const shown = items.filter((c) => !!c.archived === archived);
  const archivedCount = items.filter((c) => c.archived).length;
  return (
    <div className="conv-list">
      {shown.length === 0 && <p className="fine conv-list-empty">{archived ? "Nothing archived." : "No conversations yet."}</p>}
      <ul>
        {shown.map((c) => {
          const busy = c.running || busyIds.includes(c.id);
          const title = c.title ?? (c.private ? "Private conversation" : "Conversation");
          return (
            <li key={c.id} className={`conv-row${c.id === currentId ? " on" : ""}`}>
              {confirming === c.id ? (
                <div className="conv-confirm" role="group" aria-label="Delete this conversation?">
                  <span>Delete for good?</span>
                  <button type="button" className="linkbtn danger" onClick={() => { setConfirming(null); onDelete(c.id); }}>Delete</button>
                  <button type="button" className="linkbtn" onClick={() => setConfirming(null)}>Keep</button>
                </div>
              ) : (
                <>
                  <button type="button" className="conv-open" onClick={() => onOpen(c.id)} aria-current={c.id === currentId || undefined}
                    title={c.private && !c.title ? "Private: unlock to read it" : title}>
                    <span className="conv-title">
                      {c.private && <span className="conv-lock" aria-label="private">◌ </span>}
                      {title}
                    </span>
                    <span className="conv-meta mono">
                      {busy ? <span className="conv-dot live" title="llacer is answering" /> : unseenIds.includes(c.id) ? <span className="conv-dot" title="New reply" /> : null}
                      {when(c.updated)}
                    </span>
                  </button>
                  <span className="conv-actions">
                    {onMakePrivate && !c.private && (
                      <button type="button" className="conv-act" onClick={() => onMakePrivate(c.id)}
                        title="Make private: encrypted from now on, what's been said included. Reading it needs an unlock." aria-label={`Make private: ${title}`}>◌</button>
                    )}
                    <button type="button" className="conv-act" onClick={() => onArchive(c.id, !c.archived)}
                      title={c.archived ? "Move back to conversations" : "Archive"} aria-label={c.archived ? `Unarchive ${title}` : `Archive ${title}`}>
                      {c.archived ? "↥" : "↧"}
                    </button>
                    <button type="button" className="conv-act" onClick={() => setConfirming(c.id)} disabled={busy}
                      title={busy ? "Wait for the reply to finish" : "Delete"} aria-label={`Delete ${title}`}>×</button>
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {(archived || archivedCount > 0) && (
        <button type="button" className="linkbtn conv-archived" onClick={() => setArchived(!archived)}>
          {archived ? "← Conversations" : `Archived (${archivedCount})`}
        </button>
      )}
    </div>
  );
}

/** The history in a sheet, where there's no rail for it. */
export function ConversationsSheet(props: ConversationListProps & { onNew(): void; onClose(): void }) {
  const { onNew, onClose, onOpen } = props;
  return (
    <Modal label="Conversations" onClose={onClose} className="conv-sheet">
      <div className="conv-sheet-h">
        <h2>Conversations</h2>
        <button type="button" className="pill-btn" onClick={() => { onNew(); onClose(); }}>+ New</button>
      </div>
      <ConversationList {...props} onOpen={(id) => { onOpen(id); onClose(); }} />
    </Modal>
  );
}
