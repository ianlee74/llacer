// Where a Claude Code turn's time went, from its stream-json lines: how long each model request
// took, what it read from the prompt cache, and the gap before the next one (its tool calls).
// Numbers and tool names only, never what was said.
import type { TurnRound, TurnTiming } from "../shared/api.ts";

export class TurnTimer {
  private readonly start: number;
  private rounds: (TurnRound & { end?: number; begin: number })[] = [];
  private first?: number;
  private model?: string;
  private now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
    this.start = now();
  }

  /** One stream-json message from the CLI. */
  line(msg: any): void {
    if (msg?.type !== "stream_event" || msg.parent_tool_use_id) return;
    const e = msg.event;
    const at = this.now();
    const round = this.rounds.at(-1);
    if (e?.type === "message_start") {
      if (round) round.tools_ms = Math.round(at - (round.end ?? at));
      const u = e.message?.usage ?? {};
      this.model = e.message?.model ?? this.model;
      this.rounds.push({
        begin: at, model_ms: 0, tools: [],
        input: u.input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, cache_write: u.cache_creation_input_tokens ?? 0, output: 0,
      });
    } else if (round && e?.type === "content_block_start") {
      if (e.content_block?.type === "tool_use") round.tools.push(String(e.content_block.name).replace(/^mcp__llacer__/, ""));
      if (e.content_block?.type === "text") this.first ??= Math.round(at - this.start);
    } else if (round && e?.type === "message_delta") {
      round.output = e.usage?.output_tokens ?? round.output;
    } else if (round && e?.type === "message_stop") {
      round.end = at;
      round.model_ms = Math.round(at - round.begin);
    }
  }

  /** The turn's timing, or undefined when the stream had no model requests to time. */
  result(): TurnTiming | undefined {
    if (!this.rounds.length) return undefined;
    const rounds = this.rounds.map(({ begin: _b, end: _e, ...r }) => r);
    return {
      model: this.model, total_ms: Math.round(this.now() - this.start), start_ms: Math.round(this.rounds[0].begin - this.start), first_text_ms: this.first,
      model_ms: rounds.reduce((n, r) => n + r.model_ms, 0), tools_ms: rounds.reduce((n, r) => n + (r.tools_ms ?? 0), 0), rounds,
    };
  }
}

const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** One log line: "62.1s: 7 requests, model 58.0s, tools 1.2s, 14 calls, cache 310k of 330k (claude-…)". */
export function timingLine(t: TurnTiming): string {
  const sum = (f: (r: TurnRound) => number) => t.rounds.reduce((n, r) => n + f(r), 0);
  const read = sum((r) => r.cache_read);
  const k = (n: number) => `${Math.round(n / 1000)}k`;
  return `${s(t.total_ms)}: ${t.rounds.length} requests, model ${s(t.model_ms)}, tools ${s(t.tools_ms)}, ${sum((r) => r.tools.length)} calls, `
    + `cache ${k(read)} of ${k(read + sum((r) => r.cache_write + r.input))}, ${sum((r) => r.output)} tokens out${t.model ? ` (${t.model})` : ""}`;
}
