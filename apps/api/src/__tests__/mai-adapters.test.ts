import { describe, expect, it, vi } from "vitest";
import { buildOpenAIRequestBody, streamOpenAICompat, toOpenAIMessages } from "../lib/mai/openai-compat.js";
import {
  buildAnthropicRequestBody,
  streamAnthropic,
  toAnthropicRequest,
} from "../lib/mai/anthropic.js";
import {
  MAI_LEGACY_MAX_OUTPUT_TOKENS,
  MAI_MAX_OUTPUT_TOKENS,
  type MaiAdapterParams,
  type MaiChatMessage,
} from "../lib/mai/types.js";

const ENDPOINT = { kind: "openai-compat" as const, baseUrl: "https://api.example.com/v1", model: "test-model" };

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function mockFetch(res: Response) {
  return vi.fn(async () => res) as unknown as typeof fetch;
}

const SAMPLE_MESSAGES: MaiChatMessage[] = [
  { role: "system", content: "You are MAI." },
  { role: "user", content: "My truck battery dies overnight." },
  { role: "assistant", content: "Check the parasitic draw." },
];

describe("openai-compat adapter", () => {
  it("maps internal messages to chat/completions shape", () => {
    const messages: MaiChatMessage[] = [
      ...SAMPLE_MESSAGES,
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "call_1", name: "get_vehicle", arguments: '{"vehicleId":"v1"}' }],
      },
      { role: "tool", content: '{"name":"Truck"}', toolCallId: "call_1", name: "get_vehicle" },
    ];
    const out = toOpenAIMessages(messages) as Array<Record<string, any>>;
    expect(out[0]).toEqual({ role: "system", content: "You are MAI." });
    expect(out[3]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "get_vehicle", arguments: '{"vehicleId":"v1"}' } }],
    });
    expect(out[4]).toEqual({ role: "tool", tool_call_id: "call_1", content: '{"name":"Truck"}' });
  });

  it("builds a streaming request body with tools", () => {
    const body = buildOpenAIRequestBody({
      endpoint: ENDPOINT,
      apiKey: "k",
      messages: SAMPLE_MESSAGES,
      tools: [{ name: "list_vehicles", description: "List fleet", parameters: { type: "object" } }],
      signal: undefined,
      fetchImpl: fetch,
    });
    expect(body.model).toBe("test-model");
    expect(body.stream).toBe(true);
    expect(body.tools).toEqual([
      { type: "function", function: { name: "list_vehicles", description: "List fleet", parameters: { type: "object" } } },
    ]);
  });

  it("streams text deltas and finishes", async () => {
    const fetchImpl = mockFetch(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const events = [];
    for await (const ev of streamOpenAICompat({ endpoint: ENDPOINT, apiKey: "k", messages: SAMPLE_MESSAGES, fetchImpl })) {
      events.push(ev);
    }
    expect(events).toEqual([
      { type: "text_delta", text: "Hel" },
      { type: "text_delta", text: "lo" },
      { type: "finish", stopReason: "stop" },
    ]);
  });

  it("accumulates streamed tool calls and sends auth header", async () => {
    const res = sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"get_veh"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"icle","arguments":"{\\"veh"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"icleId\\":\\"v1\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const fetchImpl = vi.fn(async () => res) as unknown as typeof fetch;
    const events = [];
    for await (const ev of streamOpenAICompat({ endpoint: ENDPOINT, apiKey: "sekrit", messages: SAMPLE_MESSAGES, fetchImpl })) {
      events.push(ev);
    }
    expect(events).toEqual([
      { type: "tool_call", call: { id: "call_9", name: "get_vehicle", arguments: '{"vehicleId":"v1"}' } },
      { type: "finish", stopReason: "tool_calls" },
    ]);
    expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe("https://api.example.com/v1/chat/completions");
  });

  it("survives comment/heartbeat frames and malformed data", async () => {
    const fetchImpl = mockFetch(
      sseResponse([
        ": ping\n\n",
        "data: not-json\n\n",
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const events = [];
    for await (const ev of streamOpenAICompat({ endpoint: ENDPOINT, apiKey: "k", messages: SAMPLE_MESSAGES, fetchImpl })) {
      events.push(ev);
    }
    expect(events).toEqual([
      { type: "text_delta", text: "ok" },
      { type: "finish", stopReason: null },
    ]);
  });
});

const ANTHROPIC_ENDPOINT = { kind: "anthropic" as const, baseUrl: "https://api.anthropic.com/v1", model: "claude-test" };

describe("anthropic adapter", () => {
  it("extracts system and maps tool blocks", () => {
    const messages: MaiChatMessage[] = [
      { role: "system", content: "sys1" },
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: "Let me check.",
        toolCalls: [{ id: "tu_1", name: "get_vehicle", arguments: '{"vehicleId":"v1"}' }],
      },
      { role: "tool", content: "result-json", toolCallId: "tu_1", name: "get_vehicle" },
    ];
    const { system, messages: mapped } = toAnthropicRequest(messages) as { system: string; messages: Array<any> };
    expect(system).toBe("sys1");
    expect(mapped).toHaveLength(3);
    expect(mapped[1]).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "Let me check." },
        { type: "tool_use", id: "tu_1", name: "get_vehicle", input: { vehicleId: "v1" } },
      ],
    });
    expect(mapped[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tu_1", content: "result-json" }],
    });
  });

  it("tolerates invalid tool arguments JSON", () => {
    const { messages } = toAnthropicRequest([
      { role: "assistant", content: "", toolCalls: [{ id: "tu_2", name: "x", arguments: "{oops" }] },
    ]) as { messages: Array<any> };
    expect((messages[0].content[0] as any).input).toEqual({});
  });

  it("builds a request body with system + tools", () => {
    const body = buildAnthropicRequestBody({
      endpoint: ANTHROPIC_ENDPOINT,
      apiKey: "k",
      messages: SAMPLE_MESSAGES,
      tools: [{ name: "t", description: "d", parameters: { type: "object" } }],
      signal: undefined,
      fetchImpl: fetch,
    });
    expect(body.system).toBe("You are MAI.");
    expect(body.model).toBe("claude-test");
    expect(body.tools).toEqual([{ name: "t", description: "d", input_schema: { type: "object" } }]);
  });

  it("streams text deltas and accumulates tool_use blocks", async () => {
    const frames = [
      'event: message_start\ndata: {"type":"message_start"}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi "}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"there"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_7","name":"list_vehicles"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"limit\\""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":":5}"}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ];
    const fetchImpl = mockFetch(sseResponse(frames));
    const events = [];
    for await (const ev of streamAnthropic({ endpoint: ANTHROPIC_ENDPOINT, apiKey: "k", messages: SAMPLE_MESSAGES, fetchImpl })) {
      events.push(ev);
    }
    expect(events).toEqual([
      { type: "text_delta", text: "Hi " },
      { type: "text_delta", text: "there" },
      { type: "tool_call", call: { id: "tu_7", name: "list_vehicles", arguments: '{"limit":5}' } },
      { type: "finish", stopReason: "tool_use" },
    ]);
  });

  it("sends anthropic auth headers", async () => {
    const res = sseResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n']);
    const fetchImpl = vi.fn(async () => res) as unknown as typeof fetch;
    for await (const _ev of streamAnthropic({ endpoint: ANTHROPIC_ENDPOINT, apiKey: "sk-ant", messages: SAMPLE_MESSAGES, fetchImpl })) {
      void _ev;
    }
    const call = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit;
    const headers = call.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-ant");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("retries once with the legacy 4096 cap when a 400 names max_tokens", async () => {
    const bodies: Array<Record<string, any>> = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "max_tokens: 8192 > 4096, which is the maximum allowed number of output tokens",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return sseResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    }) as unknown as typeof fetch;

    const events = [];
    for await (const ev of streamAnthropic({ endpoint: ANTHROPIC_ENDPOINT, apiKey: "k", messages: SAMPLE_MESSAGES, fetchImpl })) {
      events.push(ev);
    }
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.max_tokens).toBe(MAI_MAX_OUTPUT_TOKENS);
    expect(bodies[1]?.max_tokens).toBe(MAI_LEGACY_MAX_OUTPUT_TOKENS);
    expect(events).toEqual([
      { type: "text_delta", text: "ok" },
      { type: "finish", stopReason: null },
    ]);
  });

  it("does not retry a 400 unrelated to max_tokens", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: "credit balance too low" } }), { status: 400 }),
    ) as unknown as typeof fetch;
    await expect(async () => {
      for await (const _ev of streamAnthropic({ endpoint: ANTHROPIC_ENDPOINT, apiKey: "k", messages: SAMPLE_MESSAGES, fetchImpl })) {
        void _ev;
      }
    }).rejects.toMatchObject({ status: 400, message: expect.stringContaining("credit balance too low") });
    expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });
});

