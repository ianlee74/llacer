import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` serves the app with hot reload and forwards the API to `llacer serve`
// (default http://127.0.0.1:4823, or LLACER_SERVER). Sign in once through the dev server
// (http://localhost:5173/signin?t=<code>) so the cookie lands on its origin.
const target = process.env.LLACER_SERVER ?? "http://127.0.0.1:4823";

/**
 * Builds sw.js (the PWA's service worker) from ./sw.js with the app shell's files: index.html,
 * the scripts loaded up front, the styles, and the icons. What only a wide window loads is listed apart
 * (src/lazyViews.ts). Fonts are cached when first used. The version changes
 * with the build, so phones pick up a new shell and drop the old one.
 */
function serviceWorker(): Plugin {
  return {
    name: "llacer-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      // The entry and what it imports up front; lazy chunks (the Mermaid diagram library) are
      // cached the first time they're used, like fonts. So are the map's border
      // shapes (.json), fetched as the map zooms in.
      const eager = new Set<string>(), desktop = new Set<string>();
      const visit = (f: string, into = eager) => {
        const c = bundle[f];
        if (!c || eager.has(f) || into.has(f)) return;
        into.add(f);
        if (c.type === "chunk") {
          c.imports.forEach((i) => visit(i, into));
          (c as any).viteMetadata?.importedCss?.forEach((css: string) => into.add(css));
        }
      };
      for (const [f, c] of Object.entries(bundle)) if (c.type === "chunk" && c.isEntry) visit(f);
      for (const [f, c] of Object.entries(bundle)) if (c.type === "chunk" && /[\\/]src[\\/](DesktopViews|SettingsParts)\.tsx$/.test(c.facadeModuleId ?? "")) visit(f, desktop);
      const built = Object.keys(bundle).filter((f) => !/\.(woff2?|map|js|json)$/.test(f) || eager.has(f));
      const icons = readdirSync(new URL("./public", import.meta.url)).filter((f) => /\.(svg|png|webmanifest)$/.test(f));
      const shell = ["/", ...built.filter((f) => f !== "index.html"), ...icons].map((f) => (f === "/" ? f : `/${f}`));
      const version = createHash("sha256").update(Object.keys(bundle).sort().join("\n")).digest("hex").slice(0, 12);
      const source = readFileSync(new URL("./sw.js", import.meta.url), "utf8")
        .replace("__LLACER_VERSION__", version)
        .replace("__LLACER_SHELL__", JSON.stringify(shell))
        .replace("__LLACER_DESKTOP__", JSON.stringify([...desktop].map((f) => `/${f}`)));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // changeOrigin: the server only answers to its own host name (DNS-rebinding check).
      "/api": { target, changeOrigin: true },
      "/signin": { target, changeOrigin: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
