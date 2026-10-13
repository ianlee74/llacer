// The Logged strip on a journal draft card: what the draft will log (a ~~~logged block the agent
// writes, src/shared/logged.ts), with names, amounts and calories from the food library. On the
// latest draft each food is a chip that opens an editor below its meal: change the amount (a
// stepper and the food's units), swap it for a recent or library food (or a new one to look up),
// or remove it. Nothing is saved here: the changes go with Save, as "Logged changes:", and the
// line under the strip shows the day with the draft counted.
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api, type FoodListItem } from "./api.ts";
import {
  amountText, convertQty, loggedChanges, parseLogged, qtyText, stepQty,
  type AmountUnit, type LoggedDraft, type LoggedIntake, type LoggedPreview, type LoggedPreviewItem,
} from "../../src/shared/logged.ts";

/** A draft card listens for its strip's changes (the "Logged changes:" text to send with save). */
export interface LoggedHost {
  active: boolean;
  report(changes: string): void;
}

export const LoggedContext = createContext<LoggedHost | null>(null);

/** The amount as shown: an item in servings reads as its serving ("2 medium", not "2 servings"). */
const shown = (it: LoggedIntake, row?: LoggedPreviewItem) =>
  amountText(it.qty, it.unit ?? row?.units.find((u) => u.unit === "")?.label.replace(/\s*\(.*\)\s*$/, ""));

const MEAL_LABEL: Record<string, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack", drink: "Drink" };

/** A ~~~logged block: the strip, or the raw text folded away when it isn't a Logged block (yet, while it streams). */
export function LoggedBlock({ text }: { text: string }) {
  const draft = useMemo(() => parseLogged(text), [text]);
  if (!draft) {
    return (
      <details className="logged-raw">
        <summary>Logged</summary>
        <pre>{text}</pre>
      </details>
    );
  }
  return <LoggedStrip source={draft} />;
}

