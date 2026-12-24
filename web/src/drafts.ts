// What's typed and attached in each chat but not sent yet, so switching tabs or hiding the pane
// loses nothing. Kept until the page reloads.
import { useCallback, useRef, useState } from "react";
import { MAX_PHOTOS, uploadPhoto, type Attachment } from "./photos.ts";

export interface Draft {
  text: string;
  /** Uploaded as soon as they're picked. */
  photos: Attachment[];
  /** What the box asks for, when it isn't the usual ("What should change?"). */
  placeholder?: string;
}

const EMPTY: Draft = { text: "", photos: [] };

export function useDrafts(onError: (err: Error) => void) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const latest = useRef(drafts);
  const report = useRef(onError);
  report.current = onError;
  const update = useCallback((id: string, fn: (d: Draft) => Draft) => {
    latest.current = { ...latest.current, [id]: fn(latest.current[id] ?? EMPTY) };
    setDrafts(latest.current);
  }, []);

  const addPhotos = useCallback((id: string, files: File[]) => {
    const room = MAX_PHOTOS - (latest.current[id] ?? EMPTY).photos.length;
    for (const file of files.slice(0, Math.max(0, room))) {
      const a: Attachment = { key: `${Date.now()}-${Math.random()}`, preview: URL.createObjectURL(file) };
      update(id, (d) => ({ ...d, photos: [...d.photos, a] }));
      const set = (patch: Partial<Attachment>) => update(id, (d) => ({ ...d, photos: d.photos.map((x) => (x.key === a.key ? { ...x, ...patch } : x)) }));
      uploadPhoto(file).then((r) => set({ id: r.id }), (err: Error) => {
        report.current(err);
        set({ error: err.message });
      });
    }
  }, [update]);

  return {
    of: (id: string): Draft => drafts[id] ?? EMPTY,
    /** Something's typed or attached (also right after a change, before it renders). */
    has: useCallback((id: string) => { const d = latest.current[id]; return !!d && (!!d.text.trim() || d.photos.length > 0); }, []),
    setText: useCallback((id: string, text: string) => update(id, (d) => ({ ...d, text })), [update]),
    /** Adds what was dictated after what's there by now. */
    addText: useCallback((id: string, text: string) => update(id, (d) => ({ ...d, text: d.text.trim() ? `${d.text.trimEnd()} ${text}` : text })), [update]),
    setPlaceholder: useCallback((id: string, placeholder?: string) => update(id, (d) => ({ ...d, placeholder })), [update]),
    addPhotos,
    dropPhoto: useCallback((id: string, key: string) => update(id, (d) => ({
      ...d, photos: d.photos.filter((x) => { if (x.key === key) URL.revokeObjectURL(x.preview); return x.key !== key; }),
    })), [update]),
    /** Sent. */
    clear: useCallback((id: string) => update(id, (d) => { for (const a of d.photos) URL.revokeObjectURL(a.preview); return EMPTY; }), [update]),
  };
}
