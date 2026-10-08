// Replies render as Markdown, safely: raw HTML is never rendered, images aren't loaded, and
// only llacer: and http(s) links work. llacer: links become citation chips colored by topic
// type, a ```draft block becomes a journal draft card, and a ```mermaid block a diagram.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "./api.ts";
import { Mermaid } from "./Mermaid.tsx";

// --- llacer: links -----------------------------------------------------------------------

export type LinkTarget = { kind: "topic" | "entry" | "date"; id: string };

/** `llacer:topic/<slug>`, `llacer:entry/<id>` or `llacer:date/<YYYY-MM-DD>`. */
export function parseLlacerLink(href: string): LinkTarget | null {
  const m = /^llacer:(topic|entry|date)\/([\w.:#-]{1,200})$/.exec(href.trim());
  return m ? { kind: m[1] as LinkTarget["kind"], id: m[2] } : null;
}

/** Every llacer: link in a reply, with its text, in order and without repeats. */
export function llacerLinks(md: string): (LinkTarget & { label: string })[] {
  const seen = new Set<string>();
  const out: (LinkTarget & { label: string })[] = [];
  for (const m of md.matchAll(/\[([^\]]+)\]\((llacer:[^)\s]+)\)/g)) {
    const t = parseLlacerLink(m[2]);
    if (t && !seen.has(`${t.kind}/${t.id}`)) {
      seen.add(`${t.kind}/${t.id}`);
      out.push({ ...t, label: m[1] });
    }
  }
  return out;
}

const safeUrl = (url: string) => (/^(https?:|llacer:)/i.test(url.trim()) ? url : "");

/** Obsidian wikilinks in entry bodies ([[slug]], [[slug|text]]) as topic links. */
const wikilinks = (md: string) =>
  md.replace(/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g, (_, slug: string, text?: string) => `[${text ?? slug.trim()}](llacer:topic/${slug.trim()})`);

const plainText = (node: ReactNode): string | null =>
  typeof node === "string" ? node : Array.isArray(node) && node.every((n) => typeof n === "string") ? node.join("") : null;

// --- Topic types for chip colors, fetched in batches -------------------------------------

interface RefInfo { title: string; type?: string; private?: boolean }

interface Refs {
  get(kind: "topic" | "entry", id: string): RefInfo | undefined;
  want(kind: "topic" | "entry", id: string): void;
  open(target: LinkTarget, label: string): void;
}

const RefsContext = createContext<Refs | null>(null);

/** Looks up chips' titles and types (one request for a burst of chips) and opens them (a peek, or Explore). */
export function RefsProvider({ children, onOpen }: { children: ReactNode; onOpen: (target: LinkTarget, label: string) => void }) {
  const [known, setKnown] = useState<Record<string, RefInfo | null>>({});
  const asked = useRef(new Set<string>());
  const queue = useRef<{ topic: Set<string>; entry: Set<string> }>({ topic: new Set(), entry: new Set() });
  const timer = useRef<number | undefined>(undefined);

  const flush = useCallback(async () => {
    timer.current = undefined;
    const topics = [...queue.current.topic], entries = [...queue.current.entry];
    queue.current = { topic: new Set(), entry: new Set() };
    try {
      const r = await api.refs(topics, entries);
      setKnown((k) => {
        const next = { ...k };
        for (const s of topics) next[`topic/${s}`] = r.topics[s] ?? null;
        for (const id of entries) next[`entry/${id}`] = r.entries[id] ?? null;
        return next;
      });
    } catch {
      for (const s of topics) asked.current.delete(`topic/${s}`);
      for (const id of entries) asked.current.delete(`entry/${id}`);
    }
  }, []);

  const refs: Refs = {
    get: (kind, id) => known[`${kind}/${id}`] ?? undefined,
    want: (kind, id) => {
      const k = `${kind}/${id}`;
      if (asked.current.has(k)) return;
      asked.current.add(k);
      queue.current[kind].add(id);
      timer.current ??= window.setTimeout(flush, 60);
    },
    open: onOpen,
  };
  return <RefsContext.Provider value={refs}>{children}</RefsContext.Provider>;
}

const TYPED = new Set(["people", "places", "orgs", "projects", "pets"]);

/** A citation chip: the dot and tint say what kind of thing it is. */
export function Chip({ target, label }: { target: LinkTarget; label: ReactNode }) {
  const refs = useContext(RefsContext);
  const lookup = target.kind === "date" ? undefined : target.kind;
  useEffect(() => {
    if (lookup) refs?.want(lookup, target.id);
  }, [refs, lookup, target.id]);
  if (target.kind === "date") {
    return <button type="button" className="chip date" title="Open in Explore" onClick={() => refs?.open(target, plainText(label) ?? target.id)}>{label}</button>;
  }
  const info = refs?.get(target.kind, target.id);
  const cls = target.kind === "entry"
    ? info?.private ? "c-private entry" : "c-entry entry"
    : info?.type && TYPED.has(info.type) ? `c-${info.type}` : "";
  const title = info ? `${info.title}${info.type ? ` · ${info.type}` : target.kind === "entry" ? " · journal entry" : ""}` : undefined;
  // A bare [[slug]] reads better as the topic's title.
  const text = plainText(label);
  const shown = text === target.id && info ? info.title : label;
  return (
    <button type="button" className={`chip ${cls}`} title={title}
      onClick={() => refs?.open(target, info?.title ?? text ?? target.id)}>
      {shown}
    </button>
  );
}

// --- Draft cards ---------------------------------------------------------------------------

export interface DraftActions {
  /** Only the latest finished reply's draft can be saved or changed. */
  active: boolean;
  save(): void;
  change(): void;
}

const DraftContext = createContext<DraftActions | null>(null);

function DraftCard({ text }: { text: string }) {
  const actions = useContext(DraftContext);
  return (
    <div className="draft-card">
      <span className="draftbadge">Draft entry</span>
      <Markdown text={text} />
      {actions?.active && (
        <div className="draft-actions">
          <button type="button" className="btn-primary" onClick={actions.save}>Save</button>
          <button type="button" className="btn-ghost" onClick={actions.change}>Change…</button>
        </div>
      )}
    </div>
  );
}

const textOf = (node: any): string =>
  node?.type === "text" ? node.value : (node?.children ?? []).map(textOf).join("");

const components: Components = {
  a: ({ href, children }) => {
    const target = href ? parseLlacerLink(href) : null;
    if (target) return <Chip target={target} label={children} />;
    if (href && /^https?:/i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>;
    return <span>{children}</span>;
  },
  // Images would load from anywhere: show their text instead.
  img: ({ alt }) => (alt ? <span className="img-alt">[{alt}]</span> : null),
  pre: ({ node, children }) => {
    const code: any = node?.children?.[0];
    const cls: string[] = code?.properties?.className ?? [];
    if (code?.tagName === "code" && cls.includes("language-draft")) return <DraftCard text={textOf(code)} />;
    if (code?.tagName === "code" && cls.includes("language-mermaid")) return <Mermaid code={textOf(code)} />;
    return <pre>{children}</pre>;
  },
};

/** Renders Markdown safely. `draft` wires the Save/Change buttons of a ```draft block. */
export function Markdown({ text, draft }: { text: string; draft?: DraftActions }) {
  const md = <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={safeUrl} skipHtml>{wikilinks(text)}</ReactMarkdown></div>;
  return draft ? <DraftContext.Provider value={draft}>{md}</DraftContext.Provider> : md;
}
