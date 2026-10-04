import YAML from "yaml";

export interface Doc<T = Record<string, any>> {
  meta: T;
  body: string;
}

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function parseDoc<T = Record<string, any>>(text: string): Doc<T> {
  const m = FENCE.exec(text.replace(/^﻿/, ""));
  if (!m) return { meta: {} as T, body: text };
  const meta = (YAML.parse(m[1], { schema: "core" }) ?? {}) as T;
  return { meta, body: text.slice(m[0].length).replace(/^\r?\n/, "") };
}

/** Drops undefined/null/empty-array values so files stay tidy. */
function prune(value: any): any {
  if (Array.isArray(value)) return value.map(prune);
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v) && v.length === 0) continue;
      out[k] = prune(v);
    }
    return out;
  }
  return value;
}

export function stringifyDoc(meta: Record<string, any>, body: string): string {
  // Dates are kept as quoted strings so YAML parsers never turn them into Date objects.
  const yaml = YAML.stringify(prune(meta), { lineWidth: 0, defaultStringType: "PLAIN", schema: "core" }).trimEnd();
  const text = body.trim();
  return `---\n${yaml}\n---\n${text ? `\n${text}\n` : ""}`;
}

/** Extracts [[target]] / [[target|label]] / [[target#heading]] wikilink targets. */
export function wikilinks(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
    out.add(m[1].trim());
  }
  return [...out];
}
