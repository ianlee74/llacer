// The record panel: whatever Explore has selected. A topic's full record (its text, private
// section, relations, who it's with, its timeline), an entry, what happened on a date, or the
// paths between two topics. Everything in it opens in Explore too.
import { useEffect, useState, type CSSProperties } from "react";
import { api, type DateResponse, type EntryRecord, type ExploreItem, type PathResponse, type TopicRecord } from "./api.ts";
import { Chip, Markdown } from "./Markdown.tsx";
import { TYPE_NAMES } from "./Dialogs.tsx";
import { generationLabel } from "./Family.tsx";
import { BrainDot, BrainNames, useBrains } from "./Brains.tsx";
import type { Selection } from "./router.ts";

const TYPED = new Set(["people", "places", "orgs", "projects", "pets"]);
const typeClass = (t?: string) => (t && TYPED.has(t) ? `c-${t}` : "c-none");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2025-09-19", "September 2025" or "2025": how a date reads. */
export function dateLabel(d: string): string {
  if (/^\d{4}-\d{2}$/.test(d)) return `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
  return d.slice(0, 10);
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: string } {
  const [state, setState] = useState<{ data: T | null; error: string }>({ data: null, error: "" });
  useEffect(() => {
    let live = true;
    setState({ data: null, error: "" });
    load().then((data) => live && setState({ data, error: "" }), (e) => live && setState({ data: null, error: e.message === "Not found." ? "llacer doesn't have this (any more)." : e.message }));
    return () => { live = false; };
  }, deps);
  return state;
}

export interface RecordActions {
  open(sel: Selection): void;
  pathFrom(slug: string): void;
  unlock(): void;
  /** An entry's date, once it's known (the river follows it). */
  onEntryDate?(date: string): void;
  /** The zoomable timeline, filtered to a person or place. */
  timeline?(slug: string, type: string): void;
  /** The zoomable timeline, filtered to a tag. */
  tag?(slug: string): void;
  /** A person's family tree. */
  family?(slug: string): void;
}

export function RecordPanel({ sel, path, reloadKey, actions }: { sel?: Selection; path?: PathResponse | null; reloadKey: string; actions: RecordActions }) {
  if (path) return <PathView path={path} actions={actions} />;
  if (!sel) return <p className="muted ex-hint">Select something on the canvas, or type a name in the box below (<span className="kbd">Ctrl K</span>) to jump to a person, place, entry or date.</p>;
  if (sel.kind === "topic") return <TopicView key={sel.id} slug={sel.id} reloadKey={reloadKey} actions={actions} />;
  if (sel.kind === "entry") return <EntryView key={sel.id} id={sel.id} reloadKey={reloadKey} actions={actions} />;
  return <DateView key={sel.id} date={sel.id} reloadKey={reloadKey} actions={actions} />;
}

/** One line in a timeline: opens its entry (or, for a contact record's date, the record). */
export function ItemRow({ item, actions }: { item: ExploreItem; actions: RecordActions }) {
  const target: Selection | null = item.entry_id ? { kind: "entry", id: item.entry_id } : item.topic ? { kind: "topic", id: item.topic } : null;
  return (
    <button type="button" className={`tl-item${item.private ? " priv" : ""}${item.kind === "event" ? " event" : ""}`} disabled={!target}
      style={{ "--c": `var(--t-${item.streams[0]})` } as CSSProperties} onClick={() => target && actions.open(target)}>
      <small><BrainDot id={item.brain} />{item.fuzzy ? "~" : ""}{item.date.slice(0, 10)}{item.what ? ` · ${item.what}` : ""}{item.private ? " · private" : ""}</small>
      {item.title}
    </button>
  );
}

function TopicView({ slug, reloadKey, actions }: { slug: string; reloadKey: string; actions: RecordActions }) {
  const { data: t, error } = useLoad(() => api.explore.topic(slug), [slug, reloadKey]);
  if (error) return <p className="error">{error}</p>;
  if (!t) return <Loading />;
  const sub = [TYPE_NAMES[t.type] ?? t.type, t.place, t.status].filter(Boolean).join(" · ");
  // A person's family is under Family (three generations out); the rest stay here.
  const others = t.family ? t.relations.filter((r) => !r.family) : t.relations;
  return (
    <article className="record" aria-label={t.title}>
      <Head title={t.title} type={t.type} sub={sub} />
      {t.brains && t.brains.length > 1 && <p className="fine brains-line">In <BrainNames ids={t.brains} /></p>}
      {t.aliases && <p className="fine">Also {t.aliases.join(", ")}</p>}
      <div className="record-actions">
        <button type="button" className="pill-btn" onClick={() => actions.pathFrom(t.slug)}>Path to…</button>
        {actions.timeline && (t.type === "people" || t.type === "places") && t.timeline_total > 0 && (
          <button type="button" className="pill-btn" onClick={() => actions.timeline!(t.slug, t.type)}>On the timeline</button>
        )}
        {t.last_mentioned && <span className="fine">Last mentioned {t.last_mentioned.date.slice(0, 10)}</span>}
      </div>
      <PrivateBox p={t.private} unlock={actions.unlock} />
      {t.records ? <BrainRecords records={t.records} /> : t.summary.trim() && <Markdown text={t.summary} />}
      {t.type === "people" && <GenderField key={t.slug} t={t} />}
      {t.facts.length > 0 && (
        <dl className="kv">
          {t.facts.map((f) => <div key={f.kind}><dt>{f.kind}</dt><dd>{f.value ?? (f.conflict ? "sources disagree" : "")}</dd></div>)}
        </dl>
      )}
      {t.roles && (
        <section><h4 className="section-label">Roles</h4>
          <ul className="plain">{t.roles.map((r, i) => <li key={i}>{r.name}{r.from || r.to ? <span className="fine"> · {r.from ?? "…"}–{r.to ?? "now"}</span> : null}</li>)}</ul>
        </section>
      )}
      {t.family && <FamilySection t={t} actions={actions} />}
      {others.length > 0 && (
        <section><h4 className="section-label">{t.family ? "Other relations" : "Relations"}</h4>
          <div className="rels">
            {others.map((r, i) => (
              <div key={i} className="rel"><Chip target={{ kind: "topic", id: r.with }} label={r.title} /><span>{r.label ? `${r.kind} · ${r.label}` : r.kind}</span></div>
            ))}
          </div>
        </section>
      )}
      {t.together.length > 0 && (
        <section><h4 className="section-label">Together most with</h4>
          <div className="rels">
            {t.together.map((x) => (
              <div key={x.with} className="rel"><Chip target={{ kind: "topic", id: x.with }} label={x.title} /><span>{x.count} {x.count === 1 ? "entry" : "entries"}{x.last ? ` · ${x.last.slice(0, 4)}` : ""}</span></div>
            ))}
          </div>
        </section>
      )}
      <section><h4 className="section-label">Timeline · {t.timeline_total}</h4>
        {t.timeline.length
          ? <div className="mini-tl">{t.timeline.map((i) => <ItemRow key={i.id} item={i} actions={actions} />)}</div>
          : <p className="muted">No entries mention it yet.</p>}
        {t.timeline_total > t.timeline.length && <p className="fine">The latest {t.timeline.length} of {t.timeline_total}.</p>}
      </section>
      {t.hidden_private > 0 && <LockedNote unlock={actions.unlock} />}
    </article>
  );
}

/** A person's gender, recorded or (dimmed) guessed from their family relations, and a way to set it. */
function GenderField({ t }: { t: TopicRecord }) {
  const [g, setG] = useState({ gender: t.gender, guessed: t.gender_guessed });
  const [error, setError] = useState("");
  const change = async (v: string) => {
    setError("");
    try {
      const r = await api.family.setGender(t.slug, (v || null) as "female" | "male" | null);
      setG({ gender: (r.gender ?? undefined) as TopicRecord["gender"], guessed: undefined });
    } catch (e: any) { setError(e.message); }
  };
  return (
    <div className="gender-row">
      <label className="fam-field">Gender
        <select value={g.guessed ? "" : g.gender ?? ""} onChange={(e) => change(e.target.value)}>
          <option value="">{g.guessed ? `Not recorded (looks ${g.gender})` : "Not recorded"}</option>
          <option value="female">Female</option>
          <option value="male">Male</option>
        </select>
      </label>
      {g.guessed && <button type="button" className="linkbtn" onClick={() => change(g.gender!)}>Record {g.gender}</button>}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

const FAMILY_SHOWN = 14;

/** A person's relatives, by generation, with a way to the family tree. */
function FamilySection({ t, actions }: { t: TopicRecord; actions: RecordActions }) {
  const [all, setAll] = useState(false);
  const family = t.family ?? [];
  const shown = all ? family : family.slice(0, FAMILY_SHOWN);
  const gens = [...new Set(shown.map((k) => k.generation))].sort((a, b) => b - a);
  return (
    <section>
      <div className="section-row">
        <h4 className="section-label">Family{family.length ? ` · ${family.length}` : ""}</h4>
        {actions.family && <button type="button" className="linkbtn" onClick={() => actions.family!(t.slug)}>{family.length ? "Family tree" : "Add family"}</button>}
      </div>
      {family.length === 0 && <p className="muted">No family recorded yet.</p>}
      {gens.map((g) => (
        <div key={g} className="fam-gen-group">
          <span className="fine">{generationLabel(g)}</span>
          <div className="rels">
            {shown.filter((k) => k.generation === g).map((k) => (
              <div key={k.slug} className="rel" title={k.via ? `Through ${k.via.join(" → ")}` : undefined}>
                <Chip target={{ kind: "topic", id: k.slug }} label={k.title} />
                <span>{k.relation}{k.via ? <><br />via {k.via[0]}</> : null}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
      {family.length > FAMILY_SHOWN && <button type="button" className="linkbtn" onClick={() => setAll((a) => !a)}>{all ? "Show fewer" : `Show all ${family.length}`}</button>}
    </section>
  );
}

function EntryView({ id, reloadKey, actions }: { id: string; reloadKey: string; actions: RecordActions }) {
  const { data: e, error } = useLoad(() => api.explore.entry(id), [id, reloadKey]);
  useEffect(() => { if (e?.occurred) actions.onEntryDate?.(e.occurred); }, [e?.occurred]);
  if (error) return <p className="error">{error}</p>;
  if (!e) return <Loading />;
  if (e.locked) {
    return (
      <article className="record">
        <Head title="Private entry" type="private" sub="Encrypted" />
        <div className="private-box"><span>◌ This entry is private.</span><button type="button" className="linkbtn" onClick={actions.unlock}>Unlock to read it</button></div>
      </article>
    );
  }
  return <EntryBody e={e} actions={actions} />;
}

/** A topic in several brains: each brain's own text, under its name. */
function BrainRecords({ records }: { records: NonNullable<TopicRecord["records"]> }) {
  const { list } = useBrains();
  return (
    <>
      {records.filter((r) => r.summary.trim()).map((r) => (
        <section key={r.brain} className="brain-record">
          <h4 className="section-label"><BrainDot id={r.brain} always /> {list.find((b) => b.id === r.brain)?.name ?? r.brain}</h4>
          <Markdown text={r.summary} />
        </section>
      ))}
    </>
  );
}

function EntryBody({ e, actions }: { e: EntryRecord; actions: RecordActions }) {
  const day = e.occurred?.slice(0, 10);
  const sub = [e.private ? "Private entry" : "Journal entry", e.type, e.fuzzy ? `~${day}` : null].filter(Boolean).join(" · ");
  return (
    <article className="record" aria-label={e.title}>
      <Head title={e.title} type={e.private ? "private" : "entry"} sub={sub} />
      {e.brain && <p className="fine brains-line">In <BrainNames ids={[e.brain]} /></p>}
      {day && <div className="record-actions"><Chip target={{ kind: "date", id: day }} label={dateLabel(day)} />{e.tags?.map((t) => actions.tag
        ? <button key={t} type="button" className="tag linkbtn" title={`#${t} on the timeline`} onClick={() => actions.tag!(t)}>#{t}</button>
        : <span key={t} className="tag">#{t}</span>)}</div>}
      {e.topics && e.topics.length > 0 && <div className="chips">{e.topics.map((t) => <Chip key={t.slug} target={{ kind: "topic", id: t.slug }} label={t.title} />)}</div>}
      {e.body?.trim() ? <Markdown text={e.body} /> : <p className="muted">Nothing written here yet.</p>}
      {!!e.private_parts_hidden && (
        <div className="banner lock">◌ {e.private_parts_hidden === 1 ? "One part of this entry is" : `${e.private_parts_hidden} parts of this entry are`} private. <button type="button" className="linkbtn" onClick={actions.unlock}>Unlock</button> to read {e.private_parts_hidden === 1 ? "it" : "them"}.</div>
      )}
      {e.events && (
        <section><h4 className="section-label">Dated in this entry</h4>
          <ul className="plain">{e.events.map((ev) => <li key={ev.id}><span className="mono fine">{ev.date}</span> {ev.summary ?? ev.kind}</li>)}</ul>
        </section>
      )}
    </article>
  );
}

