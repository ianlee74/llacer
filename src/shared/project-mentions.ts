// Project mentions in an entry's Markdown: `[[Project]]` (also `[[x|label]]` and `[[x#heading]]`,
// matched by slug or title) and `#project` (matched by slug). The Work log fills in an entry's
// project from a newly typed mention while it's edited. Text inside private parts, code fences
// and inline code doesn't count. Shared by the web app and the tests (no DOM, no React).
import { parseParts } from "./private-parts.ts";

export interface ProjectRef { slug: string; title: string }

/** Replaces [start, end) with spaces (newlines kept), so offsets stay put and tokens split. */
function blank(md: string, start: number, end: number): string {
  return md.slice(0, start) + md.slice(start, end).replace(/[^\n]/g, " ") + md.slice(end);
}

/** The text with private parts, fenced code blocks and inline code blanked out. */
function masked(md: string): string {
  let out = md;
  for (const p of parseParts(md)) out = blank(out, p.start, p.end);
  // Fenced blocks: ``` or ~~~ (three or more) to a closing fence of the same kind, or to the end
  // (the text may be mid-typing).
  const lines = out.split("\n");
  let at = 0, open: { char: string; len: number; start: number } | null = null;
  const fences: [number, number][] = [];
  for (const line of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      if (m && m[1][0] === open.char && m[1].length >= open.len && !line.slice(m[0].length).trim()) {
        fences.push([open.start, at + line.length]);
        open = null;
      }
    } else if (m) open = { char: m[1][0], len: m[1].length, start: at };
    at += line.length + 1;
  }
  if (open) fences.push([open.start, out.length]);
  for (const [s, e] of fences) out = blank(out, s, e);
  // Inline code: a run of backticks to the next run of the same length.
  for (const m of out.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) out = blank(out, m.index!, m.index! + m[0].length);
  return out;
}

const MENTION = /\[\[([^\[\]\n]+?)\]\]|(?<=^|[\s(])#([A-Za-z0-9_-]+)(?![A-Za-z0-9_-])/g;

/** Known-project mentions in the text, as slugs in text order (repeats kept). */
export function projectMentions(md: string, projects: ProjectRef[]): string[] {
  if (!projects.length || !md) return [];
  const bySlug = new Map(projects.map((p) => [p.slug.toLowerCase(), p.slug]));
  const byTitle = new Map(projects.map((p) => [p.title.trim().toLowerCase(), p.slug]));
  const out: string[] = [];
  for (const m of masked(md).matchAll(MENTION)) {
    if (m[1] !== undefined) {
      const name = m[1].split("|")[0].split("#")[0].trim().toLowerCase();
      const slug = name && (bySlug.get(name) ?? byTitle.get(name));
      if (slug) out.push(slug);
    } else {
      const slug = bySlug.get(m[2].toLowerCase());
      if (slug) out.push(slug);
    }
  }
  return out;
}

/** The newest mention in `after` that isn't in `before`: the last slug whose count went up. */
export function newMention(before: string[], after: string[]): string | undefined {
  const had = new Map<string, number>();
  for (const s of before) had.set(s, (had.get(s) ?? 0) + 1);
  const has = new Map<string, number>();
  for (const s of after) has.set(s, (has.get(s) ?? 0) + 1);
  for (let i = after.length - 1; i >= 0; i--) {
    const s = after[i];
    if ((has.get(s) ?? 0) > (had.get(s) ?? 0)) return s;
  }
  return undefined;
}
