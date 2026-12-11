import {
  assertOkResponse,
  parseSseStream,
  type MaiAdapterParams,
  type MaiChatMessage,
  type MaiStreamEvent,
  type MaiToolDef,
} from "./types.js";
import { NO_REDIRECT_INIT } from "./ssrf.js";

/** Map internal messages to OpenAI chat/completions shape (also DeepSeek/Alibaba/Custom). */
export function toOpenAIMessages(messages: MaiChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === "tool") {
      return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content };
    }
    if (m.role === "assistant" && m.toolCalls?.length) {
      return {
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.arguments },
        })),
      };
    }
    return { role: m.role, content: m.content };
  });
}

export function toOpenAITools(tools?: MaiToolDef[]): unknown[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

export function buildOpenAIRequestBody(params: MaiAdapterParams): Record<string, unknown> {
  return {
    model: params.endpoint.model,
    messages: toOpenAIMessages(params.messages),
    stream: true,
    ...(toOpenAITools(params.tools) ? { tools: toOpenAITools(params.tools) } : {}),
  };
}

type OpenAiChunkChoice = {
  delta?: {
    content?: string | null;
    tool_calls?: Array<{
      index?: number;
      id?: string;
      function?: { name?: string; arguments?: string };
    }>;
  };
  finish_reason?: string | null;
};

/**
 * Stream a chat/completions request, yielding text deltas and complete tool
 * calls. Works for OpenAI (Phase 2: no search), DeepSeek, Alibaba, Custom.
 */
export async function* streamOpenAICompat(params: MaiAdapterParams): AsyncGenerator<MaiStreamEvent> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await fetchImpl(`${params.endpoint.baseUrl}/chat/completions`, {
    method: "POST",
    signal: params.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(buildOpenAIRequestBody(params)),
    // No redirects: the per-turn SSRF guard validated THIS URL only, and a 30x
    // would forward the Authorization key to an unvalidated address.
    ...NO_REDIRECT_INIT,
  });
  await assertOkResponse(res, "OpenAI-compatible provider");
  if (!res.body) {
    throw new Error("OpenAI-compatible provider returned no body");
  }

  // Accumulate tool calls by index until the stream ends.
  const pending = new Map<number, { id: string; name: string; arguments: string }>();
  let stopReason: string | null = null;

  for await (const frame of parseSseStream(res.body)) {
    if (frame.data === "[DONE]") break;
    let parsed: { choices?: OpenAiChunkChoice[] };
    try {
      parsed = JSON.parse(frame.data);
    } catch {
      continue; // ignore keepalives / non-JSON frames
    }
    const choice = parsed.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta;
    if (typeof delta?.content === "string" && delta.content) {
      yield { type: "text_delta", text: delta.content };
    }
    for (const tc of delta?.tool_calls ?? []) {
      const idx = tc.index ?? 0;
      const acc = pending.get(idx) ?? { id: "", name: "", arguments: "" };
      if (tc.id) acc.id = tc.id;
      if (tc.function?.name) acc.name = acc.name + tc.function.name;
      if (tc.function?.arguments) acc.arguments += tc.function.arguments;
      pending.set(idx, acc);
    }
    if (choice.finish_reason) stopReason = choice.finish_reason;
  }

  for (const call of pending.values()) {
    if (call.id && call.name) {
      yield { type: "tool_call", call: { id: call.id, name: call.name, arguments: call.arguments } };
    }
  }
  yield { type: "finish", stopReason };
}
