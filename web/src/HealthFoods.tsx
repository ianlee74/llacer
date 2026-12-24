// Health › Foods: the food library. Where each value came from, corrections, merges and label scans.
// It's one of the views only a wide screen has (DesktopViews.tsx).
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type FoodDetailResponse, type FoodListItem } from "./api.ts";
import { kcal, num, ScanLabel } from "./Health.tsx";
import { keptPhotoUrl } from "./photos.ts";
import { NUTRIENTS } from "../../src/shared/nutrients.ts";
import type { Route } from "./router.ts";

const FILTERS = [{ id: "", label: "All" }, { id: "composite", label: "Recipes" }, { id: "estimated", label: "Estimated" }, { id: "pending", label: "⧗ Waiting" }];

export function FoodsView({ open, go, reloadKey, onAsk }: { open?: string; go(r: Route): void; reloadKey: string; onAsk?(text: string, photos?: string[]): void }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [items, setItems] = useState<FoodListItem[] | null>(null);
  const [error, setError] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => api.health.foods(q, filter).then((r) => live && setItems(r.items), (e) => live && setError(e.message)), q ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [q, filter, reloadKey, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);

  return (
    <div className={`health-foods${open ? " has-detail" : ""}`}>
      <div className="h-foodlist">
        <div className="h-search">
          <input className="fin" type="search" placeholder={`Search ${items && !q ? `${items.length} ` : ""}foods`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search foods" />
          <div className="h-picks">
            {FILTERS.map((f) => <button key={f.id} type="button" className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}
            <ScanLabel ask="Read this nutrition label into my food library." onAsk={onAsk} />
          </div>
        </div>
        {error && <p className="fine">{error}</p>}
        {items && !items.length && <p className="fine h-empty">{q || filter ? "No foods match." : "No foods yet. They're added as you journal what you eat."}</p>}
        <ul className="h-foods">
          {items?.map((f) => (
            <li key={f.slug}>
              <button type="button" className={`h-food${open === f.slug ? " on" : ""}`} onClick={() => go({ view: "health", tab: "foods", food: f.slug })}>
                <span className="h-name">{f.name}{f.brand && <span className="fine"> {f.brand}</span>}{f.kind === "composite" && <span className="fine"> · recipe</span>}</span>
                <span className={`h-badge ${f.pending ? "pending" : f.basis}`}>{f.pending ? "⧗ lookup" : f.basis === "exact" ? "exact" : "~ estimated"}</span>
                <span className="fine h-serv">{f.serving}{f.calories !== undefined ? ` · ${kcal(f.calories)} kcal` : ""}</span>
                <span className="fine h-uses">{f.uses ? `${f.uses}×` : "unused"}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {open && <FoodDetail key={open} slug={open} go={go} onChanged={reload} onAsk={onAsk} />}
    </div>
  );
}

function FoodDetail({ slug, go, onChanged, onAsk }: { slug: string; go(r: Route): void; onChanged(): void; onAsk?(text: string, photos?: string[]): void }) {
  const [d, setD] = useState<FoodDetailResponse | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Record<string, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [merge, setMerge] = useState<{ q: string; hits: FoodListItem[]; into?: FoodListItem; plan?: string } | null>(null);
  useEffect(() => {
    let live = true;
    api.health.food(slug).then((x) => live && setD(x), (e) => live && setError(e.message));
    return () => { live = false; };
  }, [slug]);
  const close = () => go({ view: "health", tab: "foods" });
  const sources = useMemo(() => new Map((d?.food.sources ?? []).map((s) => [s.key, s])), [d]);
  if (error) return <aside className="h-detail"><button type="button" className="iconbtn" onClick={close} aria-label="Close">×</button><p className="fine">{error}</p></aside>;
  if (!d) return <aside className="h-detail"><p className="fine">Loading…</p></aside>;
  const f = d.food;
  const composite = f.kind === "composite";

  const startEdit = () => setEditing(Object.fromEntries(NUTRIENTS.map((x) => [x.id, d.nutrients[x.id] !== undefined ? String(d.nutrients[x.id]) : ""])));
  const save = async () => {
    if (!editing) return;
    const changes: Record<string, number | null> = {};
    for (const x of NUTRIENTS) {
      const raw = editing[x.id].trim();
      const before = d.nutrients[x.id];
      if (raw === "" && before !== undefined) changes[x.id] = null;
      else if (raw !== "" && Number(raw) !== before) {
        const v = Number(raw);
        if (!Number.isFinite(v) || v < 0) { setError(`${x.name}: a number of 0 or more.`); return; }
        changes[x.id] = v;
      }
    }
    if (!Object.keys(changes).length) { setEditing(null); return; }
    setSaving(true);
    setError("");
    try {
      setD(await api.health.saveFood(slug, { nutrients: changes }));
      setEditing(null);
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  const stopWaiting = async () => {
    try { setD(await api.health.saveFood(slug, { pending: null })); onChanged(); } catch (e: any) { setError(e.message); }
  };
  const findMerge = async (q: string) => {
    setMerge((m) => m && { ...m, q, into: undefined, plan: undefined });
    if (!q.trim()) return;
    const r = await api.health.foods(q).catch(() => ({ items: [] as FoodListItem[] }));
    setMerge((m) => m && m.q === q ? { ...m, hits: r.items.filter((x) => x.slug !== slug).slice(0, 6) } : m);
  };
  const planMerge = async (into: FoodListItem) => {
    try {
      const r = await api.health.mergeFoods(slug, into.slug, true);
      setMerge((m) => m && { ...m, into, plan: `${f.name} folds into ${into.name}: ${r.entries} entr${r.entries === 1 ? "y" : "ies"}${r.recipes.length ? ` and ${r.recipes.length} recipe${r.recipes.length === 1 ? "" : "s"}` : ""} re-pointed, and "${f.name}" kept as another name. This can't be undone.` });
    } catch (e: any) { setError(e.message); }
  };
  const doMerge = async () => {
    if (!merge?.into) return;
    try {
      await api.health.mergeFoods(slug, merge.into.slug, false);
      onChanged();
      go({ view: "health", tab: "foods", food: merge.into.slug });
    } catch (e: any) { setError(e.message); }
  };

  const servingLabel = `${f.serving.label}${f.serving.g ? ` (${num(f.serving.g)} g)` : f.serving.ml ? ` (${num(f.serving.ml)} ml)` : ""}`;
  return (
    <aside className="h-detail" aria-label={f.name}>
      <div className="h-dhead">
        <div>
          <h2>{f.name}</h2>
          <p className="fine">{[f.brand, composite ? `recipe, version ${f.version}` : f.kind, servingLabel].filter(Boolean).join(" · ")}</p>
          {f.aliases?.length ? <p className="fine">Also called: {f.aliases.join(", ")}</p> : null}
        </div>
        <button type="button" className="iconbtn" onClick={close} aria-label="Close">×</button>
      </div>
      {f.pending && (
        <p className="h-pendnote fine">⧗ Waiting for a web lookup{f.pending_note ? `: ${f.pending_note}` : ""}. Research looks it up; every entry updates when it does.
          {" "}<button type="button" className="linkbtn" onClick={stopWaiting}>Stop waiting</button></p>
      )}
      {error && <p className="fine h-error">{error}</p>}
      <div className="h-actions">
        {!composite && !editing && <button type="button" className="pill-btn" onClick={startEdit}>Edit values</button>}
        {editing && <><button type="button" className="btn-primary" disabled={saving} onClick={save}>Save correction</button><button type="button" className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button></>}
        {!editing && <button type="button" className="pill-btn" onClick={() => setMerge(merge ? null : { q: "", hits: [] })}>Merge into…</button>}
        {!editing && !composite && <ScanLabel ask={`Read this nutrition label into ${f.name} (food ${f.slug}).`} onAsk={onAsk} />}
      </div>
      {editing && <p className="fine">Per {f.serving.label}. Saving updates every entry that logged this food{d.uses.length ? ` (${d.uses.length})` : ""}. Empty removes a value.</p>}
      {merge && (
        <div className="h-merge">
          <input className="fin" autoFocus placeholder="The food this is a duplicate of" value={merge.q} onChange={(e) => void findMerge(e.target.value)} />
          {!merge.plan && merge.hits.map((h) => <button key={h.slug} type="button" className="h-food" onClick={() => void planMerge(h)}><span className="h-name">{h.name}{h.brand && <span className="fine"> {h.brand}</span>}</span></button>)}
          {merge.plan && <><p className="fine">{merge.plan}</p><div className="h-actions"><button type="button" className="btn-primary" onClick={doMerge}>Merge</button><button type="button" className="btn-ghost" onClick={() => setMerge(null)}>Cancel</button></div></>}
        </div>
      )}

      {composite && f.components?.length ? (
        <section>
          <div className="eyebrow">Made of</div>
          <ul className="h-parts">
            {f.components.map((c, i) => (
              <li key={i}><button type="button" className="linkbtn" onClick={() => go({ view: "health", tab: "foods", food: c.food.split("@")[0] })}>{c.food}</button> <span className="fine">× {c.qty}{c.unit ? ` ${c.unit}` : ""}</span></li>
            ))}
          </ul>
        </section>
      ) : null}

      <section>
        <div className="eyebrow">Nutrients per serving</div>
        <table className="h-ntable">
          <tbody>
            {NUTRIENTS.filter((x) => editing || d.nutrients[x.id] !== undefined).map((x) => {
              const src = sources.get(d.nutrient_sources[x.id]);
              return (
                <tr key={x.id}>
                  <td>{x.name}</td>
                  <td className="mono num">
                    {editing
                      ? <input className="fin h-ninput" inputMode="decimal" value={editing[x.id]} onChange={(e) => setEditing({ ...editing, [x.id]: e.target.value })} aria-label={x.name} />
                      : `${src?.type === "ai-estimate" ? "~" : ""}${num(d.nutrients[x.id])} ${x.unit}`}
                  </td>
                  <td><span className={`h-src ${src?.type ?? "components"}`} title={src?.title ?? src?.note ?? src?.ref}>{sourceLabel(src?.type, d.nutrient_sources[x.id])}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {d.photos?.length ? (
        <section>
          <div className="eyebrow">Label photo{d.photos.length > 1 ? "s" : ""}</div>
          <div className="h-photos">
            {d.photos.map((p) => (
              <figure key={p}><a href={keptPhotoUrl(p)} target="_blank" rel="noreferrer"><img src={keptPhotoUrl(p)} alt={`${f.name} label`} loading="lazy" /></a></figure>
            ))}
          </div>
        </section>
      ) : null}

      {f.sources?.length ? (
        <section>
          <div className="eyebrow">Sources</div>
          <ul className="h-sources fine">
            {f.sources.map((s) => (
              <li key={s.key}><b>{sourceLabel(s.type, s.key)}</b> {s.title ?? s.note ?? ""}{s.ref && /^https?:/.test(s.ref) ? <> · <a href={s.ref} target="_blank" rel="noreferrer">page</a></> : s.ref?.startsWith("media/") ? <> · <a href={keptPhotoUrl(s.ref)} target="_blank" rel="noreferrer">photo</a></> : s.ref ? ` · ${s.ref}` : ""}{s.retrieved ? ` · ${s.retrieved}` : ""}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {d.notes && <section><div className="eyebrow">Notes</div><p className="fine">{d.notes}</p></section>}

      <section>
        <div className="eyebrow">Logged in {d.uses.length} entr{d.uses.length === 1 ? "y" : "ies"}</div>
        <ul className="h-uses-list">
          {d.uses.slice(0, 20).map((u) => (
            <li key={u.id}><button type="button" className="chip entry" onClick={() => go({ view: "explore", sel: { kind: "entry", id: u.id } })}>{u.title}</button> <span className="fine mono">{u.occurred.slice(0, 10)}</span></li>
          ))}
        </ul>
      </section>

      {d.revisions.length > 0 && (
        <p className="fine">Revision {f.revision} · {d.revisions.length} earlier revision{d.revisions.length === 1 ? "" : "s"} kept · last changed {f.updated.slice(0, 10)}</p>
      )}
    </aside>
  );
}

function sourceLabel(type: string | undefined, key: string): string {
  switch (type) {
    case "usda-fdc": return "USDA";
    case "off": return "Open Food Facts";
    case "label": return "Label";
    case "web": return "Web";
    case "user": return "You";
    case "ai-estimate": return "Estimate";
    default: return key === "components" ? "Parts" : key;
  }
}
