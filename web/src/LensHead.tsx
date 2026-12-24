// The header each Explore lens has at the top of its tile: a small line over its title (the years it
// shows, how much there is), and the lens's own controls on the right.
import type { ReactNode } from "react";

export function LensHead({ over, title, children }: { over?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <header className="lens-head">
      <div className="lens-title">
        <span className="eyeline">{over || "\u00a0"}</span>
        <h1>{title}</h1>
      </div>
      {children && <div className="lens-tools">{children}</div>}
    </header>
  );
}
