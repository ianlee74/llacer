// Inline private parts of a journal entry: `<private>…</private>` marks text inside a public
// entry that is kept encrypted. `<private suggested="why">` is one llacer suggests in a draft.
// On disk a public entry keeps only a placeholder, `<private id="p1"/>`, and the encrypted text
// in its frontmatter (`private_parts`); while unlocked, reads put the text back in place as
// `<private id="p1">…</private>`. Shared by the vault and the web app.

/** A full part (`<private …>text</private>`) or a placeholder (`<private id="p1"/>`). */
export interface PrivatePart {
  start: number;
  end: number;
  id?: string;
  /** Why llacer suggests keeping it private (a draft's suggestion). */
  suggested?: string;
  /** The text; undefined for a placeholder. */
  text?: string;
}

const PART = /<private\b((?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(?:\/>|>([\s\S]*?)<\/private\s*>)/gi;

function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  if (m) return m[1] ?? m[2];
  return new RegExp(`(?:^|\\s)${name}(?:\\s|$)`, "i").test(attrs) ? "" : undefined;
}

/** Every private part and placeholder in a text, in order. */
export function parseParts(md: string): PrivatePart[] {
  return [...md.matchAll(PART)].map((m) => ({
    start: m.index!, end: m.index! + m[0].length,
    id: attr(m[1], "id") || undefined,
    suggested: attr(m[1], "suggested"),
    text: m[2],
  }));
}

/** Replaces each part with what `fn` returns for it. */
export function replaceParts(md: string, fn: (p: PrivatePart) => string): string {
  let out = "", last = 0;
  for (const p of parseParts(md)) {
    out += md.slice(last, p.start) + fn(p);
    last = p.end;
  }
  return out + md.slice(last);
}

export const placeholder = (id: string) => `<private id="${id}"/>`;

/** Whether a part stands alone on its lines (a block of paragraphs, not words in a sentence). */
export function isBlock(md: string, p: PrivatePart): boolean {
  const before = md.slice(0, p.start), after = md.slice(p.end);
  const ownLines = (before === "" || /\n[ \t]*$/.test(before)) && (after === "" || /^[ \t]*(\r?\n|$)/.test(after));
  return ownLines || /\n\s*\n/.test(p.text ?? "");
}

/** A part with its text, inline or as a block. */
export function revealed(id: string, text: string, block: boolean): string {
  return block ? `<private id="${id}">\n\n${text.trim()}\n\n</private>` : `<private id="${id}">${text.trim()}</private>`;
}

/** The text without markup: parts keep their text, placeholders become "[private]". For excerpts. */
export function plainParts(md: string): string {
  return replaceParts(md, (p) => (p.text === undefined ? "[private]" : p.text.trim()));
}

/** Gives block parts blank lines around their tags, so Markdown sees the tags as their own blocks. */
export function normalizeParts(md: string): string {
  return replaceParts(md, (p) => {
    const tag = md.slice(p.start, p.end);
    if (p.text === undefined || !isBlock(md, p)) return tag;
    const open = tag.slice(0, tag.indexOf(">") + 1);
    return `\n\n${open}\n\n${p.text.trim()}\n\n</private>\n\n`;
  });
}