function makeParams(over: Partial<MaiAdapterParams> & { fetchImpl: typeof fetch }): MaiAdapterParams {
  return {
    endpoint: ENDPOINT,
    apiKey: "k",
    messages: SAMPLE_MESSAGES,
    ...over,
  } as MaiAdapterParams;
}

describe("adapter error mapping", () => {
  it("propagates non-2xx status as an error with status", async () => {
    const fetchImpl = mockFetch(new Response('{"error":"nope"}', { status: 401 }));
    await expect(async () => {
      for await (const _ev of streamOpenAICompat(makeParams({ fetchImpl }))) {
        void _ev;
      }
    }).rejects.toMatchObject({ status: 401 });
  });
});

// The per-turn SSRF guard validates the configured base URL only, so the fetches
// themselves must not follow a 30x to an unvalidated address — and must not
// forward the key there (the fetch spec strips only `Authorization` cross-origin,
// never Anthropic's `x-api-key`). See NO_REDIRECT_INIT in lib/mai/ssrf.ts.
describe("provider fetches refuse redirects", () => {
  it("openai-compat sends redirect: error", async () => {
    const fetchImpl = mockFetch(sseResponse(["data: [DONE]\n\n"]));
    for await (const _ev of streamOpenAICompat(makeParams({ fetchImpl }))) {
      void _ev;
    }
    const init = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit;
    expect(init.redirect).toBe("error");
  });

  it("anthropic sends redirect: error", async () => {
    const fetchImpl = mockFetch(sseResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n']));
    for await (const _ev of streamAnthropic({
      endpoint: ANTHROPIC_ENDPOINT,
      apiKey: "sk-ant",
      messages: SAMPLE_MESSAGES,
      fetchImpl,
    })) {
      void _ev;
    }
    const init = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit;
    expect(init.redirect).toBe("error");
  });
});
