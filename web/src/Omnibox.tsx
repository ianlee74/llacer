// The box behind "Jump or ask" (AskBox.tsx): type a question and press Enter to ask it, or pick from
// the jump-to list that opens over the view as you type (the people, places, projects and dates the
// text names, and for a few words, entries too) to open that in Explore. Past ten words it's a
// prompt being written, so the list goes away. The list drops below the box: the down arrow walks
// into it, the up arrow back out, Enter on a row jumps, Esc puts the list away until the next
// keystroke.
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { api, type SearchHit, type SearchResponse } from "./api.ts";
import { HitButton } from "./Search.tsx";

/** Past this many words the text is a prompt, not something to jump to. */
const JUMP_WORDS = 10;

export function Omnibox({ value, onChange, onAsk, onJump, placeholder, inputRef, onUnlock }: {
  value: string; onChange(v: string): void;
  /** Enter with no row picked. */
  onAsk(): void;
  onJump(hit: SearchHit): void;
  placeholder: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onUnlock?: () => void;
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
    // In a box of several lines, the arrow moves the caret until it's on the last line.
    const atEdge = !el.value.slice(el.selectionEnd).includes("\n");
    if (open && e.key === "ArrowDown" && (active >= 0 || atEdge)) {
      e.preventDefault();
      setActive((a) => Math.min(hits.length - 1, a + 1));
    } else if (open && e.key === "ArrowUp" && active >= 0) {
      e.preventDefault();
      setActive((a) => a - 1);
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
    <div className="omni" ref={box} onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) setFocused(false); }}>
      {open && (
        <div className="omni-jumps">
          <div className="omni-h">Jump to <span className="fine">↓ to pick · Enter on a row opens it in Explore · Enter in the box asks</span></div>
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
      <form onSubmit={(e) => { e.preventDefault(); onAsk(); }}>
        <textarea ref={inputRef} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={key} rows={1}
          placeholder={placeholder} aria-label="Ask, or jump to something" role="combobox" aria-autocomplete="list"
          aria-expanded={open} aria-controls="omni-list" aria-activedescendant={open && active >= 0 ? `omni-${active}` : undefined} />
      </form>
    </div>
  );
}
