// The record panel: whatever Explore has selected. A topic's full record (its text, private
// section, relations, who it's with, its timeline), an entry, what happened on a date, or the
// paths between two topics. Everything in it opens in Explore too.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { api, type ContactAddress, type ContactCard, type ContactDate, type ContactIdNumber, type ContactPatch, type ContactRelation, type ContactValue, type DateResponse, type EntryRecord, type ExploreItem, type PathResponse, type SearchHit, type TopicRecord } from "./api.ts";
import { Chip, Markdown } from "./Markdown.tsx";
import { TYPE_NAMES } from "./Dialogs.tsx";
import { generationLabel } from "./Family.tsx";
import { Lock } from "./JournalCard.tsx";
import { VaultDot, VaultNames, useVaults } from "./Vaults.tsx";
import type { Selection } from "./router.ts";

const TYPED = new Set(["people", "places", "orgs", "projects", "pets"]);
const typeClass = (t?: string) => (t && TYPED.has(t) ? `c-${t}` : "c-none");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2025-09-19", "September 2025" or "2025": how a date reads. */
export function dateLabel(d: string): string {
  if (/^\d{4}-\d{2}$/.test(d)) return `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
  return d.slice(0, 10);
}

/** "Sep 26" this year, else "Sep 2024" (or as much of it as is known). */
function shortDate(d: string): string {
  if (d.length < 7) return d;
  const month = MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3);
  return d.length >= 10 && Number(d.slice(0, 4)) === new Date().getFullYear() ? `${month} ${Number(d.slice(8, 10))}` : `${month} ${d.slice(0, 4)}`;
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
  /** Asks the Assistant about it, in the chat that's open. */
  ask?(title: string): void;
}

export function RecordPanel({ sel, path, reloadKey, actions }: { sel?: Selection; path?: PathResponse | null; reloadKey: string; actions: RecordActions }) {
  if (path) return <PathView path={path} actions={actions} />;
  if (!sel) return <p className="muted ex-hint">Select something on the canvas, or type a name in the box at the top (<span className="kbd">Ctrl K</span>) to jump to a person, place, entry or date.</p>;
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
      <small><VaultDot id={item.vault} />{item.fuzzy ? "~" : ""}{item.date.slice(0, 10)}{item.what ? ` · ${item.what}` : ""}{item.private ? " · private" : ""}</small>
      {item.title}
    </button>
  );
}

function TopicView({ slug, reloadKey, actions }: { slug: string; reloadKey: string; actions: RecordActions }) {
  /** Bumped when the contact card saves, so the record (and the relations it changed) reloads. */
  const [rev, setRev] = useState(0);
  const [editing, setEditing] = useState(false);
  const { data: t, error } = useLoad(() => api.explore.topic(slug), [slug, reloadKey, rev]);
  if (error) return <p className="error">{error}</p>;
  if (!t) return <Loading />;
  const sub = [TYPE_NAMES[t.type] ?? t.type, t.place, t.status, t.last_mentioned && `last mentioned ${shortDate(t.last_mentioned.date)}`].filter(Boolean).join(" · ");
  // A person's family is under Family (three generations out) and their employers on the
  // contact card; the rest stay here.
  const others = t.relations.filter((r) => !(t.family && r.family) && !(t.contact && t.type === "people" && r.kind === "works-at"));
  // The birthday and dated events are on the contact card; a fact stays only when sources disagree.
  const facts = t.facts.filter((f) => f.conflict || !t.contact || !(f.kind === "birth" ? t.contact.birthday : t.contact.dates.some((d) => d.date === f.value)));
  return (
    <article className="record" aria-label={t.title}>
      <Head title={t.title} type={t.type} sub={sub} />
      {t.vaults && t.vaults.length > 1 && <p className="fine vaults-line">In <VaultNames ids={t.vaults} /></p>}
      {t.aliases && <p className="fine">Also {t.aliases.join(", ")}</p>}
      {t.records ? <VaultRecords records={t.records} /> : t.summary.trim() && <Markdown text={t.summary} />}
      <div className="record-actions">
        {actions.ask && <button type="button" className="pill-btn ask" onClick={() => actions.ask!(t.title)}>Ask about {t.type === "people" ? t.title.split(" ")[0] : t.title}</button>}
        <button type="button" className="pill-btn" onClick={() => actions.pathFrom(t.slug)}>Path to…</button>
        {actions.timeline && (t.type === "people" || t.type === "places") && t.timeline_total > 0 && (
          <button type="button" className="pill-btn" onClick={() => actions.timeline!(t.slug, t.type)}>On the timeline</button>
        )}
        {t.contact && !editing && <button type="button" className="pill-btn" onClick={() => setEditing(true)}>Edit</button>}
      </div>
      {t.private && !("locked" in t.private) && <PrivateBox p={t.private} />}
      {t.type === "people" && <GenderField key={t.slug} t={t} />}
      {t.contact && <ContactSection key={`contact-${t.slug}`} t={t} editing={editing} setEditing={setEditing} unlock={actions.unlock} onSaved={() => setRev((n) => n + 1)} />}
      {facts.length > 0 && (
        <dl className="kv">
          {facts.map((f) => <div key={f.kind}><dt>{f.kind}</dt><dd>{f.value ?? (f.conflict ? "sources disagree" : "")}</dd></div>)}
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
      <RecordLocked own={!!t.private && "locked" in t.private} entries={t.hidden_private > 0} unlock={actions.unlock} />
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
        <LockedRow unlock={actions.unlock} action="Unlock to read it">This entry is private.</LockedRow>
      </article>
    );
  }
  return <EntryBody e={e} actions={actions} />;
}

/** A topic in several vaults: each vault's own text, under its name. */
function VaultRecords({ records }: { records: NonNullable<TopicRecord["records"]> }) {
  const { list } = useVaults();
  return (
    <>
      {records.filter((r) => r.summary.trim()).map((r) => (
        <section key={r.vault} className="vault-record">
          <h4 className="section-label"><VaultDot id={r.vault} always /> {list.find((b) => b.id === r.vault)?.name ?? r.vault}</h4>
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
      {e.vault && <p className="fine vaults-line">In <VaultNames ids={[e.vault]} /></p>}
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

/** What a record keeps back while locked, as far as the server says: its own private notes, and that private entries aren't counted. */
function RecordLocked({ own, entries, unlock }: { own: boolean; entries: boolean; unlock(): void }) {
  if (!own && !entries) return null;
  return <LockedRow unlock={unlock}>{own ? (entries ? "ID numbers, private notes and private entries are hidden" : "ID numbers and private notes are hidden") : "Private entries aren't included"}</LockedRow>;
}

/** The rose row for what's hidden, and the way to unlock. */
function LockedRow({ children, unlock, action = "Unlock" }: { children: ReactNode; unlock(): void; action?: string }) {
  return <div className="locked-row"><Lock size={14} /><span>{children}</span><button type="button" className="linkbtn" onClick={unlock}>{action}</button></div>;
}

function PrivateBox({ p }: { p: Exclude<NonNullable<TopicRecord["private"]>, { locked: true }> }) {
  return (
    <div className="private-box open">
      <span className="section-label">Private</span>
      {p.ids.map((x, i) => (
        <span key={i} className="mono">{x.kind}: {x.value}{[x.issued && `issued ${x.issued}`, x.expires && `expires ${x.expires}`, x.note].filter(Boolean).length > 0 && (
          <span className="fine"> · {[x.issued && `issued ${x.issued}`, x.expires && `expires ${x.expires}`, x.note].filter(Boolean).join(" · ")}</span>
        )}</span>
      ))}
      {p.notes.trim() && <Markdown text={p.notes} />}
    </div>
  );
}

function LockedNote({ unlock }: { unlock(): void }) {
  return <LockedRow unlock={unlock}>Private entries aren't included</LockedRow>;
}

function Loading() {
  return <div className="record"><div className="skel" /><div className="skel" style={{ width: "60%" }} /></div>;
}

// --- The contact card ----------------------------------------------------------------------
// A contact record's address-book data (phones, emails, websites, social handles, addresses,
// employer and job, birthday…), and a form that edits it in place (PUT /api/contacts/<slug>).

type ListField = "phones" | "emails" | "websites" | "handles" | "custom";
const LIST_ORDER: ListField[] = ["phones", "emails", "websites", "handles", "custom"];
const LIST_NAMES: Record<ListField, { heading: string; one: string; placeholder: string }> = {
  phones: { heading: "Phone", one: "phone", placeholder: "555 0100" },
  emails: { heading: "Email", one: "email", placeholder: "name@example.com" },
  websites: { heading: "Web", one: "website", placeholder: "example.com" },
  handles: { heading: "Social", one: "handle", placeholder: "@handle or a link" },
  custom: { heading: "Other", one: "field", placeholder: "value" },
};
const COMMON_LABELS: Record<ListField | "addresses", string[]> = {
  phones: ["mobile", "home", "work", "main", "fax", "other"],
  emails: ["home", "work", "other"],
  websites: ["homepage", "work", "blog", "portfolio", "other"],
  handles: ["linkedin", "x", "instagram", "facebook", "github", "mastodon", "bluesky", "threads", "tiktok", "youtube", "signal", "whatsapp", "telegram", "discord"],
  custom: [],
  addresses: ["home", "work", "other"],
};
/** The scalar fields the card edits, per contact type (organizations have only the lists). */
const SCALAR_FIELDS: Record<string, { key: keyof ContactCard; label: string; placeholder?: string }[]> = {
  people: [
    { key: "job_title", label: "Job title" }, { key: "department", label: "Department" },
    { key: "birthday", label: "Birthday", placeholder: "YYYY-MM-DD or --MM-DD" }, { key: "pronouns", label: "Pronouns" },
    { key: "relationship", label: "Relationship to me", placeholder: "friend, colleague, cousin…" }, { key: "met", label: "How we met" },
  ],
  pets: [
    { key: "species", label: "Species" }, { key: "breed", label: "Breed" }, { key: "birthday", label: "Birthday", placeholder: "YYYY-MM-DD or --MM-DD" },
    { key: "vet", label: "Vet" }, { key: "trainer", label: "Trainer" },
  ],
  orgs: [{ key: "role", label: "My role there" }, { key: "start", label: "From", placeholder: "YYYY or YYYY-MM-DD" }, { key: "end", label: "Until", placeholder: "YYYY or YYYY-MM-DD" }],
};
const DATE_LABELS = ["anniversary", "death", "graduation", "adoption", "moved", "retired", "baptism"];
const RELATION_KINDS = ["friend", "partner", "relative", "manager", "reports-to", "assistant", "colleague", "member-of", "neighbor", "doctor", "pet-of", "lives-at", "owns"];
const ID_KINDS = ["ssn", "passport", "license", "ktn", "insurance", "member", "account"];

/** Where a social handle lives, when its network is known and the value isn't already a link. */
export function handleUrl(label: string | undefined, value: string): string | undefined {
  if (/^https?:\/\//i.test(value)) return value;
  const v = value.trim().replace(/^@/, "");
  if (!v || /\s/.test(v)) return undefined;
  const at = /^([^@]+)@([^@]+)$/.exec(v); // Mastodon-style user@host
  switch ((label ?? "").toLowerCase().replace(/[^a-z]/g, "")) {
    case "x": case "twitter": return `https://x.com/${v}`;
    case "instagram": return `https://instagram.com/${v}`;
    case "facebook": return `https://facebook.com/${v}`;
    case "github": return `https://github.com/${v}`;
    case "linkedin": return `https://www.linkedin.com/in/${v}`;
    case "threads": return `https://www.threads.net/@${v}`;
    case "tiktok": return `https://www.tiktok.com/@${v}`;
    case "youtube": return `https://www.youtube.com/@${v}`;
    case "bluesky": return `https://bsky.app/profile/${v}`;
    case "mastodon": return at ? `https://${at[2]}/@${at[1]}` : undefined;
    case "telegram": return `https://t.me/${v}`;
    default: return undefined;
  }
}

