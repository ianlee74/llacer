// ```mermaid blocks render as diagrams. Mermaid is large, so it loads the first time a page
// has a diagram (its own chunk), with strict security (no scripts or links in diagrams).
// Diagrams redraw in the matching Mermaid theme when the resolved theme changes (theme.ts).
import { useEffect, useId, useState } from "react";
import { useResolvedTheme } from "./theme.ts";

type MermaidApi = typeof import("mermaid").default;
let loading: Promise<MermaidApi> | null = null;
let theme: string | null = null; // the last initialize; every render checks it first

function load(): Promise<MermaidApi> {
  loading ??= import("mermaid").then((m) => m.default);
  return loading;
}

export function Mermaid({ code }: { code: string }) {
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const resolved = useResolvedTheme();
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  useEffect(() => {
    let live = true;
    // The old drawing stays on screen until the new one is ready (no "Drawing…" on a theme change).
    load().then(async (mermaid) => {
      const want = resolved === "dark" ? "dark" : "default";
      if (theme !== want) {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: want, fontFamily: "Figtree, system-ui, sans-serif" });
        theme = want;
      }
      try {
        const out = await mermaid.render(id, code);
        if (live) { setSvg(out.svg); setError(""); }
      } catch (err) {
        document.getElementById(id)?.remove(); // mermaid leaves its error drawing behind
        if (live) setError((err as Error).message.split("\n")[0] || "This diagram has a mistake.");
      }
    }, () => live && setError("The diagram library didn't load."));
    return () => { live = false; };
  }, [code, id, resolved]);
  if (error) return <div className="mermaid-error"><span className="fine">Diagram: {error}</span><pre><code>{code}</code></pre></div>;
  if (!svg) return <div className="mermaid loading" aria-busy="true">Drawing…</div>;
  // Mermaid's strict mode sanitizes its SVG (DOMPurify); it only draws the user's own diagram.
  return <div className="mermaid" role="img" aria-label="Diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
}
