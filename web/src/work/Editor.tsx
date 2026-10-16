// The one editor the Projects view uses everywhere (log entries, drafts, project pages): Markdown
// in a textarea that grows as you type, a small toolbar, and Edit / Split / View. Ctrl E flips
// between writing and reading. Saving is the caller's: useAutosave saves a moment after typing
// stops and every 30 seconds regardless. Where the text can hold private parts (journal entries and
// drafts), ◌ keeps the selected words private (`<private>…</private>`, encrypted when saved), or,
// with the caret in a private part, makes that part public again.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Conflict } from "../api.ts";
import { Markdown } from "../Markdown.tsx";
import { isBlock, parseParts } from "../../../src/shared/private-parts.ts";

export type EditMode = "edit" | "split" | "view";

const SNIPPETS: { label: string; title: string; md: string }[] = [
  { label: "H", title: "Heading", md: "## |" },
  { label: "B", title: "Bold", md: "**|**" },
  { label: "☐", title: "To-do (becomes a to-do when appended)", md: "- [ ] |" },
  { label: "[[ ]]", title: "Link a topic", md: "[[|]]" },
  { label: "▦", title: "Table", md: "| Column | Column |\n|---|---|\n| | |" },
  { label: "◇", title: "Mermaid diagram", md: "```mermaid\nflowchart LR\n  A[Start] --> B[Next step]\n```\n|" },
];

/** The private part (or locked placeholder) the selection is in, if any. */
const partAt = (md: string, a: number, b: number) => parseParts(md).find((p) => p.start <= a && b <= p.end && (a !== b || (p.start < a && a < p.end)));

/** The text with a private part made public: its words stay, the marks go. */
export function unwrapPart(md: string, start: number): string {
  const p = parseParts(md).find((x) => x.start === start);
  if (!p || p.text === undefined) return md;
  const text = isBlock(md, p) ? p.text.trim() : p.text;
  return md.slice(0, p.start) + text + md.slice(p.end);
}