/** "March 8" or "March 8, 1990". */
function birthdayLabel(d: string): string {
  const m = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return d;
  const md = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
  return m[1] === "-" ? md : `${md}, ${m[1]}`;
}

const siteLabel = (url: string) => url.replace(/^https?:\/\//i, "").replace(/^www\./, "").replace(/\/$/, "");
const addressLines = (a: ContactAddress): string[] => [
  a.po_box ? `PO Box ${a.po_box}` : "", a.street ?? "", a.extended ?? "",
  `${[a.city, a.region].filter(Boolean).join(", ")} ${a.postal ?? ""}`, a.country ?? "",
].map((s) => s.trim()).filter(Boolean);


/** A date on the card: "March 8", "March 8, 1990", "September 2025" or "2025". */
function anyDateLabel(d: string): string {
  if (/^(\d{4}|-)-\d{2}-\d{2}$/.test(d)) return birthdayLabel(d);
  return dateLabel(d);
}
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function ContactSection({ t, editing, setEditing, unlock, onSaved }: { t: TopicRecord; editing: boolean; setEditing(on: boolean): void; unlock(): void; onSaved(): void }) {
  const c = t.contact!;
  if (editing) return <ContactEditor t={t} unlock={unlock} onDone={(saved) => { setEditing(false); if (saved) onSaved(); }} />;

  const rows: { k: string; v: ReactNode }[] = [];
  const line = (main: ReactNode, label?: string, key?: string | number) => <div key={key} className="line">{main}{label && <span className="fine">{label}</span>}</div>;
  if (t.type === "people" && (c.employer || c.job_title || c.department)) {
    rows.push({ k: "Work", v: (
      <div className="line">
        {c.employer && <Chip target={{ kind: "topic", id: c.employer.slug }} label={c.employer.title} />}
        {(c.job_title || c.department) && <span>{[c.job_title, c.department].filter(Boolean).join(" · ")}</span>}
        {c.employer?.from && <span className="fine">since {dateLabel(c.employer.from)}</span>}
      </div>
    ) });
  }
  if (t.type === "orgs" && (c.role || c.start || c.end)) {
    rows.push({ k: "My role", v: line(<span>{c.role ?? "—"}</span>, c.start || c.end ? `${c.start ? anyDateLabel(c.start) : "…"} – ${c.end ? anyDateLabel(c.end) : "now"}` : undefined) });
  }
  if (c.phones.length) rows.push({ k: "Phone", v: c.phones.map((p, i) => line(<a href={`tel:${p.value.replace(/[^\d+]/g, "")}`}>{p.value}</a>, p.label, i)) });
  if (c.emails.length) rows.push({ k: "Email", v: c.emails.map((e, i) => line(<a href={`mailto:${e.value}`}>{e.value}</a>, e.label, i)) });
  if (c.websites.length) rows.push({ k: "Web", v: c.websites.map((w, i) => line(<a href={w.value} target="_blank" rel="noreferrer noopener">{siteLabel(w.value)}</a>, w.label, i)) });
  if (c.handles.length) {
    rows.push({ k: "Social", v: c.handles.map((h, i) => {
      const url = handleUrl(h.label, h.value);
      return line(url ? <a href={url} target="_blank" rel="noreferrer noopener">{/^https?:/i.test(h.value) ? siteLabel(h.value) : h.value}</a> : <span>{h.value}</span>, h.label, i);
    }) });
  }
  if (c.addresses.length) rows.push({ k: "Address", v: c.addresses.map((a, i) => line(<span className="addr">{addressLines(a).join("\n")}</span>, a.label, i)) });
  if (c.birthday) rows.push({ k: "Birthday", v: birthdayLabel(c.birthday) });
  for (const d of c.dates) rows.push({ k: cap(d.label), v: anyDateLabel(d.date) });
  for (const [k, label] of [["pronouns", "Pronouns"], ["relationship", "To me"], ["met", "Met"], ["species", "Species"], ["breed", "Breed"], ["vet", "Vet"], ["trainer", "Trainer"]] as const) {
    if (c[k]) rows.push({ k: label, v: c[k] });
  }
  for (const x of c.custom) rows.push({ k: x.label ?? "Other", v: x.value });
  if (c.past_employers?.length) {
    rows.push({ k: "Before", v: c.past_employers.map((e, i) => line(
      <><Chip target={{ kind: "topic", id: e.slug }} label={e.title} />{e.job_title && <span>{e.job_title}</span>}</>,
      [e.from, e.to].some(Boolean) ? `${e.from ? dateLabel(e.from) : "…"} – ${e.to ? dateLabel(e.to) : "…"}` : undefined, i,
    )) });
  }
  return (
    <section className="contact" aria-label="Contact details">
      <div className="section-row">
        <h4 className="section-label">Contact</h4>
        {!rows.length && <button type="button" className="linkbtn" onClick={() => setEditing(true)}>Add details</button>}
      </div>
      {rows.length
        ? <dl className="kv contact-kv">{rows.map((r, i) => <div key={i}><dt>{r.k}</dt><dd>{r.v}</dd></div>)}</dl>
        : <p className="muted">No contact details yet.</p>}
    </section>
  );
}

type Pick = { slug: string; title: string; type?: string };

interface ContactDraft {
  title: string;
  /** Comma-separated. */
  aliases: string;
  summary: string;
  lists: Record<ListField, ContactValue[]>;
  addresses: ContactAddress[];
  scalars: Partial<Record<keyof ContactCard, string>>;
  dates: ContactDate[];
  others: ContactRelation[];
  /** A relation being added. */
  newRel: { kind: string; pick: Pick | null; q: string };
  /** The employer: an organization in llacer, or a name to create one; `since` is the stint's start. */
  org: Pick | null;
  orgName: string;
  since: string;
  /** The sidecar, when unlocked. */
  ids: ContactIdNumber[];
  notes: string;
}

function draftOf(t: TopicRecord): ContactDraft {
  const c = t.contact!;
  const scalars: ContactDraft["scalars"] = {};
  for (const f of SCALAR_FIELDS[t.type] ?? []) scalars[f.key] = (c[f.key] as string | undefined) ?? "";
  const priv = t.private && !("locked" in t.private) ? t.private : undefined;
  return {
    title: t.title, aliases: (t.aliases ?? []).join(", "), summary: t.summary,
    lists: { phones: [...c.phones], emails: [...c.emails], websites: [...c.websites], handles: [...c.handles], custom: [...c.custom] },
    addresses: c.addresses.map((a) => ({ ...a })),
    scalars,
    dates: c.dates.map((d) => ({ ...d })),
    others: c.others.map((r) => ({ ...r })),
    newRel: { kind: "", pick: null, q: "" },
    org: c.employer ? { slug: c.employer.slug, title: c.employer.title } : null,
    orgName: "",
    since: c.employer?.from ?? "",
    ids: (priv?.ids ?? []).map((x) => ({ ...x })),
    notes: priv?.notes ?? "",
  };
}

/** The whole record as a form. Saving sends every field; the server trims and checks them. */
function ContactEditor({ t, unlock, onDone }: { t: TopicRecord; unlock(): void; onDone(saved: boolean): void }) {
  const c = t.contact!;
  const [d, setD] = useState<ContactDraft>(() => draftOf(t));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const people = t.type === "people";
  const scalarDefs = SCALAR_FIELDS[t.type] ?? [];
  const noun = t.type === "people" ? "person" : t.type === "pets" ? "pet" : "organization";

  const setList = (f: ListField, items: ContactValue[]) => setD((x) => ({ ...x, lists: { ...x.lists, [f]: items } }));
  const patchItem = (f: ListField, i: number, p: Partial<ContactValue>) => setList(f, d.lists[f].map((x, j) => (j === i ? { ...x, ...p } : x)));
  const patchAddress = (i: number, p: Partial<ContactAddress>) => setD((x) => ({ ...x, addresses: x.addresses.map((a, j) => (j === i ? { ...a, ...p } : a)) }));
  const patchDate = (i: number, p: Partial<ContactDate>) => setD((x) => ({ ...x, dates: x.dates.map((a, j) => (j === i ? { ...a, ...p } : a)) }));
  const patchOther = (i: number, p: Partial<ContactRelation>) => setD((x) => ({ ...x, others: x.others.map((a, j) => (j === i ? { ...a, ...p } : a)) }));
  const patchId = (i: number, p: Partial<ContactIdNumber>) => setD((x) => ({ ...x, ids: x.ids.map((a, j) => (j === i ? { ...a, ...p } : a)) }));
  const addRelation = () => {
    const { kind, pick } = d.newRel;
    if (!kind.trim() || !pick) return;
    setD((x) => ({ ...x, others: [...x.others, { kind: kind.trim(), with: pick.slug, title: pick.title, type: pick.type }], newRel: { kind: "", pick: null, q: "" } }));
  };

  const save = async () => {
    setBusy(true);
    setError("");
    const patch: ContactPatch = {
      ...d.lists, addresses: d.addresses, dates: d.dates,
      title: d.title, aliases: d.aliases.split(",").map((a) => a.trim()).filter(Boolean), summary: d.summary,
      relations: d.others.map(({ kind, with: w, label, from, to }) => ({ kind, with: w, label, from, to })),
    };
    for (const f of scalarDefs) (patch as any)[f.key] = d.scalars[f.key] ?? "";
    if (people) {
      const was = c.employer;
      if (d.org) {
        if (d.org.slug !== was?.slug || d.since !== (was?.from ?? "")) patch.employer = { org: d.org.slug, since: d.since || undefined };
      } else if (d.orgName.trim()) patch.employer = { new_org: d.orgName.trim(), since: d.since || undefined };
      else if (was) patch.employer = null;
    }
    if (t.private_editable) patch.private = { ids: d.ids, notes: d.notes };
    try {
      await api.contact.update(t.slug, patch);
      onDone(true);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <form className="contact-edit" aria-label={`Edit ${t.title}'s record`} onSubmit={(e) => { e.preventDefault(); if (!busy) save(); }}>
      <div className="section-row">
        <h4 className="section-label">Contact</h4>
        <button type="button" className="linkbtn" onClick={() => onDone(false)} disabled={busy}>Cancel</button>
      </div>
      <fieldset>
        <legend className="fam-field">Name</legend>
        <input className="fin" value={d.title} aria-label="Name" required onChange={(e) => setD((x) => ({ ...x, title: e.target.value }))} />
        <label className="c-field"><span>Also known as</span>
          <input className="fin" value={d.aliases} placeholder="Other names, separated by commas" onChange={(e) => setD((x) => ({ ...x, aliases: e.target.value }))} />
        </label>
      </fieldset>
      {people && (
        <fieldset>
          <legend className="fam-field">Employer</legend>
          <TopicPicker pick={d.org} name={d.orgName} exclude={t.slug} types={["orgs"]} placeholder="An organization in llacer, or a new one"
            hint={(name) => `Pick one above, or save to create “${name}”.`} onChange={(org, name) => setD((x) => ({ ...x, org, orgName: name }))} />
          <label className="c-field"><span>Since</span><input className="fin" value={d.since} placeholder="YYYY-MM-DD" onChange={(e) => setD((x) => ({ ...x, since: e.target.value }))} /></label>
        </fieldset>
      )}
      {scalarDefs.length > 0 && (
        <div className="c-grid">
          {scalarDefs.map((f) => (
            <label key={f.key} className="c-field"><span>{f.label}</span>
              <input className="fin" value={d.scalars[f.key] ?? ""} placeholder={f.placeholder} onChange={(e) => setD((x) => ({ ...x, scalars: { ...x.scalars, [f.key]: e.target.value } }))} />
            </label>
          ))}
        </div>
      )}
      {LIST_ORDER.map((f) => (
        <fieldset key={f}>
          <legend className="fam-field">{LIST_NAMES[f].heading}</legend>
          {d.lists[f].map((item, i) => (
            <div key={i} className="c-row">
              <input className="fin" list={`contact-labels-${f}`} value={item.label ?? ""} placeholder={f === "custom" ? "what it is" : "label"} aria-label={`${LIST_NAMES[f].one} label`}
                onChange={(e) => patchItem(f, i, { label: e.target.value })} />
              <input className="fin" type={f === "emails" ? "email" : f === "phones" ? "tel" : "text"} value={item.value} placeholder={LIST_NAMES[f].placeholder} aria-label={LIST_NAMES[f].one}
                onChange={(e) => patchItem(f, i, { value: e.target.value })} />
              <button type="button" className="iconbtn sm" aria-label={`Remove this ${LIST_NAMES[f].one}`} onClick={() => setList(f, d.lists[f].filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
          <button type="button" className="linkbtn c-add" onClick={() => setList(f, [...d.lists[f], { value: "", label: f === "custom" ? "" : (COMMON_LABELS[f][0] ?? "") }])}>+ Add {LIST_NAMES[f].one}</button>
        </fieldset>
      ))}
      <fieldset>
        <legend className="fam-field">Address</legend>
        {d.addresses.map((a, i) => (
          <div key={i} className="c-addr">
            <input className="fin" list="contact-labels-addresses" value={a.label ?? ""} placeholder="label" aria-label="address label" onChange={(e) => patchAddress(i, { label: e.target.value })} />
            <button type="button" className="iconbtn sm" aria-label="Remove this address" onClick={() => setD((x) => ({ ...x, addresses: x.addresses.filter((_, j) => j !== i) }))}>✕</button>
            <input className="fin wide" value={a.street ?? ""} placeholder="Street" aria-label="street" onChange={(e) => patchAddress(i, { street: e.target.value })} />
            <input className="fin wide" value={a.extended ?? ""} placeholder="Apt, suite, floor" aria-label="apartment or suite" onChange={(e) => patchAddress(i, { extended: e.target.value })} />
            <input className="fin" value={a.city ?? ""} placeholder="City" aria-label="city" onChange={(e) => patchAddress(i, { city: e.target.value })} />
            <input className="fin" value={a.region ?? ""} placeholder="State / region" aria-label="state or region" onChange={(e) => patchAddress(i, { region: e.target.value })} />
            <input className="fin" value={a.postal ?? ""} placeholder="Postal code" aria-label="postal code" onChange={(e) => patchAddress(i, { postal: e.target.value })} />
            <input className="fin" value={a.country ?? ""} placeholder="Country" aria-label="country" onChange={(e) => patchAddress(i, { country: e.target.value })} />
            <input className="fin wide" value={a.po_box ?? ""} placeholder="PO box" aria-label="PO box" onChange={(e) => patchAddress(i, { po_box: e.target.value })} />
          </div>
        ))}
        <button type="button" className="linkbtn c-add" onClick={() => setD((x) => ({ ...x, addresses: [...x.addresses, { label: "home" }] }))}>+ Add address</button>
      </fieldset>
      <fieldset>
        <legend className="fam-field">Dates</legend>
        {d.dates.map((x, i) => (
          <div key={i} className="c-row">
            <input className="fin" list="contact-labels-dates" value={x.label} placeholder="anniversary…" aria-label="what the date is" onChange={(e) => patchDate(i, { label: e.target.value })} />
            <input className="fin" value={x.date} placeholder="YYYY-MM-DD, YYYY-MM or YYYY" aria-label="date" onChange={(e) => patchDate(i, { date: e.target.value })} />
            <button type="button" className="iconbtn sm" aria-label="Remove this date" onClick={() => setD((y) => ({ ...y, dates: y.dates.filter((_, j) => j !== i) }))}>✕</button>
          </div>
        ))}
        <button type="button" className="linkbtn c-add" onClick={() => setD((x) => ({ ...x, dates: [...x.dates, { label: "", date: "" }] }))}>+ Add date</button>
      </fieldset>
      <fieldset>
        <legend className="fam-field">Relations</legend>
        {people && <span className="fine">Family is edited in the Family lens, the employer under Employer.</span>}
        {d.others.map((r, i) => (
          <div key={`${r.kind}|${r.with}|${i}`} className="c-rel">
            <input className="fin" list="contact-labels-relations" value={r.kind} aria-label="relation" onChange={(e) => patchOther(i, { kind: e.target.value })} />
            <span className="c-rel-who"><b>{r.title ?? r.with}</b>{r.type && <span className="fine"> · {TYPE_NAMES[r.type] ?? r.type}</span>}</span>
            <button type="button" className="iconbtn sm" aria-label={`Remove ${r.title ?? r.with}`} onClick={() => setD((x) => ({ ...x, others: x.others.filter((_, j) => j !== i) }))}>✕</button>
            <input className="fin wide" value={r.label ?? ""} placeholder="Their wording, or a title (optional)" aria-label="label" onChange={(e) => patchOther(i, { label: e.target.value })} />
          </div>
        ))}
        <div className="c-rel add">
          <input className="fin" list="contact-labels-relations" value={d.newRel.kind} placeholder="friend, manager…" aria-label="new relation" onChange={(e) => setD((x) => ({ ...x, newRel: { ...x.newRel, kind: e.target.value } }))} />
          <TopicPicker pick={d.newRel.pick} name={d.newRel.q} exclude={t.slug} placeholder="Who or what, in llacer" hint={() => "Pick a record above."}
            onChange={(pick, q) => setD((x) => ({ ...x, newRel: { ...x.newRel, pick, q } }))} />
          <button type="button" className="pill-btn" disabled={!d.newRel.kind.trim() || !d.newRel.pick} onClick={addRelation}>Add</button>
        </div>
      </fieldset>
      <fieldset>
        <legend className="fam-field">Notes</legend>
        <textarea className="fin" rows={4} value={d.summary} placeholder={`Public notes about this ${noun} (Markdown)`} aria-label="Notes" onChange={(e) => setD((x) => ({ ...x, summary: e.target.value }))} />
      </fieldset>
      {t.private_editable ? (
        <fieldset className="c-private">
          <legend className="fam-field">Private · encrypted</legend>
          {d.ids.map((x, i) => (
            <div key={i} className="c-id">
              <input className="fin" list="contact-labels-ids" value={x.kind} placeholder="passport, ssn…" aria-label="kind of ID" onChange={(e) => patchId(i, { kind: e.target.value })} />
              <input className="fin mono" value={x.value} placeholder="number" aria-label="ID number" onChange={(e) => patchId(i, { value: e.target.value })} />
              <button type="button" className="iconbtn sm" aria-label="Remove this ID" onClick={() => setD((y) => ({ ...y, ids: y.ids.filter((_, j) => j !== i) }))}>✕</button>
              <input className="fin" value={x.issued ?? ""} placeholder="Issued" aria-label="issued" onChange={(e) => patchId(i, { issued: e.target.value })} />
              <input className="fin" value={x.expires ?? ""} placeholder="Expires" aria-label="expires" onChange={(e) => patchId(i, { expires: e.target.value })} />
              <input className="fin wide" value={x.note ?? ""} placeholder="Note" aria-label="note" onChange={(e) => patchId(i, { note: e.target.value })} />
            </div>
          ))}
          <button type="button" className="linkbtn c-add" onClick={() => setD((x) => ({ ...x, ids: [...x.ids, { kind: "", value: "" }] }))}>+ Add ID number</button>
          <textarea className="fin" rows={4} value={d.notes} placeholder="Private notes (Markdown)" aria-label="Private notes" onChange={(e) => setD((x) => ({ ...x, notes: e.target.value }))} />
        </fieldset>
      ) : (
        <LockedRow unlock={unlock} action="Unlock to edit them">ID numbers and private notes are locked.</LockedRow>
      )}
      {Object.entries(COMMON_LABELS).map(([f, labels]) => labels.length > 0 && (
        <datalist key={f} id={`contact-labels-${f}`}>{labels.map((l) => <option key={l} value={l} />)}</datalist>
      ))}
      <datalist id="contact-labels-dates">{DATE_LABELS.map((l) => <option key={l} value={l} />)}</datalist>
      <datalist id="contact-labels-relations">{RELATION_KINDS.map((l) => <option key={l} value={l} />)}</datalist>
      <datalist id="contact-labels-ids">{ID_KINDS.map((l) => <option key={l} value={l} />)}</datalist>
      <div className="record-actions">
        <button type="submit" className="pill-btn" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        {error && <span className="error">{error}</span>}
      </div>
    </form>
  );
}

/** A record in llacer, searched as you type (optionally of some types), or a typed name; empty means none. */
function TopicPicker({ pick, name, exclude, types, placeholder, hint, onChange }: {
  pick: Pick | null; name: string; exclude: string; types?: string[]; placeholder: string;
  /** Shown under the box while a name is typed and nothing is picked. */
  hint(name: string): string;
  onChange(pick: Pick | null, name: string): void;
}) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  useEffect(() => {
    const term = name.trim();
    if (!term || pick) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => {
      api.explore.search(term).then((r) => live && setHits(r.hits.filter((h) => h.kind === "topic" && (!types || types.includes(h.type ?? "")) && h.id !== exclude).slice(0, 6)), () => {});
    }, 180);
    return () => { live = false; clearTimeout(t); };
  }, [name, pick, exclude, types?.join(",")]);
  return (
    <div className="c-org">
      <div className="c-row two">
        <input className="fin" value={pick ? pick.title : name} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(null, e.target.value)} />
        {(pick || name) && <button type="button" className="iconbtn sm" aria-label="Clear" onClick={() => onChange(null, "")}>✕</button>}
      </div>
      {!pick && hits.length > 0 && (
        <ul className="fam-hits" role="listbox">
          {hits.map((h) => <li key={h.id}><button type="button" onClick={() => onChange({ slug: h.id, title: h.title, type: h.type }, "")}>{h.title}{h.type && <small className="fine"> · {TYPE_NAMES[h.type] ?? h.type}</small>}</button></li>)}
        </ul>
      )}
      {!pick && name.trim() && <span className="fine">{hint(name.trim())}</span>}
    </div>
  );
}
