// Replies render as Markdown, safely: raw HTML is never rendered, images aren't loaded, and
// only llacer: and http(s) links work. llacer: links become citation chips colored by topic
// type, a ```draft block becomes a journal draft card (its ~~~logged block, the Logged strip:
// Logged.tsx), and a ```mermaid block a diagram.
// <private>…</private> marks a private part of an entry (src/shared/private-parts.ts): it shows
// tinted, a placeholder shows as a redaction, and in a draft card each part can be toggled.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "./api.ts";
import { LoggedBlock, LoggedContext, type LoggedHost } from "./Logged.tsx";
import { Mermaid } from "./Mermaid.tsx";
import { normalizeParts, parseParts, type PrivatePart } from "../../src/shared/private-parts.ts";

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

// --- Private parts ---------------------------------------------------------------------------

const OPEN_TAG = /^<private\b[^>]*?(\/?)>$/i, CLOSE_TAG = /^<\/private\s*>$/i;

/**
 * Turns `<private …>` … `</private>` (raw HTML to Markdown, which is never rendered) into an
 * element around what's between them, numbered in order; `<private id="…"/>` into a redaction.
 */
function remarkPrivate() {
  return (tree: any) => {
    let n = 0;
    const walk = (parent: any) => {
      if (!Array.isArray(parent.children)) return;
      const hName = ["root", "blockquote", "listItem"].includes(parent.type) ? "div" : "span";
      const out: any[] = [];
      let open: any = null;
      for (const child of parent.children) {
        const tag = child.type === "html" ? String(child.value).trim() : "";
        const m = OPEN_TAG.exec(tag);
        if (m?.[1]) {
          (open?.children ?? out).push({ type: "privatePart", children: [{ type: "text", value: "private" }], data: { hName: "span", hProperties: { className: ["pv-ref"], title: "A private part (locked)" } } });
          continue;
        }
        if (m && !open) {
          const p = parseParts(`${tag}</private>`)[0];
          open = { type: "privatePart", children: [], data: { hName, hProperties: { className: ["pv"], dataPart: String(n++), dataSuggested: p?.suggested } } };
          out.push(open);
          continue;
        }
        if (open && CLOSE_TAG.test(tag)) {
          open = null;
          continue;
        }
        walk(child);
        (open?.children ?? out).push(child);
      }
      parent.children = out;
    };
    walk(tree);
  };
}

/** A draft card's choices: which parts stay private. */
interface PartChoices {
  active: boolean;
  isPrivate(i: number): boolean;
  toggle(i: number): void;
}

const PartsContext = createContext<PartChoices | null>(null);

function Part({ block, index, suggested, children }: { block: boolean; index: number; suggested?: string; children: ReactNode }) {
  const choices = useContext(PartsContext);
  const isPrivate = choices ? choices.isPrivate(index) : true;
  const why = suggested !== undefined ? `llacer suggests keeping this private${suggested ? `: ${suggested}` : ""}` : "Kept private: encrypted, shown only while unlocked";
  const cls = `pv${isPrivate ? "" : " public"}${suggested !== undefined ? " suggested" : ""}`;
  const toggle = choices?.active && (
    <button type="button" className="pv-toggle" aria-pressed={isPrivate} onClick={() => choices.toggle(index)}
      title={isPrivate ? "Make this part public" : "Keep this part private"}>
      {isPrivate ? "◌ private" : "public"}
    </button>
  );
  if (!block) return <span className={cls} title={why}>{children}{toggle && <> {toggle}</>}</span>;
  return (
    <div className={cls}>
      <div className="pv-head"><span>{isPrivate ? "◌ Private" : "Public"}{suggested !== undefined && <> · suggested{suggested ? `: ${suggested}` : ""}</>}</span>{toggle}</div>
      {children}
    </div>
  );
}

const partProps = (node: any) => {
  const cls: string[] = node?.properties?.className ?? [];
  return cls.includes("pv") ? { index: Number(node.properties.dataPart), suggested: node.properties.dataSuggested as string | undefined } : null;
};

// --- Draft cards ---------------------------------------------------------------------------

