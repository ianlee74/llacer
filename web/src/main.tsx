import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Fonts are bundled (no requests to a font CDN), so the app works offline and leaks nothing.
import "@fontsource/unbounded/400.css";
import "@fontsource/unbounded/600.css";
import "@fontsource/figtree/400.css";
import "@fontsource/figtree/500.css";
import "@fontsource/figtree/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./theme.css";
import "./app.css";
import "./shell.css";
import "./journal.css";
import "./research.css";
import "./settings.css";
import { App } from "./App.tsx";
import { inDesktopApp } from "./desktop.ts";
import { SettingsWindow } from "./SettingsWindow.tsx";
import { Enroll } from "./SignIn.tsx";
import { applyTheme, readChoice } from "./theme.ts";
import { applyZoom, readLevel } from "./zoom.ts";

// In the desktop app the top bar is the window's title bar (see .desktop in shell.css).
if (inDesktopApp()) document.documentElement.classList.add("desktop");

// index.html's boot script has already applied the stored theme; this syncs theme.ts with it.
applyTheme(readChoice());
// Likewise the zoom level (and a stored value the boot script didn't know is snapped here).
applyZoom(readLevel());

/** The desktop app opens Settings in a window of its own; in a browser it's one of the app's views. */
const settingsWindow = inDesktopApp() && /^\/settings(\/|$)/.test(location.pathname);
createRoot(document.getElementById("root")!).render(<StrictMode>{location.pathname === "/enroll" ? <Enroll /> : settingsWindow ? <SettingsWindow /> : <App />}</StrictMode>);

// The app shell works offline (and says it can't reach llacer); data is never cached. See public/sw.js.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