export function MdEditor({ value, onChange, mode, onMode, label, autoFocus, minHeight = 120, fill, onKeyDown, splitOk = true, privateParts }: {
  value: string; onChange(v: string): void; mode: EditMode; onMode(m: EditMode): void; label: string;
  autoFocus?: boolean; minHeight?: number; /** Fill the parent's height (side panel, pages) instead of growing. */ fill?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void; splitOk?: boolean;
  /** Offers ◌: keep the selection private, or make the private part at the caret public. */
  privateParts?: boolean;
}) {
  const ta = useRef<HTMLTextAreaElement>(null);
  /** The selection, to show whether ◌ keeps it private or makes the part it's in public. */
  const [sel, setSel] = useState<[number, number]>([0, 0]);
  const [hint, setHint] = useState("");
  const view = useRef<HTMLDivElement>(null);
  const caret = useRef(0);
  /** Ctrl E flipped the mode: keep the keyboard in the editor (on the text, or on the reading view). */
  const flipped = useRef(false);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el || fill) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(minHeight, el.scrollHeight + 2)}px`;
  }, [value, mode, fill, minHeight]);
  // Focus on opening only when asked (a new draft, an entry opened for editing), and after
  // switching back to writing.
  const first = useRef(true);
  useEffect(() => {
    const wasFirst = first.current;
    first.current = false;
    if (mode === "view" && flipped.current) view.current?.focus({ preventScroll: true });
    flipped.current = false;
    if (mode === "view" || !ta.current || (wasFirst && !autoFocus)) return;
    ta.current.focus({ preventScroll: wasFirst });
    ta.current.setSelectionRange(caret.current || ta.current.value.length, caret.current || ta.current.value.length);
  }, [mode]);

  function insert(md: string) {
    const el = ta.current;
    if (!el) return;
    const [a, b] = [el.selectionStart, el.selectionEnd];
    const sel = value.slice(a, b);
    const [before, after] = md.split("|");
    const lineStart = /^(##|- \[ \]|\||```)/.test(md) && a > 0 && value[a - 1] !== "\n" ? "\n" : "";
    const next = value.slice(0, a) + lineStart + before + sel + (after ?? "") + value.slice(b);
    onChange(next);
    const at = a + lineStart.length + before.length + sel.length;
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at, at); });
  }

  const inPart = privateParts ? partAt(value, sel[0], sel[1]) : undefined;
  /** ◌: the private part at the caret becomes public; otherwise the selected words become private. */
  function togglePrivate() {
    const el = ta.current;
    if (!el) return;
    const [a, b] = [el.selectionStart, el.selectionEnd];
    const p = partAt(value, a, b);
    if (p && p.text === undefined) { setHint("That private part is locked. Unlock to read it or make it public."); return; }
    if (p) {
      const next = unwrapPart(value, p.start);
      onChange(next);
      // The caret stays on the same words, now without the marks around them.
      const inner = value.indexOf(">", p.start) + 1;
      const textEnd = next.length - (value.length - p.end);
      const at = Math.min(p.start + Math.max(0, a - inner), textEnd);
      setHint("");
      requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at, at); setSel([at, at]); });
      return;
    }
    // Spaces at the selection's edges stay outside the part.
    let [s, e] = [a, b];
    while (s < e && /\s/.test(value[s])) s++;
    while (e > s && /\s/.test(value[e - 1])) e--;
    if (s === e) { setHint("Select the words to keep private first, or put the caret in a private part to make it public."); return; }
    if (parseParts(value).some((x) => x.start < e && s < x.end)) { setHint("The selection overlaps a private part. Make that one public first, or select within it."); return; }
    const words = value.slice(s, e);
    const wrapped = /\n\s*\n/.test(words) ? `<private>\n\n${words}\n\n</private>` : `<private>${words}</private>`;
    onChange(value.slice(0, s) + wrapped + value.slice(e));
    const end = s + wrapped.length;
    setHint("");
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(end, end); setSel([end, end]); });
  }

  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    caret.current = e.currentTarget.selectionStart;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "e") {
      e.preventDefault();
      flipped.current = true;
      onMode(mode === "view" ? "edit" : "view");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); insert("**|**"); return; }
    onKeyDown?.(e);
  }

  return (
    <div className={`editor mode-${mode}${fill ? " fill" : ""}`}
      onKeyDown={(e) => {
        // Ctrl E also works while reading (the textarea isn't there then).
        if (mode === "view" && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "e") { e.preventDefault(); flipped.current = true; onMode("edit"); }
      }}>
      <div className="ed-bar">
        {mode !== "view" && (
          <div className="ed-tools" role="toolbar" aria-label="Formatting">
            {SNIPPETS.map((s) => <button key={s.label} type="button" title={s.title} aria-label={s.title} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(s.md)}>{s.label}</button>)}
            {privateParts && (
              <button type="button" className={`ed-private${inPart ? " on" : ""}`} aria-pressed={!!inPart} onMouseDown={(e) => e.preventDefault()} onClick={togglePrivate}
                title={inPart ? (inPart.text === undefined ? "A locked private part: unlock to make it public" : "Make this private part public (its words stay)") : "Keep the selected words private (encrypted when saved)"}>
                {inPart ? "◌ Make public" : "◌ Private"}
              </button>
            )}
          </div>
        )}
        <span className="spacer" />
        <div className="mode" role="group" aria-label="Editor mode">
          <button type="button" aria-pressed={mode === "edit"} onClick={() => onMode("edit")}>Edit</button>
          {splitOk && <button type="button" className="split-only" aria-pressed={mode === "split"} onClick={() => onMode("split")}>Split</button>}
          <button type="button" aria-pressed={mode === "view"} onClick={() => onMode("view")} title="Ctrl E">View</button>
        </div>
        {hint && <p className="ed-hint" role="status">{hint}</p>}
      </div>
      <div className="ed-body">
        {mode !== "view" && (
          <textarea ref={ta} className="mdedit" value={value} aria-label={label} spellCheck
            onChange={(e) => { caret.current = e.target.selectionStart; onChange(e.target.value); }} onKeyDown={key}
            onSelect={privateParts ? (e) => { setSel([e.currentTarget.selectionStart, e.currentTarget.selectionEnd]); setHint(""); } : undefined}
            style={fill ? undefined : { minHeight }} />
        )}
        {mode !== "edit" && (
          <div ref={view} className="mdview" tabIndex={mode === "view" ? 0 : undefined} aria-label={mode === "view" ? `${label} (reading; Ctrl E to write)` : undefined} onDoubleClick={() => mode === "view" && onMode("edit")}>
            {value.trim() ? <Markdown text={value} /> : <p className="muted">Nothing written yet.</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export type SaveState = { state: "saved" | "dirty" | "saving" | "error" | "conflict"; at?: string; error?: string };

/**
 * Saves `value` a moment after it stops changing, and every 30 s while it has unsaved changes.
 * `save` gets the text and returns when it's stored; a Conflict stops autosaving until the
 * caller resolves it (reload, or keep theirs with `force`).
 */
export function useAutosave(value: string, save: (v: string) => Promise<void>, opts: { delay?: number; enabled?: boolean } = {}) {
  const { delay = 900, enabled = true } = opts;
  const saved = useRef(value);
  const latest = useRef(value);
  const busy = useRef<Promise<void> | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const [state, setState] = useState<SaveState>({ state: "saved" });
  latest.current = value;

  const flush = useCallback(async (): Promise<boolean> => {
    if (busy.current) await busy.current.catch(() => {});
    const text = latest.current;
    if (text === saved.current) return true;
    setState({ state: "saving" });
    const run = saveRef.current(text);
    busy.current = run;
    try {
      await run;
      saved.current = text;
      setState(latest.current === text ? { state: "saved", at: new Date().toTimeString().slice(0, 5) } : { state: "dirty" });
      return true;
    } catch (err) {
      setState(err instanceof Conflict ? { state: "conflict", error: err.message } : { state: "error", error: (err as Error).message });
      return false;
    } finally {
      busy.current = null;
    }
  }, []);

  useEffect(() => {
    if (!enabled || value === saved.current) return;
    setState((s) => (s.state === "conflict" ? s : { state: "dirty" }));
    if (state.state === "conflict") return;
    const t = setTimeout(() => void flush(), delay);
    return () => clearTimeout(t);
  }, [value, enabled, state.state === "conflict"]);
  useEffect(() => {
    if (!enabled) return;
    const t = setInterval(() => { if (latest.current !== saved.current && state.state !== "conflict") void flush(); }, 30_000);
    return () => clearInterval(t);
  }, [enabled, state.state]);
  // Leaving the page: try to save what's left.
  useEffect(() => {
    const leave = () => { if (latest.current !== saved.current) void flush(); };
    window.addEventListener("pagehide", leave);
    return () => { window.removeEventListener("pagehide", leave); leave(); };
  }, []);

  /** The text now stored is `v` (after a reload, or after keeping ours). */
  const reset = useCallback((v: string) => { saved.current = v; setState({ state: "saved" }); }, []);
  return { state, flush, reset, retry: () => { setState({ state: "dirty" }); void flush(); } };
}

export function SaveBadge({ s }: { s: SaveState }) {
  const text = s.state === "saved" ? (s.at ? `Saved ${s.at}` : "Saved") : s.state === "saving" ? "Saving…" : s.state === "dirty" ? "Unsaved" : s.state === "conflict" ? "Changed elsewhere" : `Not saved: ${s.error}`;
  return <span className={`saved ${s.state}`} role="status" aria-live="polite">{text}</span>;
}