function DateView({ date, reloadKey, actions }: { date: string; reloadKey: string; actions: RecordActions }) {
  const { data, error } = useLoad<DateResponse>(() => api.explore.date(date), [date, reloadKey]);
  if (error) return <p className="error">{error}</p>;
  if (!data) return <Loading />;
  const exact = data.items.filter((i) => !i.fuzzy), fuzzy = data.items.filter((i) => i.fuzzy);
  return (
    <article className="record" aria-label={dateLabel(data.date)}>
      <Head title={dateLabel(data.date)} type="date" sub={`${data.total} item${data.total === 1 ? "" : "s"}`} />
      {exact.length > 0 && <div className="mini-tl">{exact.map((i) => <ItemRow key={i.id} item={i} actions={actions} />)}</div>}
      {fuzzy.length > 0 && <section><h4 className="section-label">Around then (dates not exact)</h4><div className="mini-tl">{fuzzy.map((i) => <ItemRow key={i.id} item={i} actions={actions} />)}</div></section>}
      {data.total === 0 && <p className="muted">Nothing recorded then.</p>}
      {data.total > data.items.length && <p className="fine">Showing {data.items.length} of {data.total}.</p>}
    </article>
  );
}

function PathView({ path, actions }: { path: PathResponse; actions: RecordActions }) {
  return (
    <article className="record" aria-label="Paths">
      <span className="section-label">Path</span>
      {path.paths.length === 0
        ? <p className="muted">No connection within six steps.</p>
        : path.paths.map((p, i) => (
            <ol key={i} className="path-steps" aria-label={`${p.hops} step${p.hops === 1 ? "" : "s"}`}>
              {p.path.map((s, j) => (
                <li key={j}>
                  {j > 0 && <span className="via">{s.kind === "together" ? "together with" : s.kind}</span>}
                  <Chip target={{ kind: "topic", id: s.slug }} label={s.title} />
                </li>
              ))}
            </ol>
          ))}
      {path.hidden_private > 0 && <LockedNote unlock={actions.unlock} />}
    </article>
  );
}

