// The desktop app's Settings window (desktop/src/main.ts opens it): Settings by itself, without the
// app around it, so it brings no second set of chats, views or voice. The main window follows what's
// changed here: what the browser keeps through the `storage` event, the rest through sync.ts.
import { useCallback, useEffect, useState } from "react";
import { api, NotSignedIn, type ContextResponse } from "./api.ts";
import { usePageCommands } from "./desktop.ts";
import { useKeepUnlocked } from "./hooks.ts";
import { usePane } from "./pane.ts";
import { usePush } from "./push.ts";
import { formatRoute, parseRoute } from "./router.ts";
import { Settings } from "./Settings.tsx";
import { SignIn } from "./SignIn.tsx";
import { useOthers } from "./sync.ts";
import { useVoiceSettings } from "./voiceSetup.ts";
import { useZoomInput, zoomBy } from "./zoom.ts";

const categoryHere = () => { const r = parseRoute(location.pathname); return r.view === "settings" ? r.category : undefined; };

export function SettingsWindow() {
  const [ctx, setCtx] = useState<ContextResponse | null>(null);
  const [signedIn, setSignedIn] = useState(true);
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState("");
  const [category, setCategory] = useState(categoryHere);
  const [pane, setPane] = usePane();
  const notifications = usePush(setNotice, !!ctx);
  const refresh = useCallback(() => {
    api.context().then((c) => { setCtx(c); setSignedIn(true); setOffline(false); }, (err) => { if (err instanceof NotSignedIn) setSignedIn(false); else setOffline(true); });
  }, []);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5_000);
    return () => clearInterval(t);
  }, [refresh]);
  useOthers((what) => { if (what === "context") refresh(); });
  useVoiceSettings(!!ctx && signedIn);
  useKeepUnlocked(ctx?.private_tier === "unlocked");
  useZoomInput();
  const go = useCallback((id: string | undefined) => {
    history.replaceState(null, "", formatRoute({ view: "settings", category: id }));
    setCategory(id);
  }, []);
  usePageCommands((c) => {
    if (c.startsWith("settings:")) go(c.slice("settings:".length));
    else if (c !== "new-chat") zoomBy(c === "zoom-in" ? 1 : c === "zoom-out" ? -1 : 0);
  });
  if (!signedIn) return <SignIn />;
  return (
    <Settings inWindow ctx={ctx} category={category} onCategory={go} onClose={() => window.close()} onChanged={refresh}
      notifications={notifications} paneWidth={pane.width} setPaneWidth={(width) => setPane({ width })}
      signOut={() => void api.signOut().catch(() => {}).finally(() => setSignedIn(false))}
      banner={offline ? <div className="banner off" role="alert">⚠ Can't reach llacer. It may be restarting.</div>
        : notice && <div className="banner err" role="alert">{notice} <button type="button" className="linkbtn" onClick={() => setNotice("")}>Dismiss</button></div>} />
  );
}
