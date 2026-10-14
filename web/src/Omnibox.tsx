// The ask box, on every view: type a question and press Enter to ask it (a conversation), or pick
// from the jump-to list that opens over the view as you type (the people, places, projects and
// dates the text names, and for a few words, entries too) to open that in Explore. Past ten words
// it's a prompt being written, so the list goes away. The list rises above the box (or drops below
// it at the top of a phone), best match at the top: the arrow key pointing at the list walks into
// it at the best match, the arrows then move through it (past its far end is the box again), Enter
// on a row jumps, Esc puts the list away until the next keystroke. Photos pasted or dropped on the box go with the next message (onFiles).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { api, type SearchHit, type SearchResponse } from "./api.ts";
import { HitButton } from "./Search.tsx";
import { imageFiles } from "./photos.ts";

/** Past this many words the text is a prompt, not something to jump to. */
const JUMP_WORDS = 10;

export function Omnibox({ value, onChange, onAsk, onJump, below, placeholder, inputRef, onUnlock, onFiles, attached, children }: {
  value: string; onChange(v: string): void;
  /** Enter with no row picked. */
  onAsk(): void;
  onJump(hit: SearchHit): void;
  /** The list drops below the box (at the top of the screen) instead of rising above it. */
  below?: boolean;
  placeholder: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onUnlock?: () => void;
  /** Photos pasted or dropped into the box. */
  onFiles?: (files: File[]) => void;
  /** Photos waiting to go with the message, shown above the box. */
  attached?: ReactNode;
  /** The send button or the orb. */
  children?: ReactNode;
}) {
  const [res, setRes] = useState<SearchResponse | null>(null);
  /** The picked row, or -1: the box itself. */
  const [active, setActive] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const [focused, setFocused] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const q = value.trim();
  const jumps = q.length >= 2 && q.split(/\s+/).length <= JUMP_WORDS;
  useEffect(() => {
    setDismissed(false);
    setActive(-1);
    if (!jumps) { setRes(null); return; }
    let live = true;
    const t = setTimeout(() => api.explore.mentions(value.slice(-500)).then((r) => live && setRes(r), () => {}), 150);
    return () => { live = false; clearTimeout(t); };
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const hits = jumps ? res?.hits ?? [] : [];
  const open = focused && !dismissed && hits.length > 0;

  function jump(hit: SearchHit) {
    setRes(null);
    setActive(-1);
    onJump(hit);
  }

  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget;
    const into = below ? "ArrowDown" : "ArrowUp";
    // In a box of several lines, the arrow moves the caret until it's on the line nearest the list.
    const atEdge = !(below ? el.value.slice(el.selectionEnd) : el.value.slice(0, el.selectionStart)).includes("\n");
    if (open && active < 0 && e.key === into && atEdge) {
      e.preventDefault();
      setActive(0);
    } else if (open && active >= 0 && e.key === "ArrowDown") {
      e.preventDefault();
      // Below the box the last row stays put; above it, past the last row is the box again.
      setActive((a) => (a < hits.length - 1 ? a + 1 : below ? a : -1));
    } else if (open && active >= 0 && e.key === "ArrowUp") {
      e.preventDefault();
      // Above the box the best row stays put; below it, past the best row is the box again.
      setActive((a) => (below || a > 0 ? a - 1 : a));
    } else if (open && e.key === "Escape") {
      e.preventDefault();
      setDismissed(true);
      setActive(-1);
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (open && hits[active]) jump(hits[active]);
      else onAsk();
    }
  }

  return (
    <div className={`omni${below ? " below" : ""}`} ref={box} onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) setFocused(false); }}>
      {open && (
        <div className="omni-jumps">
          <div className="omni-h">Jump to <span className="fine">{below ? "↓" : "↑"} to pick · Enter on a row opens it in Explore · Enter in the box asks</span></div>
          {/* Best first, at the top. */}
          <ul id="omni-list" role="listbox" aria-label="Jump to" className="palette-list">
            {hits.map((h, i) => (
              <li key={`${h.kind}/${h.id}`} id={`omni-${i}`} role="option" aria-selected={i === active}>
                <HitButton hit={h} onHover={() => setActive(i)} onPick={() => jump(h)} />
              </li>
            ))}
          </ul>
          {res?.private_skipped && hits.some((h) => h.kind === "entry") && (
            <p className="fine omni-note">◌ Private entries weren't searched (locked).{onUnlock && <> <button type="button" className="linkbtn" onMouseDown={(e) => e.preventDefault()} onClick={onUnlock}>Unlock</button></>}</p>
          )}
        </div>
      )}
      {attached}
      <form className="compose" onSubmit={(e) => { e.preventDefault(); onAsk(); }}
        onDragOver={onFiles ? (e) => { if ([...e.dataTransfer.items].some((i) => i.kind === "file")) e.preventDefault(); } : undefined}
        onDrop={onFiles ? (e) => { const f = imageFiles(e.dataTransfer.files); if (f.length) { e.preventDefault(); onFiles(f); } } : undefined}>
        <textarea ref={inputRef} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={key} rows={1}
          onPaste={onFiles ? (e) => { const f = imageFiles(e.clipboardData.files); if (f.length) { e.preventDefault(); onFiles(f); } } : undefined}
          placeholder={placeholder} aria-label="Ask, or jump to something" role="combobox" aria-autocomplete="list"
          aria-expanded={open} aria-controls="omni-list" aria-activedescendant={open && active >= 0 ? `omni-${active}` : undefined} />
        {children}
      </form>
    </div>
  );
}
