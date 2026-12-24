// "Edit" on a card in the chat: the entry in Today's own editor (its text, times, type and
// project), in a dialog, so the chat stays where it is.
import { useEffect, useState } from "react";
import { api, Locked, type WorkEntry, type WorkProject } from "./api.ts";
import { Modal } from "./Dialogs.tsx";
import { EntryCard } from "./work/Entries.tsx";

export function JournalEditor({ id, title, onUnlock, onClose }: { id: string; title?: string; onUnlock(): void; onClose(): void }) {
  const [entry, setEntry] = useState<WorkEntry | null>(null);
  const [projects, setProjects] = useState<WorkProject[]>([]);
  const [error, setError] = useState<{ text: string; locked: boolean } | null>(null);
  useEffect(() => {
    let on = true;
    api.work.entry(id).then((e) => { if (on) setEntry(e); }, (err: Error) => { if (on) setError({ text: err.message, locked: err instanceof Locked }); });
    api.work.projects().then((r) => { if (on) setProjects(r.items); }, () => {});
    return () => { on = false; };
  }, [id]);
  return (
    <Modal label={`Edit ${entry?.title ?? title ?? "the entry"}`} className="jc-editor" onClose={onClose}>
      {!entry && !error && <div className="skel" />}
      {error && (
        <>
          <p className="error" role="alert">{error.text}</p>
          <div className="row">
            <button type="button" className="pill-btn" onClick={onClose}>Close</button>
            {error.locked && <button type="button" className="btn-primary" onClick={onUnlock}>Unlock</button>}
          </div>
        </>
      )}
      {entry && <div className="log nested"><EntryCard entry={entry} projects={projects} onChanged={setEntry} onClosed={onClose} startEditing focused onUnlock={onUnlock} /></div>}
    </Modal>
  );
}
