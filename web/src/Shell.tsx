// The window's layout, around every view (a phone has its own: phone/PhoneShell.tsx): the top bar (TopBar.tsx), then the view's tiles on a
// darker backdrop with the Assistant's pane on their right, and the time spine along the foot
// (Spine.tsx). It only places things; the styles are in shell.css.
//
// The pane sits beside the view, never over it: the view gives up the width and keeps its own
// layout (Today, Projects and Health size by container). Hidden, a slim strip takes its place.
// Maximized, it has the view's room too; the view stays mounted underneath.
import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { DEFAULT_WIDTH, MIN_WIDTH } from "./pane.ts";
import { localPoint } from "./zoom.ts";

export function Shell({ view, top, above, pane, paneWidth = DEFAULT_WIDTH, maximized, onPaneWidth, strip, spine, spineOnHover, children }: {
  /** The view's name, a class the styles use. */
  view: string;
  top: ReactNode;
  /** Between the top bar and the view: warnings. */
  above?: ReactNode;
  pane?: ReactNode;
  /** px, though never more than half the window. */
  paneWidth?: number;
  maximized?: boolean;
  /** Dragged to a new width. Without it the pane has no edge to drag. */
  onPaneWidth?(width: number): void;
  /** In the pane's place while it's hidden. */
  strip?: ReactNode;
  spine?: ReactNode;
  /** The spine stays out of sight until the pointer or the keyboard goes to the foot of the window. */
  spineOnHover?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`shell ${view}`}>
      {top}
      {above}
      <div className={`shell-body${pane ? " has-pane" : ""}${pane && maximized ? " maximized" : ""}`} style={{ "--pane-w": `${paneWidth}px` } as React.CSSProperties}>
        <div className="shell-main">
          <div className="views-body">{children}</div>
        </div>
        {pane && (
          <div className="shell-pane">
            {onPaneWidth && !maximized && <PaneEdge width={paneWidth} onWidth={onPaneWidth} />}
            {pane}
          </div>
        )}
        {!pane && strip}
      </div>
      {spine && spineOnHover ? <div className="spine-peek">{spine}</div> : spine}
    </div>
  );
}

const STEP = 24;

/** The pane's left edge: drag it, or use the arrow keys; a double-click goes back to the usual width. */
function PaneEdge({ width, onWidth }: { width: number; onWidth(width: number): void }) {
  const edge = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number; now: number } | null>(null);
  const body = () => edge.current!.closest<HTMLElement>(".shell-body")!;
  /** Half of what the view and the pane share, as shell.css has it. */
  const most = () => {
    const s = getComputedStyle(body());
    return Math.max(MIN_WIDTH, (body().clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0)) / 2);
  };
  const fit = (w: number) => Math.round(Math.min(most(), Math.max(MIN_WIDTH, w)));
  const shown = () => edge.current!.parentElement!.offsetWidth || width;

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text selection
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: localPoint(e, body()).x, width: shown(), now: shown() };
  };
  // While dragging only the style changes; the app hears about it once, at the end.
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.now = fit(d.width - (localPoint(e, body()).x - d.x));
    body().style.setProperty("--pane-w", `${d.now}px`);
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d && d.now !== d.width) onWidth(d.now);
  };
  const key = (e: KeyboardEvent) => {
    const to = e.key === "ArrowLeft" ? shown() + STEP : e.key === "ArrowRight" ? shown() - STEP : null;
    if (to === null) return;
    e.preventDefault();
    onWidth(fit(to));
  };
  return (
    <div ref={edge} className="pane-edge" role="separator" aria-orientation="vertical" aria-label="Resize the assistant" tabIndex={0}
      aria-valuenow={width} aria-valuemin={MIN_WIDTH} title="Drag to resize; double-click for the usual width"
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key} onDoubleClick={() => onWidth(DEFAULT_WIDTH)} />
  );
}
