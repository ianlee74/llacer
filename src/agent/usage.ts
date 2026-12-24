// Token counts and estimated cost for the API engine's turns. The prices are list prices in US
// dollars per million tokens, so the estimate is a guide, not a bill: the Claude Console has
// the real numbers. A model that isn't listed gets token counts only.
import type { TurnUsage } from "../shared/api.ts";

interface Price {
  input: number;
  output: number;
  cacheRead: number;
}

/** Longest id first, so `claude-sonnet-5-5` isn't priced as `claude-sonnet-5`. */
const PRICES: [string, Price][] = ([
  ["claude-fable-5-2", { input: 8, output: 40, cacheRead: 0.2 }],
  ["claude-fable-5-1", { input: 10, output: 50, cacheRead: 0.25 }],
  ["claude-fable-5", { input: 10, output: 50, cacheRead: 1 }],
  ["claude-opus-5-6", { input: 4, output: 20, cacheRead: 0.2 }],
  ["claude-opus-5-5", { input: 4, output: 20, cacheRead: 0.2 }],
  ["claude-opus-5", { input: 5, output: 25, cacheRead: 0.5 }],
  ["claude-opus-4-8", { input: 5, output: 25, cacheRead: 0.5 }],
  ["claude-sonnet-5-6", { input: 2, output: 10, cacheRead: 0.1 }],
  ["claude-sonnet-5-5", { input: 2, output: 10, cacheRead: 0.2 }],
  ["claude-sonnet-5", { input: 2, output: 10, cacheRead: 0.2 }],
  ["claude-sonnet-4-6", { input: 3, output: 15, cacheRead: 0.3 }],
  ["claude-haiku-5-5", { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  ["claude-haiku-4-5", { input: 1, output: 5, cacheRead: 0.1 }],
] as [string, Price][]).sort((a, b) => b[0].length - a[0].length);

/** Writing the 5-minute cache costs 1.25× the input price. */
const CACHE_WRITE = 1.25;

/** Each web search, whatever the model: $10 per 1,000. Page reads cost only their tokens. */
const WEB_SEARCH_USD = 0.01;

export function priceOf(model: string): Price | undefined {
  return PRICES.find(([id]) => model === id || model.startsWith(`${id}-`))?.[1];
}

/** One model request's usage, as the API reports it (top level, or one entry of `usage.iterations`). */
export interface RequestUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  /** On `usage.iterations` entries: the model that ran that attempt. */
  model?: string | null;
  iterations?: (Omit<RequestUsage, "iterations" | "server_tool_use"> & { type?: string })[] | null;
  /** Server tool calls: only at the top level, since `iterations` entries don't count them. */
  server_tool_use?: { web_search_requests: number } | null;
}

/** Adds up a turn's model requests. */
export class UsageTally {
  private total: TurnUsage;
  private priced = true;

  constructor(model: string) {
    this.total = { model, requests: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0 };
  }

  /**
   * Adds one request. With server-side refusal fallbacks, `usage.iterations` lists each attempt
   * with its own model (each billed at that model's price); the top level is only the last one.
   */
  add(model: string, usage: RequestUsage): void {
    this.total.model = model;
    this.total.requests++;
    const searches = usage.server_tool_use?.web_search_requests ?? 0;
    if (searches > 0) {
      this.total.web_searches = (this.total.web_searches ?? 0) + searches;
      this.total.cost_usd! += searches * WEB_SEARCH_USD;
    }
    const parts = usage.iterations?.length ? usage.iterations : [usage];
    for (const part of parts) {
      const read = part.cache_read_input_tokens ?? 0, write = part.cache_creation_input_tokens ?? 0;
      this.total.input_tokens += part.input_tokens;
      this.total.output_tokens += part.output_tokens;
      this.total.cache_read_tokens += read;
      this.total.cache_write_tokens += write;
      const price = priceOf(part.model ?? model);
      if (!price) { this.priced = false; continue; }
      this.total.cost_usd! += (part.input_tokens * price.input + write * price.input * CACHE_WRITE
        + read * price.cacheRead + part.output_tokens * price.output) / 1e6;
    }
  }

  get usage(): TurnUsage {
    const { cost_usd, ...rest } = this.total;
    return this.priced ? { ...rest, cost_usd: Math.round(cost_usd! * 1e6) / 1e6 } : rest;
  }
}
