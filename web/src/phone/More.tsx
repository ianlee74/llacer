// More: the rest of what a phone has, as a list. What it hasn't is on the desktop app.
import type { ReactNode } from "react";
import type { ContextResponse } from "../api.ts";
import type { Route } from "../router.ts";
import { PhoneTop, usePhoneBar } from "./PhoneShell.tsx";

export function More({ ctx, go, vaults, onLock, onSettings, onSignOut }: {
  ctx: ContextResponse | null;
  go(r: Route): void;
  /** Which vaults are read (nothing with one). */
  vaults: ReactNode;
  onLock(): void;
  onSettings(category?: string): void;
  /** On a device signed in with a passkey. */
  onSignOut?: () => void;
}) {
  const { onSearch } = usePhoneBar();
  const local = ctx?.access.where === "local";
  const row = (label: string, onClick: () => void, note?: string) => <button type="button" onClick={onClick}><span className="pl-main"><b>{label}</b></span>{note && <small>{note}</small>}</button>;
  return (
    <>
      <PhoneTop title="More" />
      <div className="phone-tile">
        <div className="phone-list">
          {row("Search", onSearch)}
          {row("Plan and to-dos", () => go({ view: "today", show: "todos" }))}
          {row("Projects", () => go({ view: "projects" }))}
          {vaults && <div className="pl-vaults"><b>Vaults to read</b>{vaults}</div>}
          {ctx && ctx.private_tier !== "not set up" && row(ctx.private_tier === "unlocked" ? "Lock private data" : "Unlock private data…", onLock)}
          {row("Settings", () => onSettings(), "Theme, reminders, voice, lock")}
          {ctx?.update && local && row(`Update to ${ctx.update}…`, () => onSettings("about"))}
          {onSignOut && row("Sign out", onSignOut, ctx?.access.where === "remote" ? ctx.access.passkey : undefined)}
        </div>
        {ctx?.update && !local && <p className="fine">llacer {ctx.update} is out. Update it on the PC it runs on.</p>}
        <p className="fine">{local ? "In a wider window" : "On the desktop app"}: Research, the rest of Explore, Health's plan and foods, writing project pages, and all the settings.</p>
      </div>
    </>
  );
}