export interface DraftActions {
  /** Only the latest finished reply's draft can be saved or changed. */
  active: boolean;
  /** Sends "save", followed by any privacy changes and marked words made on the card. */
  save(message?: string): void;
  change(): void;
}

const DraftContext = createContext<DraftActions | null>(null);

const quote = (text: string, max: number) => {
  const t = text.replace(/\s+/g, " ").trim();
  return `“${t.length > max ? `${t.slice(0, max)}…` : t}”`;
};

/**
 * What a selection in the draft can be marked as: kept private, or a person, organization,
 * place or tag that llacer didn't pick up (it links or creates them when saving).
 */
export type MarkKind = "private" | "people" | "orgs" | "places" | "tag";
export interface Mark { kind: MarkKind; text: string }

export const MARK_KINDS: { kind: MarkKind; label: string; word: string; title: string }[] = [
  { kind: "private", label: "◌ private", word: "Keep private", title: "Keep the selected words private (encrypted)" },
  { kind: "people", label: "person", word: "Person", title: "The selected words name a person (a contact)" },
  { kind: "orgs", label: "org", word: "Organization", title: "The selected words name an organization" },
  { kind: "places", label: "place", word: "Place", title: "The selected words name a place" },
  { kind: "tag", label: "tag", word: "Tag", title: "Tag the entry with the selected words" },
];

const markWord = (kind: MarkKind) => MARK_KINDS.find((k) => k.kind === kind)!.word;

/**
 * "save", plus what the user changed on the card: parts made public and text marked private
 * (under "Privacy changes:"), and words marked as a person, org, place or tag (under
 * "Link these:"), and changes made on the Logged strip ("Logged changes:", Logged.tsx). The
 * agent's prompt (src/agent/prompts.ts) reads all three.
 */
export function saveMessage(parts: PrivatePart[], made: Set<number>, marks: Mark[], logged = ""): string {
  const privacy = [
    ...[...made].sort((a, b) => a - b).map((i) => `- Make part ${i + 1} public: ${quote(parts[i]?.text ?? "", 80)}`),
    ...marks.filter((m) => m.kind === "private").map((m) => `- Keep private: ${quote(m.text, 400)}`),
  ];
  const links = marks.filter((m) => m.kind !== "private").map((m) => `- ${markWord(m.kind)}: ${quote(m.text, 120)}`);
  const sections = [
    ...(privacy.length ? [`Privacy changes:\n${privacy.join("\n")}`] : []),
    ...(links.length ? [`Link these:\n${links.join("\n")}`] : []),
    ...(logged ? [logged] : []),
  ];
  return sections.length ? `save\n\n${sections.join("\n\n")}` : "save";
}

/** The marks a draft card shows inline: `matched` collects the ones the text contained as the tree was built. */
interface MarksInText { list: Mark[]; matched: Set<number> }

/**
 * Wraps each mark's words, wherever a text node contains them, in an element the renderer shows
 * tinted (data-mark = the mark's index). The earliest match wins, the longest at the same spot,
 * and the words inside a match are split again, so a sentence kept private can hold a person.
 */
function remarkMarks({ list, matched }: MarksInText) {
  const split = (value: string, pool: number[]): any[] => {
    let best: { i: number; at: number } | null = null;
    for (const i of pool) {
      const at = value.indexOf(list[i].text);
      if (at >= 0 && (!best || at < best.at || (at === best.at && list[i].text.length > list[best.i].text.length))) best = { i, at };
    }
    if (!best) return value ? [{ type: "text", value }] : [];
    const m = list[best.i];
    matched.add(best.i);
    return [
      ...split(value.slice(0, best.at), []),
      { type: "markedWords", children: split(m.text, pool.filter((i) => i !== best.i)), data: { hName: "span", hProperties: { dataMark: String(best.i) } } },
      ...split(value.slice(best.at + m.text.length), pool),
    ];
  };
  return (tree: any) => {
    if (!list.length) return;
    const pool = list.map((_, i) => i);
    const walk = (parent: any) => {
      if (!Array.isArray(parent.children)) return;
      parent.children = parent.children.flatMap((child: any) => {
        if (child.type === "text") return split(child.value, pool);
        walk(child);
        return [child];
      });
    };
    walk(tree);
  };
}

