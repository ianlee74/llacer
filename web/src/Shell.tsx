// The window's layout, around every view: the top bar (TopBar.tsx), then the view's tiles on a
// darker backdrop, with room for a pane on their right, and the time spine along the foot
// (Spine.tsx). It only places things; the styles are in shell.css.
//
// `pane` is where the Assistant goes. It sits beside the view, never over it: the view gives up the
// width and keeps its own layout (Today, Projects and Health already size by container). The pane is
// `--pane-w` wide, so whatever fills the slot can offer a drag handle and set that on it.
import type { ReactNode } from "react";

export function Shell({ view, top, above, foot, pane, spine, children }: {
  /** The view's name, a class the styles use. */
  view: string;
  top: ReactNode;
  /** Between the top bar and the view: the ask box, on a phone. */
  above?: ReactNode;
  /** Under the view, in its column: the ask box, for views that don't place it themselves. */
  foot?: ReactNode;
  pane?: ReactNode;
  spine?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`shell ${view}`}>
      {top}
      {above}
      <div className="shell-body">
        <div className="shell-main">
          <div className="views-body">{children}</div>
          {foot}
        </div>
        {pane && <div className="shell-pane">{pane}</div>}
      </div>
      {spine}
    </div>
  );
}
