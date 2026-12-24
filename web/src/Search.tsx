// Picking a topic, entry or date by name: the other end of a path. (Jumping to one is the ask
// box's list: Omnibox.) Uses the vault's own search, which leaves private entries out while locked.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api, type SearchHit, type SearchResponse } from "./api.ts";
import { TYPE_NAMES } from "./Dialogs.tsx";
import { PHONE, useMedia } from "./hooks.ts";
import { dateLabel } from "./Record.tsx";
import { VaultDot } from "./Vaults.tsx";

const TYPED = new Set(["people", "places", "orgs", "projects", "pets"]);

export function SearchPalette({ title, topicsOnly, onPick, onClose, onUnlock }: {
  title?: string; topicsOnly?: boolean; onPick(hit: SearchHit): void; onClose(): void; onUnlock?: () => void;
}) {
  const phone = useMedia(PHONE);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<SearchResponse | null>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (!q.trim()) { setRes(null); return; }
    let live = true;
    const t = setTimeout(() => api.explore.search(q).then((r) => live && (setRes(r), setActive(0)), () => {}), 120);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const hits = (res?.hits ?? []).filter((h) => !topicsOnly || h.kind === "topic");
  function key(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(hits.length - 1, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Enter" && hits[active]) { e.preventDefault(); onPick(hits[active]); }
  }

  return (
    <div className="scrim top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={title ?? "Search"}>
        <div className="palette-input">
          <span aria-hidden="true">⌕</span>
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} type="search" enterKeyHint="go"
            placeholder={title ?? "Jump to a person, place, entry or date…"} aria-label={title ?? "Search"} role="combobox"
            aria-expanded={hits.length > 0} aria-controls="palette-list" aria-activedescendant={hits.length ? `hit-${active}` : undefined} />
          <button type="button" className="kbd" onClick={onClose}>{phone ? "Close" : "Esc"}</button>
        </div>
        <ul id="palette-list" role="listbox" className="palette-list">
          {hits.map((h, i) => (
            <li key={`${h.kind}/${h.id}`} id={`hit-${i}`} role="option" aria-selected={i === active}>
              <HitButton hit={h} onHover={() => setActive(i)} onPick={() => onPick(h)} />
            </li>
          ))}
        </ul>
        {res && hits.length === 0 && <p className="muted palette-note">Nothing matches “{res.q}”.</p>}
        {res?.private_skipped && !topicsOnly && (
          <p className="fine palette-note">◌ Private entries weren't searched (locked).{onUnlock && <> <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></>}</p>
        )}
        {!res && <p className="fine palette-note">Try a name, a word from an entry, or a date like 2025-09.</p>}
      </div>
    </div>
  );
}

/** One search hit: a colored dot for its kind, its title and snippet, and what it is. */
export function HitButton({ hit: h, onHover, onPick }: { hit: SearchHit; onHover(): void; onPick(): void }) {
  return (
    <button type="button" tabIndex={-1} onMouseEnter={onHover} onMouseDown={(e) => e.preventDefault()} onClick={onPick}>
      <span className={`dot ${h.kind === "topic" ? (TYPED.has(h.type ?? "") ? `c-${h.type}` : "c-none") : h.private ? "c-private" : h.kind === "date" ? "date" : "c-entry"}`} aria-hidden="true" />
      <span className="hit-main">
        <b>{h.kind === "date" ? dateLabel(h.id) : h.title}</b>
        {h.snippet && <small className="snippet">{h.snippet.replace(/[«»]/g, "")}</small>}
      </span>
      <small className="hit-kind">{h.vaults?.map((b) => <VaultDot key={b} id={b} />)}{h.kind === "topic" ? TYPE_NAMES[h.type ?? ""] ?? h.type : h.kind === "date" ? "Date" : `${h.private ? "Private" : "Entry"}${h.date ? ` · ${h.date.slice(0, 10)}` : ""}`}</small>
    </button>
  );
}
