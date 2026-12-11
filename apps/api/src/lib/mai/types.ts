import type { MaiProvider } from "@mai/shared";

/** Provider-agnostic chat message used by all adapters. */
export type MaiChatRole = "system" | "user" | "assistant" | "tool";

export type MaiToolCall = {
  id: string;
  name: string;
  /** JSON-encoded arguments string (as returned by the provider). */
  arguments: string;
};

export type MaiChatMessage = {
  role: MaiChatRole;
  content: string;
  /** Assistant message: tool calls it requested. */
  toolCalls?: MaiToolCall[];
  /** Tool role: id of the tool call this is the result for. */
  toolCallId?: string;
  /** Tool role: tool name (some providers want it for context). */
  name?: string;
};

export type MaiToolDef = {
  name: string;
  description: string;
  /** JSON schema for the arguments object. */
  parameters: Record<string, unknown>;
};

export type MaiStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; call: MaiToolCall }
  | { type: "finish"; stopReason: string | null };

/** One scripted model call in a replay scenario: tool calls to emit and/or text to say. */
export type ReplayTurn = {
  toolCalls?: { name: string; arguments: Record<string, unknown> }[];
  text?: string;
};

/**
 * A scripted conversation for the `replay` provider: the ordered list of model
 * calls for ONE user turn. The agent loop, the tools, the validation and the
 * proposals are all real; only the model's output is replayed from the file.
 */
export type ReplayScript = {
  name?: string;
  turns: ReplayTurn[];
};

/**
 * Resolved provider endpoint. For the `replay` provider `baseUrl` is empty
 * and `script` carries the scenario; `cursor` is the index of the next scripted
 * call and advances once per model call inside a user turn.
 */
export type MaiEndpoint = {
  kind: "openai-compat" | "anthropic" | "replay";
  baseUrl: string;
  model: string;
  script?: ReplayScript;
  cursor?: number;
};

export type MaiAdapterParams = {
  endpoint: MaiEndpoint;
  apiKey: string;
  messages: MaiChatMessage[];
  tools?: MaiToolDef[];
  signal?: AbortSignal;
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch;
};

/**
 * Max output tokens for one provider turn. Anthropic's API requires the field
 * (the OpenAI-compatible adapters omit it and take the provider default).
 * 8192 matches the largest tool-call payloads MAI emits and stays within the
 * output limit of current Anthropic models — the old hardcoded 4096 truncated
 * long propose_actions calls.
 */
export const MAI_MAX_OUTPUT_TOKENS = 8192;

/**
 * Fallback cap for older Anthropic models (claude-3 opus/sonnet/haiku 2024)
 * that reject `max_tokens` above 4096 with an `invalid_request_error` 400.
 * `streamAnthropic` retries once with this value when a 400 names max_tokens.
 */
export const MAI_LEGACY_MAX_OUTPUT_TOKENS = 4096;

export function adapterFor(provider: MaiProvider): "openai-compat" | "anthropic" | "replay" {
  if (provider === "anthropic") return "anthropic";
  if (provider === "replay") return "replay";
  return "openai-compat";
}

/**
 * Single source of truth for the provider-failure error shape, so paths that
 * must pre-consume the response body (e.g. the Anthropic max_tokens retry)
 * cannot drift from `assertOkResponse`.
 */
export function providerError(
  status: number,
  text: string,
  providerLabel: string,
): Error & { status?: number } {
  const err = new Error(`${providerLabel} returned ${status}: ${text.slice(0, 300)}`) as Error & {
    status?: number;
  };
  err.status = status;
  return err;
}

/** Normalize any provider failure into a MaiProviderError-shaped thrower. */
export async function assertOkResponse(res: Response, providerLabel: string): Promise<void> {
  if (res.ok) return;
  const text = await res.text().catch(() => "");
  throw providerError(res.status, text, providerLabel);
}

/**
 * Parse an SSE byte stream into `{ event, data }` frames. Handles CRLF,
 * multi-line data, and comment/heartbeat lines (": ping") transparently.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        let event = "message";
        const dataLines: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith(":")) continue; // heartbeat/comment
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) yield { event, data: dataLines.join("\n") };
      }
    }
  } finally {
    reader.releaseLock();
  }
}
