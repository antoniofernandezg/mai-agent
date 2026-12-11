import {
  assertOkResponse,
  parseSseStream,
  providerError,
  MAI_LEGACY_MAX_OUTPUT_TOKENS,
  MAI_MAX_OUTPUT_TOKENS,
  type MaiAdapterParams,
  type MaiChatMessage,
  type MaiStreamEvent,
  type MaiToolDef,
} from "./types.js";
import { NO_REDIRECT_INIT } from "./ssrf.js";

/**
 * Map internal messages to Anthropic Messages API shape: system extracted to
 * the `system` field, tool results become user tool_result blocks, assistant
 * tool calls become tool_use blocks.
 */
export function toAnthropicRequest(messages: MaiChatMessage[]): {
  system: string | undefined;
  messages: unknown[];
} {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  const out: unknown[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool") {
      out.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content }],
      });
      continue;
    }
    if (m.role === "assistant" && m.toolCalls?.length) {
      const blocks: unknown[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls) {
        let input: unknown;
        try {
          input = c.arguments ? JSON.parse(c.arguments) : {};
        } catch {
          input = {};
        }
        blocks.push({ type: "tool_use", id: c.id, name: c.name, input });
      }
      out.push({ role: "assistant", content: blocks });
      continue;
    }
    out.push({ role: m.role, content: m.content });
  }
  return { system: system || undefined, messages: out };
}

export function toAnthropicTools(tools?: MaiToolDef[]): unknown[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

export function buildAnthropicRequestBody(params: MaiAdapterParams): Record<string, unknown> {
  const { system, messages } = toAnthropicRequest(params.messages);
  const tools = toAnthropicTools(params.tools);
  return {
    model: params.endpoint.model,
    // Required by the Messages API; the shared constant keeps long tool-call
    // payloads from being truncated at the old hardcoded 4096. Models that
    // reject it are retried with 4096 by postMessages().
    max_tokens: MAI_MAX_OUTPUT_TOKENS,
    stream: true,
    ...(system ? { system } : {}),
    messages,
    ...(tools ? { tools } : {}),
  };
}

type AnthropicFrame = {
  type?: string;
  index?: number;
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
};

/**
 * POST to the Messages API with the per-turn SSRF posture (no redirects: the
 * fetch spec strips only `Authorization` cross-origin, so a 30x would forward
 * `x-api-key` to an address the guard never validated). A 400 that names
 * `max_tokens` is retried ONCE with the legacy 4096 cap: BYOK orgs can point at
 * older Anthropic models whose output cap is below MAI_MAX_OUTPUT_TOKENS.
 */
async function postMessages(
  fetchImpl: typeof fetch,
  params: MaiAdapterParams,
  body: Record<string, unknown>,
): Promise<Response> {
  const url = `${params.endpoint.baseUrl}/messages`;
  const init: RequestInit = {
    method: "POST",
    signal: params.signal,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": params.apiKey,
      "anthropic-version": "2023-06-01",
    },
    ...NO_REDIRECT_INIT,
  };
  const res = await fetchImpl(url, { ...init, body: JSON.stringify(body) });
  if (res.status !== 400) {
    await assertOkResponse(res, "Anthropic");
    return res;
  }
  // Consume the error text to classify it (assertOkResponse would too, but the
  // retry path needs it first).
  const text = await res.text().catch(() => "");
  if (!/max_tokens/i.test(text)) {
    throw providerError(400, text, "Anthropic");
  }
  const retry = await fetchImpl(url, {
    ...init,
    body: JSON.stringify({ ...body, max_tokens: MAI_LEGACY_MAX_OUTPUT_TOKENS }),
  });
  await assertOkResponse(retry, "Anthropic");
  return retry;
}

/**
 * Stream the Anthropic Messages API, yielding text deltas and complete tool
 * calls (accumulated from content_block_start + input_json_delta frames).
 */
export async function* streamAnthropic(params: MaiAdapterParams): AsyncGenerator<MaiStreamEvent> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await postMessages(fetchImpl, params, buildAnthropicRequestBody(params));
  if (!res.body) {
    throw new Error("Anthropic returned no body");
  }

  type Acc = { id: string; name: string; arguments: string };
  const open = new Map<number, Acc>();
  let stopReason: string | null = null;

  for await (const frame of parseSseStream(res.body)) {
    let parsed: AnthropicFrame;
    try {
      parsed = JSON.parse(frame.data);
    } catch {
      continue;
    }
    if (parsed.type === "content_block_start" && parsed.content_block?.type === "tool_use") {
      const idx = parsed.index ?? 0;
      open.set(idx, {
        id: parsed.content_block.id ?? "",
        name: parsed.content_block.name ?? "",
        arguments: "",
      });
      continue;
    }
    if (parsed.type === "content_block_delta") {
      if (parsed.delta?.type === "text_delta" && parsed.delta.text) {
        yield { type: "text_delta", text: parsed.delta.text };
      } else if (parsed.delta?.type === "input_json_delta" && parsed.delta.partial_json) {
        const idx = parsed.index ?? 0;
        const acc = open.get(idx);
        if (acc) acc.arguments += parsed.delta.partial_json;
      }
      continue;
    }
    if (parsed.type === "content_block_stop") {
      const idx = parsed.index ?? 0;
      const acc = open.get(idx);
      if (acc) {
        open.delete(idx);
        if (acc.id && acc.name) {
          yield { type: "tool_call", call: { id: acc.id, name: acc.name, arguments: acc.arguments } };
        }
      }
      continue;
    }
    if (parsed.type === "message_delta" && parsed.delta?.stop_reason) {
      stopReason = parsed.delta.stop_reason;
      continue;
    }
    if (parsed.type === "message_stop") break;
  }

  // Flush any tool block missing an explicit stop frame.
  for (const acc of open.values()) {
    if (acc.id && acc.name) {
      yield { type: "tool_call", call: { id: acc.id, name: acc.name, arguments: acc.arguments } };
    }
  }
  yield { type: "finish", stopReason };
}
