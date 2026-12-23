// Stands in for the Anthropic SDK client in tests: `beta.messages.stream()` answers from a
// script and streams it the way the API does, so the API engine runs without a key.
// The default script, per the conversation's last message:
//   "call <tool> <json>"   asks for that tool (a tool_use turn)
//   "refuse"               declines (stop_reason: refusal)
//   a tool result          "result: <its text>" (first 200 characters)
//   anything else          "echo: <text> | messages=<n>"
import type { BetaContentBlock, BetaMessage, BetaMessageStreamParams, BetaRawMessageStreamEvent } from "@anthropic-ai/sdk/resources/beta/messages/messages";

export interface FakeReply {
  content: any[];
  stop_reason: BetaMessage["stop_reason"];
  stop_details?: any;
  model?: string;
  usage?: Partial<BetaMessage["usage"]>;
}

export const FAKE_USAGE = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 };

function lastText(params: BetaMessageStreamParams): { kind: "text" | "tool_result"; text: string } {
  const last = params.messages.at(-1)!;
  const blocks = typeof last.content === "string" ? [{ type: "text", text: last.content }] : (last.content as any[]);
  const result = blocks.find((b) => b.type === "tool_result");
  if (result) {
    const text = typeof result.content === "string" ? result.content : result.content.map((c: any) => c.text).join("");
    return { kind: "tool_result", text: (result.is_error ? "error: " : "") + text };
  }
  return { kind: "text", text: blocks.filter((b) => b.type === "text").map((b) => b.text).join("") };
}

export function defaultScript(params: BetaMessageStreamParams): FakeReply {
  const last = lastText(params);
  if (last.kind === "tool_result") return { content: [{ type: "text", text: `result: ${last.text.slice(0, 200)}` }], stop_reason: "end_turn" };
  const call = /^(?:\[voice\] )?call (\w+) ?(.*)$/s.exec(last.text);
  if (call) {
    return {
      content: [{ type: "text", text: "I'll look that up." }, { type: "tool_use", id: `toolu_${params.messages.length}`, name: call[1], input: JSON.parse(call[2] || "{}") }],
      stop_reason: "tool_use",
    };
  }
  if (last.text === "refuse") return { content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: null } };
  return { content: [{ type: "text", text: `echo: ${last.text} | messages=${params.messages.length}` }], stop_reason: "end_turn" };
}

export class FakeAnthropic {
  /** Every request, as it was sent. */
  calls: BetaMessageStreamParams[] = [];
  private script: (params: BetaMessageStreamParams) => FakeReply;

  constructor(script: (params: BetaMessageStreamParams) => FakeReply = defaultScript) {
    this.script = script;
  }

  beta = { messages: { stream: (params: BetaMessageStreamParams) => this.stream(params) } };

  private stream(params: BetaMessageStreamParams) {
    this.calls.push(structuredClone(params));
    const r = this.script(params);
    const message = {
      id: `msg_${this.calls.length}`, type: "message", role: "assistant", model: r.model ?? params.model,
      content: r.content as BetaContentBlock[], stop_reason: r.stop_reason, stop_details: r.stop_details ?? null, stop_sequence: null,
      usage: { ...FAKE_USAGE, ...r.usage },
    } as unknown as BetaMessage;
    const events: any[] = [{ type: "message_start", message: { ...message, content: [] } }];
    r.content.forEach((block, index) => {
      if (block.type === "text") {
        events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
        events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
      } else if (block.type === "server_tool_use") {
        // The block starts without its input, which follows as pieces of JSON.
        const json = JSON.stringify(block.input);
        events.push({ type: "content_block_start", index, content_block: { ...block, input: {} } });
        for (const partial_json of ["", json.slice(0, 7), json.slice(7)]) {
          events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
        }
      } else {
        events.push({ type: "content_block_start", index, content_block: block });
      }
      events.push({ type: "content_block_stop", index });
    });
    events.push({ type: "message_delta", delta: { stop_reason: r.stop_reason }, usage: { output_tokens: message.usage.output_tokens } }, { type: "message_stop" });
    return {
      async *[Symbol.asyncIterator](): AsyncIterator<BetaRawMessageStreamEvent> {
        for (const e of events) yield e;
      },
      finalMessage: async () => message,
    };
  }
}