function Head({ title, type, sub }: { title: string; type: string; sub: string }) {
  return (
    <div className="card-h">
      <span className={`avatar ${type === "private" ? "c-private" : type === "entry" || type === "date" ? "c-entry" : typeClass(type)}`} aria-hidden="true">
        {type === "date" ? "◆" : title.slice(0, 1).toUpperCase()}
      </span>
      <div><h3>{title}</h3><span className="meta">{sub}</span></div>
    </div>
  );
}

function PrivateBox({ p, unlock }: { p: TopicRecord["private"]; unlock(): void }) {
  if (!p) return null;
  if ("locked" in p) {
    return <div className="private-box"><span>◌ ID numbers and private notes are locked.</span><button type="button" className="linkbtn" onClick={unlock}>Unlock</button></div>;
  }
  return (
    <div className="private-box open">
      <span className="section-label">Private</span>
      {p.ids.map((x, i) => <span key={i} className="mono">{x.kind}: {x.value}</span>)}
      {p.notes.trim() && <Markdown text={p.notes} />}
    </div>
  );
}

function LockedNote({ unlock }: { unlock(): void }) {
  return <div className="banner lock">◌ Private entries aren't included (locked). <button type="button" className="linkbtn" onClick={unlock}>Unlock</button></div>;
}

function Loading() {
  return <div className="record"><div className="skel" /><div className="skel" style={{ width: "60%" }} /></div>;
}
