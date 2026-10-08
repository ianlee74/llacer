// Tags: the tag hierarchy as an indented tree, with how many entries each tag (and everything
// under it) has, and when. Event tags (a trip, an offsite) show their own dates. Picking a tag
// opens the timeline filtered to it. Merge folds one tag into another: its entries take the
// other tag and its name becomes an alias.
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { api, Locked, type TagNode, type TagsResponse } from "./api.ts";

export function Tags({ reloadKey, onTag, onUnlock }: { reloadKey: string; onTag(t: TagNode): void; onUnlock(): void }) {
  const [data, setData] = useState<TagsResponse | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Set<string> | null>(null);
  const [q, setQ] = useState("");
  const [bump, setBump] = useState(0);
  const [merging, setMerging] = useState<TagNode | null>(null);
  const [into, setInto] = useState("");
  const [busy, setBusy] = useState(false);
  const [mergeError, setMergeError] = useState<{ text: string; locked?: boolean } | null>(null);
  const [done, setDone] = useState("");
  useEffect(() => {
    let live = true;
    api.explore.tags().then((d) => live && (setData(d), setError("")), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [reloadKey, bump]);

  const max = useMemo(() => Math.max(1, ...(data?.roots ?? []).map((r) => r.total)), [data]);
  const flat = useMemo(() => {
    const out: { n: TagNode; path: string[] }[] = [];
    const walk = (n: TagNode, path: string[]) => { out.push({ n, path }); n.children.forEach((c) => walk(c, [...path, n.name])); };
    data?.roots.forEach((r) => walk(r, []));
    return out;
  }, [data]);
  // Open the top level by default (the first time), so the tree isn't one line per category.
  const expanded = open ?? new Set(data?.roots.filter((r) => r.children.length).map((r) => r.slug) ?? []);
  const toggle = (slug: string) => setOpen(() => {
    const next = new Set(expanded);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    return next;
  });

  const startMerge = (n: TagNode) => {
    setMerging(merging === n ? null : n);
    setInto("");
    setMergeError(null);
    setDone("");
  };
  const merge = async () => {
    if (!merging || !into) return;
    setBusy(true);
    setMergeError(null);
    try {
      const r = await api.explore.mergeTags(merging.slug, into);
      const name = (slug: string) => flat.find((f) => f.n.slug === slug)?.n.name ?? slug;
      setDone(`Merged #${merging.name} into #${name(r.into)}: ${r.entries_updated} entr${r.entries_updated === 1 ? "y" : "ies"} updated, and "${merging.name}" is now another name for it.`);
      setMerging(null);
      setBump((b) => b + 1);
    } catch (err) {
      setMergeError({ text: (err as Error).message, locked: err instanceof Locked });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="error ex-pad">{error}</p>;
  if (!data) return <div className="ex-pad"><div className="skel" /></div>;
  const needle = q.trim().toLowerCase();
  const matches = (n: TagNode): boolean => !needle || [n.name, n.slug, ...(n.aliases ?? [])].some((s) => s.toLowerCase().includes(needle)) || n.children.some(matches);
  const unique = new Set(flat.map((f) => f.n.slug)).size;
  const locked = data.hidden_private > 0;

  // Any tag but the one being merged and those under it (merging into a child would make a loop).
  const targets = (from: TagNode) => {
    const skip = new Set<string>();
    const under = (n: TagNode) => { skip.add(n.slug); n.children.forEach(under); };
    under(from);
    const seen = new Map<string, string>();
    for (const { n, path } of flat) if (!skip.has(n.slug) && !seen.has(n.slug)) seen.set(n.slug, [...path, n.name].join(" › "));
    return [...seen].sort((a, b) => a[1].localeCompare(b[1]));
  };
  const mergeForm = (n: TagNode) => (
    <form className="tag-merge-form" onSubmit={(e) => { e.preventDefault(); void merge(); }}>
      <label>
        <span>Merge <b className="mono">#{n.name}</b> into</span>
        <select value={into} onChange={(e) => setInto(e.target.value)} autoFocus>
          <option value="">Pick a tag…</option>
          {targets(n).map(([slug, label]) => <option key={slug} value={slug}>{label}</option>)}
        </select>
      </label>
      <button type="submit" className="btn-primary" disabled={!into || busy || locked}>{busy ? "Merging…" : "Merge"}</button>
      <button type="button" className="btn-ghost" onClick={() => setMerging(null)}>Cancel</button>
      <p className="fine">
        {n.count
          ? `The ${n.count} entr${n.count === 1 ? "y" : "ies"} tagged #${n.name} get the other tag instead`
          : `No entries are tagged #${n.name} itself`}
        {n.children.length ? ", the tags under it move under the other one" : ""}, and "{n.name}" becomes another name for it.
      </p>
      {locked && !mergeError && <p className="banner lock">◌ Private entries can't be updated while locked. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button> to merge.</p>}
      {mergeError && (
        <p className={`banner ${mergeError.locked ? "lock" : "err"}`}>
          {mergeError.text}
          {mergeError.locked && <> <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></>}
        </p>
      )}
    </form>
  );

  const row = (n: TagNode, depth: number, key: string): ReactNode => {
    if (!matches(n)) return null;
    const isOpen = !!needle || expanded.has(n.slug);
    const dates = n.kind === "event" && n.start ? range(n.start, n.end) : n.first ? range(n.first, n.last) : "";
    return (
      <li key={key} className="tag-row" style={{ "--d": depth } as CSSProperties}>
        <div className="tag-line">
          {n.children.length > 0
            ? <button type="button" className="tag-tog" aria-expanded={isOpen} aria-label={`${isOpen ? "Collapse" : "Expand"} ${n.name}`} onClick={() => toggle(n.slug)}>{isOpen ? "▾" : "▸"}</button>
            : <span className="tag-tog" aria-hidden="true" />}
          <button type="button" className="tag-name" onClick={() => onTag(n)} disabled={!n.total}
            title={n.total ? `Show ${n.name} on the timeline` : "No entries yet"}>
            <span>#{n.name}</span>
            {n.kind === "event" && <span className="tag-kind">event</span>}
          </button>
          <span className="tag-bar" aria-hidden="true"><i style={{ width: `${(n.total / max) * 100}%` }} /></span>
          <span className="tag-count mono" title={n.count !== n.total ? `${n.count} tagged ${n.name} itself, ${n.total} with the tags under it` : undefined}>
            {n.total}{n.count !== n.total ? <small> ({n.count})</small> : null}
          </span>
          <span className={`tag-dates mono${n.kind === "event" ? " ev" : ""}`}>{dates}</span>
          <button type="button" className="tag-merge" aria-expanded={merging === n}
            aria-label={`Merge ${n.name} into another tag`} title={`Merge #${n.name} into another tag`} onClick={() => startMerge(n)}>Merge</button>
        </div>
        {merging === n && mergeForm(n)}
        {n.children.length > 0 && isOpen && <ul className="tag-tree">{n.children.map((c) => row(c, depth + 1, `${key}/${c.slug}`))}</ul>}
      </li>
    );
  };

  return (
    <div className="tags">
      <div className="rv-filters">
        <input className="tag-find" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a tag" aria-label="Find a tag" />
        <span className="fine mono">{unique} tag{unique === 1 ? "" : "s"} · {data.untagged} untagged entr{data.untagged === 1 ? "y" : "ies"}</span>
      </div>
      {done && <p className="banner ok" role="status">{done} <button type="button" className="linkbtn" onClick={() => setDone("")}>Dismiss</button></p>}
      {data.hidden_private > 0 && (
        <div className="banner lock">◌ Private entries aren't counted (locked), and tags only they use aren't shown. <button type="button" className="linkbtn" onClick={onUnlock}>Unlock</button></div>
      )}
      {data.roots.length === 0
        ? <p className="muted">No tags yet. Tag entries as you journal ("tag that as #family"), or ask llacer to tag past ones.</p>
        : <>
            <div className="tag-head fine" aria-hidden="true"><span>Tag</span><span>Entries</span><span>When</span></div>
            <ul className="tag-tree root" aria-label="Tags">{data.roots.map((r) => row(r, 0, r.slug))}</ul>
            <p className="fine">The count includes the tags under each one (each entry once); the number in brackets is the tag on its own. Pick a tag to see it on the timeline, or Merge to fold it into another.</p>
            <details className="rv-data">
              <summary>Show the tags as a table</summary>
              <div className="scroll-x">
                <table className="rv-table">
                  <thead><tr><th>Tag</th><th>Under</th><th>Entries</th><th>Itself</th><th>When</th></tr></thead>
                  <tbody>
                    {flat.map(({ n, path }, i) => (
                      <tr key={`${path.join("/")}/${n.slug}/${i}`}>
                        <td><button type="button" className="linkbtn" disabled={!n.total} onClick={() => onTag(n)}>#{n.name}</button>{n.kind === "event" ? " (event)" : ""}</td>
                        <td>{path.join(" › ")}</td>
                        <td>{n.total}</td>
                        <td>{n.count}</td>
                        <td className="mono">{n.kind === "event" && n.start ? range(n.start, n.end) : n.first ? range(n.first, n.last) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>}
    </div>
  );
}

function range(a: string, b?: string): string {
  return !b || a === b ? a : `${a} – ${b}`;
}
