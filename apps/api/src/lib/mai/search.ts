import type { MaiProvider } from "@mai/shared";
import type { MaiEndpoint, MaiToolDef } from "./types.js";
import { assertOkResponse } from "./types.js";
import { NO_REDIRECT_INIT } from "./ssrf.js";

/** Tool declared ONLY for providers with built-in web search (see providers.ts). */
export const SEARCH_TOOL_DEF: MaiToolDef = {
  name: "search_maintenance_specs",
  description:
    "Search the public web for OEM maintenance specs for a vehicle: service intervals, fluid capacities, torque values, part numbers. Use it after identifying the vehicle, before proposing part replacement cycles.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Focused search query, e.g. '2018 Ford F-150 5.0L serpentine belt replacement interval owner manual schedule'.",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
};

export type MaiSearchResult = {
  query: string;
  summary: string;
  sources: Array<{ title: string; url: string }>;
};

export const SEARCH_TIMEOUT_MS = 30_000;
const MAX_SUMMARY_CHARS = 4000;
const MAX_SOURCES = 8;

/** Cap summary/sources so the persisted tool result stays compact. */
export function compactSearchResult(result: MaiSearchResult): MaiSearchResult {
  return {
    query: result.query,
    summary: result.summary.slice(0, MAX_SUMMARY_CHARS),
    sources: result.sources
      .filter((s) => s.url)
      .slice(0, MAX_SOURCES)
      .map((s) => ({ title: s.title.slice(0, 120), url: s.url.slice(0, 300) })),
  };
}

/**
 * Run one search using the provider's built-in web-search feature. Never
 * streams to the user: the result is returned as a tool result for the model
 * to synthesize. DeepSeek/Custom never reach this (tool not declared), but the
 * guard keeps a confused model from hanging the turn.
 */
export async function searchMaintenanceSpecs(opts: {
  provider: MaiProvider;
  endpoint: MaiEndpoint;
  apiKey: string;
  query: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<MaiSearchResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", onAbort);
  const signal = controller.signal;
  const instruction =
    `Research this vehicle-maintenance question and answer concisely with the OEM figure where available: ${opts.query}`;
  try {
    let result: MaiSearchResult;
    if (opts.provider === "openai") {
      result = await searchViaOpenAIResponses({ ...opts, fetchImpl, signal, instruction });
    } else if (opts.provider === "anthropic") {
      result = await searchViaAnthropic({ ...opts, fetchImpl, signal, instruction });
    } else if (opts.provider === "alibaba") {
      result = await searchViaAlibaba({ ...opts, fetchImpl, signal, instruction });
    } else {
      return { query: opts.query, summary: "Web search is not available for this provider.", sources: [] };
    }
    return compactSearchResult(result);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

type SearchExecOpts = {
  endpoint: MaiEndpoint;
  apiKey: string;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  instruction: string;
  query: string;
};

// --- OpenAI: Responses API with the web_search tool (search-only usage) ------

type OpenAiResponsesPayload = {
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
      annotations?: Array<{ type?: string; url?: string; title?: string }>;
    }>;
  }>;
};

export async function searchViaOpenAIResponses(
  opts: SearchExecOpts,
): Promise<MaiSearchResult> {
  const res = await opts.fetchImpl(`${opts.endpoint.baseUrl}/responses`, {
    method: "POST",
    signal: opts.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      model: opts.endpoint.model,
      input: opts.instruction,
      tools: [{ type: "web_search" }],
      max_output_tokens: 2000,
    }),
    ...NO_REDIRECT_INIT, // see ssrf.ts: a 30x would carry the key to an unvalidated host
  });
  await assertOkResponse(res, "OpenAI Responses");
  const data = (await res.json()) as OpenAiResponsesPayload;

  const texts: string[] = [];
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  for (const item of data.output ?? []) {
    for (const block of item.content ?? []) {
      if (block.text) texts.push(block.text);
      for (const ann of block.annotations ?? []) {
        if (ann.type === "url_citation" && ann.url && !seen.has(ann.url)) {
          seen.add(ann.url);
          sources.push({ title: ann.title ?? ann.url, url: ann.url });
        }
      }
    }
  }
  if (texts.length === 0) {
    throw new Error("OpenAI Responses returned no message output");
  }
  return { query: opts.query, summary: texts.join("\n\n"), sources };
}

// --- Anthropic: Messages API with the web_search server tool -----------------

type AnthropicSearchPayload = {
  content?: Array<{
    type?: string;
    text?: string;
    content?: Array<{ type?: string; url?: string; title?: string }>;
  }>;
};

export async function searchViaAnthropic(opts: SearchExecOpts): Promise<MaiSearchResult> {
  const res = await opts.fetchImpl(`${opts.endpoint.baseUrl}/messages`, {
    method: "POST",
    signal: opts.signal,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": opts.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: opts.endpoint.model,
      max_tokens: 2000,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }],
      messages: [{ role: "user", content: opts.instruction }],
    }),
    ...NO_REDIRECT_INIT, // see ssrf.ts: a 30x would carry x-api-key cross-origin
  });
  await assertOkResponse(res, "Anthropic");
  const data = (await res.json()) as AnthropicSearchPayload;

  const texts: string[] = [];
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  for (const block of data.content ?? []) {
    if (block.type === "text" && block.text) texts.push(block.text);
    if (block.type === "web_search_tool_result") {
      for (const r of block.content ?? []) {
        if (r.type === "web_search_result" && r.url && !seen.has(r.url)) {
          seen.add(r.url);
          sources.push({ title: r.title ?? r.url, url: r.url });
        }
      }
    }
  }
  if (texts.length === 0) {
    throw new Error("Anthropic returned no text output for the search");
  }
  return { query: opts.query, summary: texts.join("\n\n"), sources };
}

// --- Alibaba (DashScope): chat/completions with the enable_search extension --

type AlibabaChatPayload = {
  choices?: Array<{ message?: { content?: string } }>;
};

export async function searchViaAlibaba(opts: SearchExecOpts): Promise<MaiSearchResult> {
  const res = await opts.fetchImpl(`${opts.endpoint.baseUrl}/chat/completions`, {
    method: "POST",
    signal: opts.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      model: opts.endpoint.model,
      messages: [{ role: "user", content: opts.instruction }],
      enable_search: true,
    }),
    ...NO_REDIRECT_INIT, // see ssrf.ts: a 30x would carry the key to an unvalidated host
  });
  await assertOkResponse(res, "Alibaba");
  const data = (await res.json()) as AlibabaChatPayload;
  const summary = data.choices?.[0]?.message?.content;
  if (!summary) {
    throw new Error("Alibaba returned no completion content");
  }
  return { query: opts.query, summary, sources: [] };
}