/** A draft card's marks, for the inline renderer: which they are, and how to take one off. */
interface MarkChoices { marks: Mark[]; active: boolean; remove(i: number): void }

const MarksContext = createContext<MarkChoices | null>(null);

const markTitle = (m: Mark) => (m.kind === "private" ? "Kept private: encrypted, shown only while unlocked" : `Marked as a ${markWord(m.kind).toLowerCase()}: linked when you save`);

/** Marked words in the draft text: tinted like a private part, with a pill that says what they are and takes the mark off. */
function InlineMark({ index, children }: { index: number; children: ReactNode }) {
  const ctx = useContext(MarksContext);
  const m = ctx?.marks[index];
  if (!m || !ctx) return <>{children}</>;
  const kind = MARK_KINDS.find((k) => k.kind === m.kind)!;
  return (
    <span className={m.kind === "private" ? "pv" : `mk c-${m.kind}`} title={markTitle(m)}>
      {children}
      {ctx.active && <> <button type="button" className="pv-toggle mk-pill" title="Remove this mark" onClick={() => ctx.remove(index)}>{kind.label} ×</button></>}
    </span>
  );
}

function DraftCard({ text }: { text: string }) {
  const actions = useContext(DraftContext);
  const card = useRef<HTMLDivElement>(null);
  const parts = parseParts(text).filter((p) => p.text !== undefined);
  const [madePublic, setMadePublic] = useState<Set<number>>(new Set());
  const [marks, setMarks] = useState<Mark[]>([]);
  const [hint, setHint] = useState("");
  const active = !!actions?.active;
  const logged = useRef("");
  const loggedHost: LoggedHost = { active, report: (changes) => { logged.current = changes; } };
  // Marks show inline where the text contains their words; the rest are listed under the text.
  // The plugin fills `matched` while the Markdown below renders, so the list catches up after.
  const inText = useRef<MarksInText>({ list: marks, matched: new Set() });
  inText.current = { list: marks, matched: new Set() };
  const [unmatched, setUnmatched] = useState<number[]>([]);
  useEffect(() => {
    const now = marks.map((_, i) => i).filter((i) => !inText.current.matched.has(i));
    setUnmatched((was) => (was.length === now.length && was.every((x, j) => x === now[j]) ? was : now));
  });
  const markChoices: MarkChoices = { marks, active, remove: (i) => setMarks((list) => list.filter((_, j) => j !== i)) };
  const choices: PartChoices = {
    active,
    isPrivate: (i) => !madePublic.has(i),
    toggle: (i) => setMadePublic((s) => {
      const next = new Set(s);
      if (!next.delete(i)) next.add(i);
      return next;
    }),
  };

  /** Marks the words selected in the draft as `kind`; a selection outside the card doesn't count. */
  function markSelection(kind: MarkKind) {
    const sel = window.getSelection();
    const picked = sel?.toString().trim() ?? "";
    if (!picked || !sel?.anchorNode || !card.current?.contains(sel.anchorNode)) {
      setHint(kind === "private" ? "Select words in the draft first, then mark them private." : `Select words in the draft first, then mark them as a ${markWord(kind).toLowerCase()}.`);
      return;
    }
    setHint("");
    // The same words carry one link mark (marking them again changes what they are) and can
    // also be kept private; a sentence marked private can hold words marked as a person.
    const same = (x: Mark) => x.text === picked && (x.kind === "private") === (kind === "private");
    setMarks((m) => (m.some(same) ? m.map((x) => (same(x) ? { kind, text: picked } : x)) : [...m, { kind, text: picked }]));
    sel.removeAllRanges();
  }

  const privateMarks = marks.filter((m) => m.kind === "private").length;
  const linkMarks = marks.length - privateMarks;
  const privateCount = parts.length - madePublic.size + privateMarks;
  const notes = [
    ...(privateCount > 0 ? [`${privateCount} private ${privateCount === 1 ? "part" : "parts"}: encrypted, the rest is public.`] : []),
    ...(linkMarks > 0 ? [`${linkMarks} marked ${linkMarks === 1 ? "word" : "words"} will be linked when you save (new ones get created).`] : []),
  ];
  return (
    <div className="draft-card" ref={card}>
      <span className="draftbadge">Draft entry</span>
      <PartsContext.Provider value={choices}>
        <MarksContext.Provider value={markChoices}>
          <LoggedContext.Provider value={loggedHost}><Markdown text={text} marks={inText.current} /></LoggedContext.Provider>
        </MarksContext.Provider>
      </PartsContext.Provider>
      {unmatched.length > 0 && (
        <div className="pv-marked" aria-label="Marked words not found in the text as written">
          {unmatched.map((i) => marks[i]).filter(Boolean).map((m, j) => (
            <span key={`${m.kind}:${m.text}`} className={m.kind === "private" ? "pv" : `mk c-${m.kind}`} title={markTitle(m)}>
              {m.kind !== "private" && <i className="mk-kind">{markWord(m.kind)}</i>}{quote(m.text, 60)}
              {active && <> <button type="button" className="pv-toggle" title="Remove this mark" onClick={() => markChoices.remove(unmatched[j])}>×</button></>}
            </span>
          ))}
        </div>
      )}
      {active && (
        <>
          <div className="draft-actions">
            <button type="button" className="btn-primary" onClick={() => actions!.save(saveMessage(parts, madePublic, marks, logged.current))}>Save</button>
            <button type="button" className="btn-ghost" onClick={actions!.change}>Change…</button>
          </div>
          <div className="draft-mark" role="group" aria-label="Mark the selected words as">
            <span className="mk-label" title="Select words in the draft, then say what they are">Selected words are…</span>
            {MARK_KINDS.map((k) => (
              <button key={k.kind} type="button" className={`pv-toggle mk-btn c-${k.kind}`} title={k.title}
                onMouseDown={(e) => e.preventDefault()} onClick={() => markSelection(k.kind)}>{k.label}</button>
            ))}
          </div>
          {(hint || notes.length > 0) && <p className="fine pv-note">{hint || notes.join(" ")}</p>}
        </>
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
  span: ({ node, children }) => {
    const p = partProps(node);
    if (p) return <Part block={false} {...p}>{children}</Part>;
    const mark = node?.properties?.dataMark;
    if (mark !== undefined) return <InlineMark index={Number(mark)}>{children}</InlineMark>;
    const cls: string[] = (node?.properties?.className as string[]) ?? [];
    return <span className={cls.join(" ") || undefined} title={node?.properties?.title as string | undefined}>{children}</span>;
  },
  div: ({ node, children }) => {
    const p = partProps(node);
    return p ? <Part block {...p}>{children}</Part> : <div>{children}</div>;
  },
  pre: ({ node, children }) => {
    const code: any = node?.children?.[0];
    const cls: string[] = code?.properties?.className ?? [];
    if (code?.tagName === "code" && cls.includes("language-draft")) return <DraftCard text={textOf(code)} />;
    // Still streaming, or it didn't fit the draft (src/shared/draft-edit.ts writes the others out as the whole draft).
    if (code?.tagName === "code" && cls.includes("language-draft-edit")) return <details className="logged-raw" open><summary>Change to the draft</summary><pre>{textOf(code)}</pre></details>;
    if (code?.tagName === "code" && cls.includes("language-mermaid")) return <Mermaid code={textOf(code)} />;
    if (code?.tagName === "code" && cls.includes("language-logged")) return <LoggedBlock text={textOf(code)} />;
    return <pre>{children}</pre>;
  },
};

/** Renders Markdown safely. `draft` wires the Save/Change buttons of a ```draft block; `marks` is the card's own (words it shows tinted). */
export function Markdown({ text, draft, marks }: { text: string; draft?: DraftActions; marks?: MarksInText }) {
  const source = wikilinks(/<private\b/i.test(text) ? normalizeParts(text) : text);
  const plugins = marks?.list.length ? [remarkGfm, remarkPrivate, [remarkMarks, marks] as any] : [remarkGfm, remarkPrivate];
  const md = <div className="md"><ReactMarkdown remarkPlugins={plugins} components={components} urlTransform={safeUrl} skipHtml>{source}</ReactMarkdown></div>;
  return draft ? <DraftContext.Provider value={draft}>{md}</DraftContext.Provider> : md;
}