function LoggedStrip({ source }: { source: LoggedDraft }) {
  const host = useContext(LoggedContext);
  const active = !!host?.active;
  const [items, setItems] = useState<LoggedIntake[]>(source.intake);
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  const [preview, setPreview] = useState<LoggedPreview | null>(null);
  const [failed, setFailed] = useState(false);
  // Names and units by position, from the latest preview (kept while the next one loads).
  const [rows, setRows] = useState<(LoggedPreviewItem | undefined)[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const chips = useRef(new Map<number, HTMLButtonElement>());

  // Price what's kept (removed items aren't sent), a moment after the last change.
  const kept = items.map((_, k) => k).filter((k) => !removed.has(k));
  const body: LoggedDraft = { ...source, intake: kept.map((k) => items[k]) };
  const key = JSON.stringify(body);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api.health.preview(body).then((p) => {
        if (!live) return;
        setFailed(false);
        setPreview(p);
        setRows((was) => items.map((_, k) => (kept.includes(k) ? p.intake[kept.indexOf(k)] : was[k])));
        setNames((n) => ({ ...n, ...Object.fromEntries(p.intake.filter((x) => x.food && x.name).map((x) => [x.food, x.name!])) }));
      }).catch(() => live && setFailed(true));
    }, preview ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]);

  const changes = loggedChanges(source, { ...source, intake: items }, names, removed);
  useEffect(() => host?.report(changes), [changes]);

  // Closing an editor puts focus back on its chip, once the editor is gone.
  const [refocus, setRefocus] = useState<number | null>(null);
  useEffect(() => {
    if (refocus === null) return;
    chips.current.get(refocus)?.focus();
    setRefocus(null);
  }, [refocus]);
  const close = (k: number) => {
    setOpen(null);
    setRefocus(k);
  };
  const update = (k: number, next: LoggedIntake) => setItems((list) => list.map((x, j) => (j === k ? next : x)));
  const toggleRemoved = (k: number) => setRemoved((s) => {
    const next = new Set(s);
    if (!next.delete(k)) next.add(k);
    return next;
  });
  const reset = (k: number) => {
    update(k, source.intake[k]);
    setRemoved((s) => {
      const next = new Set(s);
      next.delete(k);
      return next;
    });
  };

  // Meals in the order they first appear, each with its items.
  const meals: { meal: string; ks: number[] }[] = [];
  items.forEach((it, k) => {
    const meal = it.meal ?? "";
    const m = meals.find((x) => x.meal === meal) ?? (meals.push({ meal, ks: [] }), meals[meals.length - 1]);
    m.ks.push(k);
  });
  const nameOf = (k: number) => items[k].lookup ?? names[items[k].food] ?? rows[k]?.name ?? items[k].food;
  const activity = preview?.activity ?? source.activity ?? [];
  const weight = preview?.weight?.label ?? (source.weight !== undefined ? String(source.weight) : undefined);
  const edited = changes !== "";

  return (
    <section className="logged" aria-label="Logged">
      <h3 className="logged-h">Logged</h3>
      {meals.map(({ meal, ks }) => (
        <div key={meal || "food"} className="logged-meal">
          <div className="logged-row">
            <span className="logged-label">{MEAL_LABEL[meal] ?? "Food"}</span>
            <span className="logged-chips">
              {ks.map((k) => {
                const it = items[k];
                const row = rows[k];
                const gone = removed.has(k);
                const changed = gone || JSON.stringify(it) !== JSON.stringify(source.intake[k]);
                const kcal = it.lookup ? "? kcal" : row?.kcal !== undefined ? `${row.kcal.toLocaleString("en-US")} kcal` : "";
                const flags = `${row?.estimated ? " ~" : ""}${row?.pending ? " ⧗" : ""}`;
                const words = <>
                  <b>{nameOf(k)}</b>
                  <span className="logged-amt">{shown(it, row)}</span>
                  {kcal && <span className="logged-kcal">{kcal}{flags}</span>}
                  {row?.problem && !it.lookup && <span className="logged-warn" aria-label={row.problem} title={row.problem}>⚠</span>}
                </>;
                const cls = `logged-chip${gone ? " removed" : ""}${changed ? " changed" : ""}`;
                if (!active) return <span key={k} className={cls}>{words}</span>;
                return (
                  <button key={k} type="button" className={cls} aria-expanded={open === k} aria-controls={`${meal}-${k}-edit`}
                    ref={(el) => { if (el) chips.current.set(k, el); else chips.current.delete(k); }}
                    aria-label={`${nameOf(k)}, ${shown(it, row)}${kcal ? `, ${kcal}` : ""}${gone ? ", removed" : changed ? ", changed" : ""}. Change it`}
                    onClick={() => setOpen(open === k ? null : k)}>
                    {words}
                  </button>
                );
              })}
            </span>
          </div>
          {active && open !== null && ks.includes(open) && (
            <FoodEditor key={open} id={`${meal}-${open}-edit`} item={items[open]} row={rows[open]} name={nameOf(open)}
              removed={removed.has(open)} changed={removed.has(open) || JSON.stringify(items[open]) !== JSON.stringify(source.intake[open])}
              onChange={(next) => update(open, next)} onRemove={() => toggleRemoved(open)} onReset={() => reset(open)}
              onPicked={(f) => setNames((n) => ({ ...n, [f.slug]: f.name }))} onClose={() => close(open)} />
          )}
        </div>
      ))}
      {activity.length > 0 && (
        <div className="logged-row">
          <span className="logged-label">Exercise</span>
          <span className="logged-chips">
            {activity.map((a, j) => (
              <span key={j} className="logged-chip"><b>{a.name}</b>{a.minutes !== undefined && <span className="logged-amt">{a.minutes} min</span>}{a.kcal !== undefined && <span className="logged-kcal">{a.kcal.toLocaleString("en-US")} kcal</span>}</span>
            ))}
          </span>
        </div>
      )}
      {weight && (
        <div className="logged-row">
          <span className="logged-label">Weight</span>
          <span className="logged-chips"><span className="logged-chip"><b>{weight}</b></span></span>
        </div>
      )}
      {active && (
        <p className="fine logged-line" aria-live="polite">
          {failed ? "Couldn't work out the calories just now." : preview?.line ?? "Adding it up…"}
          {edited && <> · <span className="logged-note">your changes go with Save</span></>}
        </p>
      )}
    </section>
  );
}

