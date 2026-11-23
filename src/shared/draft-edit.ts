// A correction to a journal draft, as the few words that change instead of the whole draft again:
// a ```draft-edit block of search/replace pairs the web app applies to the draft before it.
//   <<<<
//   the text as it is
//   ====
//   the text as it should be
//   >>>>
// Shared by the web app and the tests, so it has no imports.

const FENCE = /^(`{3,})(draft|draft-edit)[ \t]*\r?\n([\s\S]*?)^\1[ \t]*$/gm;
const PAIR = /^<<<<[ \t]*\r?\n([\s\S]*?)^====[ \t]*\r?\n([\s\S]*?)^>>>>[ \t]*$/gm;
const trimEnd = (s: string) => s.replace(/\r?\n$/, "");

/** The draft with the edits made, or null when one doesn't fit (its text isn't there exactly once). */
export function applyDraftEdit(draft: string, edit: string): string | null {
  const pairs = [...edit.matchAll(PAIR)];
  if (!pairs.length || edit.replace(PAIR, "").trim()) return null;
  let out = draft;
  for (const p of pairs) {
    const from = trimEnd(p[1]);
    const to = trimEnd(p[2]);
    const at = from ? out.indexOf(from) : -1;
    if (at < 0 || out.indexOf(from, at + 1) >= 0) return null;
    out = out.slice(0, at) + to + out.slice(at + from.length);
  }
  return out;
}

/**
 * A reply with its ```draft-edit blocks written out as the whole ```draft they make, and the draft
 * the next reply's edits apply to. An edit that doesn't fit stays as it was written.
 */
export function expandDraftEdits(text: string, draft?: string): { text: string; draft?: string } {
  let latest = draft;
  const out = text.replace(FENCE, (block, ticks: string, kind: string, body: string) => {
    if (kind === "draft") { latest = body; return block; }
    const next = latest === undefined ? null : applyDraftEdit(latest, body);
    if (next === null) return block;
    latest = next;
    return `${ticks}draft\n${next.endsWith("\n") ? next : `${next}\n`}${ticks}`;
  });
  return { text: out, draft: latest };
}

/** Every reply of a conversation with its draft edits written out; untouched replies keep their identity. */
export function expandReplies<T extends { role: string; text: string }>(items: T[]): T[] {
  let draft: string | undefined;
  return items.map((m) => {
    if (m.role !== "llacer") return m;
    const r = expandDraftEdits(m.text, draft);
    draft = r.draft;
    return r.text === m.text ? m : { ...m, text: r.text };
  });
}
