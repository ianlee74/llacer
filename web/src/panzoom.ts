// Panning and zooming a drawing in a box, as the constellation and the family tree do: one
// pointer drags, two pinch, the wheel zooms where it points, and a tap (a press that barely
// moved) goes to whatever is under it. The drawing is a <g> transformed by `view`.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { localPoint } from "./zoom.ts";

export interface View { x: number; y: number; k: number }
type Point = { x: number; y: number };

export function usePanZoom(opts: { onTap(el: Element | null): void; minK?: number; maxK?: number }) {
  const { minK = 0.25, maxK = 4 } = opts;
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  /** Animate the next change (a button, fit or fly-to), not a drag. */
  const [flying, setFlying] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<{ moved: number; start?: { view: View; dist: number; mid: Point } }>({ moved: 0 });
  const tap = useRef(opts.onTap);
  tap.current = opts.onTap;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** In the box's own layout pixels, also when the app is zoomed (#142). */
  const local = (e: { clientX: number; clientY: number }): Point => localPoint(e, box.current!);
  const zoomAt = (p: Point, factor: number, from: View): View => {
    const k = Math.max(minK, Math.min(maxK, from.k * factor));
    return { k, x: p.x - ((p.x - from.x) / from.k) * k, y: p.y - ((p.y - from.y) / from.k) * k };
  };
  function startOf() {
    const ps = [...pointers.current.values()];
    const mid = ps.length > 1 ? { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 } : ps[0];
    return { view, dist: ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0, mid };
  }
  function down(e: ReactPointerEvent) {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    setFlying(false);
    gesture.current = { moved: 0, start: startOf() };
  }
  function move(e: ReactPointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, local(e));
    const s = gesture.current.start!;
    const ps = [...pointers.current.values()];
    if (ps.length > 1 && s.dist) {
      const mid = { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 };
      const z = zoomAt(s.mid, Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) / s.dist, s.view);
      setView({ ...z, x: z.x + mid.x - s.mid.x, y: z.y + mid.y - s.mid.y });
      gesture.current.moved = 99;
    } else if (ps.length === 1) {
      const dx = ps[0].x - s.mid.x, dy = ps[0].y - s.mid.y;
      gesture.current.moved = Math.max(gesture.current.moved, Math.hypot(dx, dy));
      if (gesture.current.moved > 4) setView({ ...s.view, x: s.view.x + dx, y: s.view.y + dy });
    }
  }
  function up(e: ReactPointerEvent) {
    pointers.current.delete(e.pointerId);
    const wasTap = gesture.current.moved <= 4 && pointers.current.size === 0;
    if (pointers.current.size) gesture.current.start = startOf();
    if (wasTap) tap.current(document.elementFromPoint(e.clientX, e.clientY));
  }
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setFlying(false);
      setView((v) => zoomAt(local(e), Math.exp(-e.deltaY * 0.0015), v));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  return {
    box, size, view, setView, flying, setFlying,
    handlers: { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up },
    /** Zooms about the middle of the box (the + and − buttons). */
    zoomBy(factor: number) {
      setFlying(true);
      setView((v) => zoomAt({ x: size.w / 2, y: size.h / 2 }, factor, v));
    },
    /** Fits a rectangle of the drawing into the box, no closer than `most`; `animate` false jumps. */
    fitTo(r: { x0: number; x1: number; y0: number; y1: number }, most = 1.6, animate = true) {
      if (!size.w) return;
      const k = Math.max(minK, Math.min(most, Math.min(size.w / (r.x1 - r.x0), size.h / (r.y1 - r.y0))));
      setFlying(animate);
      setView({ k, x: size.w / 2 - ((r.x0 + r.x1) / 2) * k, y: size.h / 2 - ((r.y0 + r.y1) / 2) * k });
    },
    /** Centers a point of the drawing, at zoom `k` (the current one by default); `animate` false jumps. */
    center(p: Point, k?: number, animate = true) {
      if (!size.w) return;
      setFlying(animate);
      setView((v) => { const kk = k ?? v.k; return { k: kk, x: size.w / 2 - p.x * kk, y: size.h / 2 - p.y * kk }; });
    },
  };
}