/** One food's editor: the amount, a swap, remove and reset. Esc or Done closes it. */
function FoodEditor({ id, item, row, name, removed, changed, onChange, onRemove, onReset, onPicked, onClose }: {
  id: string; item: LoggedIntake; row?: LoggedPreviewItem; name: string; removed: boolean; changed: boolean;
  onChange(next: LoggedIntake): void; onRemove(): void; onReset(): void; onPicked(f: FoodListItem): void; onClose(): void;
}) {
  const units: AmountUnit[] = row?.units.length ? row.units : [];
  const current = units.find((u) => u.unit.toLowerCase() === (item.unit ?? "").toLowerCase()) ?? units.find((u) => u.unit === "" && !item.unit);
  const qty = item.qty ?? 1;
  const minus = stepQty(qty, -1, item.unit);
  const amountLabel = `${name}, ${shown(item, row)}`;

  const setUnit = (unit: string) => {
    const to = units.find((u) => u.unit === unit);
    if (!to) return;
    const q = current ? convertQty(qty, current, to) : 1;
    onChange({ ...item, qty: q, unit: to.unit || undefined });
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div className="logged-edit" id={id} role="group" aria-label={`Change ${name}`} onKeyDown={keys}>
      {!removed && !item.lookup && (
        <div className="logged-amount">
          <span className="logged-sub">Amount</span>
          <button type="button" className="logged-step" aria-label={`Less ${name}`} disabled={minus >= qty}
            onClick={() => onChange({ ...item, qty: minus })}>−</button>
          <output className="logged-qty" aria-live="polite" aria-label={amountLabel}>{qtyText(qty)}</output>
          <button type="button" className="logged-step" aria-label={`More ${name}`} onClick={() => onChange({ ...item, qty: stepQty(qty, 1, item.unit) })}>+</button>
          {units.length > 0
            ? (
              <select className="logged-unit" aria-label={`Unit for ${name}`} value={current?.unit ?? ""} onChange={(e) => setUnit(e.target.value)}>
                {!current && <option value="">{item.unit ?? "servings"}</option>}
                {units.map((u) => <option key={u.unit} value={u.unit}>{u.unit ? u.label : `serving: ${u.label}`}</option>)}
              </select>
            )
            : <span className="logged-amt">{item.unit ?? (qty === 1 ? "serving" : "servings")}</span>}
        </div>
      )}
      {!removed && <Swap name={name} current={item.food} onPick={(f) => {
        onPicked(f);
        onChange({ ...item, food: f.slug, lookup: undefined, qty: 1, unit: undefined });
      }} onLookup={(q) => onChange({ ...item, food: "", lookup: q, qty: 1, unit: undefined })} />}
      <div className="logged-actions">
        <button type="button" className="btn-ghost" onClick={onRemove}>{removed ? "Put it back" : "Remove"}</button>
        {changed && <button type="button" className="btn-ghost" onClick={onReset}>Reset</button>}
        <button type="button" className="btn-primary" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}

/**
 * Swap for another food: recent foods first, the library as you type (the same search as
 * food_find), and always "Look up … as a new food" at the end of a search. A combobox: ↑/↓ move,
 * Enter picks.
 */
function Swap({ name, current, onPick, onLookup }: { name: string; current: string; onPick(f: FoodListItem): void; onLookup(q: string): void }) {
  const listId = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<FoodListItem[]>([]);
  const [at, setAt] = useState(-1);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api.health.foods(q.trim(), q.trim() ? "" : "recent").then((r) => live && setFound(r.items.filter((f) => f.slug !== current.split("@")[0]).slice(0, 8))).catch(() => live && setFound([]));
    }, q ? 200 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  const options = [...found.map((f) => ({ key: f.slug, f })), ...(q.trim() ? [{ key: "lookup", f: undefined }] : [])];
  const pick = (i: number) => {
    const o = options[i];
    if (!o) return;
    if (o.f) onPick(o.f);
    else onLookup(q.trim());
    setQ("");
    setAt(-1);
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(options.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(-1, i - 1)); }
    else if (e.key === "Enter" && at >= 0) { e.preventDefault(); pick(at); }
  };
  return (
    <div className="logged-swap">
      <label className="logged-sub" htmlFor={`${listId}-q`}>Swap for</label>
      <input id={`${listId}-q`} type="search" className="logged-search" placeholder={`Another food instead of ${name}`} value={q}
        role="combobox" aria-expanded={options.length > 0} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={at >= 0 ? `${listId}-${at}` : undefined}
        onChange={(e) => { setQ(e.target.value); setAt(-1); }} onKeyDown={keys} />
      {options.length > 0 && (
        <ul className="logged-results" id={listId} role="listbox" aria-label={q.trim() ? "Matching foods" : "Recent foods"}>
          {!q.trim() && <li className="logged-results-h" role="presentation">Recent</li>}
          {options.map((o, i) => (
            <li key={o.key} id={`${listId}-${i}`} role="option" aria-selected={i === at} className={i === at ? "at" : ""}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
              {o.f
                ? <><b>{o.f.name}</b>{o.f.brand && <span className="fine"> · {o.f.brand}</span>}<span className="fine"> · {o.f.serving}{o.f.calories !== undefined ? ` · ${o.f.calories} kcal` : ""}</span></>
                : <>Look up <b>“{q.trim()}”</b> as a new food</>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
