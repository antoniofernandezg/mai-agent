import { afterEach, describe, expect, it, vi } from "vitest";
import type { MaiProvider } from "@mai/shared";
import {
  SEARCH_TOOL_DEF,
  compactSearchResult,
  searchMaintenanceSpecs,
  searchViaAlibaba,
  searchViaAnthropic,
  searchViaOpenAIResponses,
} from "../lib/mai/search.js";
import { toolsForEndpoint } from "../lib/mai/tools.js";
import { buildSystemPrompt } from "../lib/mai/prompt.js";

const endpoint = { kind: "openai-compat" as const, baseUrl: "https://x.example/v1", model: "test-model" };

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

/** Clear all app-side search env keys so capability gating is deterministic. */
function stubNoAppSearch(): void {
  vi.stubEnv("TAVILY_API_KEY", "");
  vi.stubEnv("BRAVE_API_KEY", "");
  vi.stubEnv("SERPAPI_API_KEY", "");
  vi.stubEnv("MAI_SEARCH_PROVIDER", "");
}

describe("toolsForEndpoint capability gating", () => {
  const capable: MaiProvider[] = ["openai", "anthropic", "alibaba"];
  const incapable: MaiProvider[] = ["deepseek", "custom"];

  for (const p of capable) {
    it(`declares search_maintenance_specs for ${p}`, () => {
      const names = toolsForEndpoint(p).map((t) => t.name);
      expect(names).toContain("search_maintenance_specs");
      expect(names).toContain("propose_actions");
    });
  }

  for (const p of incapable) {
    it(`never declares search_maintenance_specs for ${p} (no app-side keys)`, () => {
      stubNoAppSearch();
      const names = toolsForEndpoint(p).map((t) => t.name);
      expect(names).not.toContain("search_maintenance_specs");
      expect(names).toContain("propose_actions");
    });
  }

  it("declares the standard read tools for every provider", () => {
    for (const p of ["openai", "anthropic", "alibaba", "deepseek", "custom"] as MaiProvider[]) {
      const names = toolsForEndpoint(p).map((t) => t.name);
      for (const base of ["list_vehicles", "get_vehicle", "get_vehicle_parts", "get_vehicle_alerts", "get_reminders"]) {
        expect(names).toContain(base);
      }
    }
  });

  it("search tool requires a query", () => {
    expect(SEARCH_TOOL_DEF.parameters.required).toEqual(["query"]);
  });
});

describe("app-side search gating (Option C)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("custom providers gain the search tool when an app-side key is configured", () => {
    stubNoAppSearch();
    vi.stubEnv("TAVILY_API_KEY", "tvly-test");
    expect(toolsForEndpoint("custom").map((t) => t.name)).toContain("search_maintenance_specs");
  });

  it("deepseek gains the search tool via the duckduckgo opt-in", () => {
    stubNoAppSearch();
    vi.stubEnv("MAI_SEARCH_PROVIDER", "duckduckgo");
    expect(toolsForEndpoint("deepseek").map((t) => t.name)).toContain("search_maintenance_specs");
  });
});

describe("search result compaction", () => {
  it("caps summary length and source count", () => {
    const out = compactSearchResult({
      query: "q",
      summary: "x".repeat(10_000),
      sources: Array.from({ length: 20 }, (_, i) => ({ title: `t${i}`, url: `https://s/${i}` })),
    });
    expect(out.summary.length).toBeLessThanOrEqual(4000);
    expect(out.sources).toHaveLength(8);
  });

  it("drops sources without a url", () => {
    const out = compactSearchResult({
      query: "q",
      summary: "ok",
      sources: [{ title: "bad", url: "" }, { title: "good", url: "https://ok" }],
    });
    expect(out.sources).toEqual([{ title: "good", url: "https://ok" }]);
  });
});

describe("OpenAI Responses extraction", () => {
  it("joins output_text blocks and collects url_citation annotations", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        output: [
          { type: "web_search_call", content: [] },
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "GM specifies 97,500 miles.",
                annotations: [
                  { type: "url_citation", url: "https://gm.com/manual", title: "Owner Manual" },
                  { type: "url_citation", url: "https://gm.com/manual", title: "Owner Manual" },
                ],
              },
              { type: "output_text", text: " Belts are inspected at every oil change.", annotations: [] },
            ],
          },
        ],
      })) as typeof fetch;

    const result = await searchViaOpenAIResponses({
      endpoint,
      apiKey: "k",
      fetchImpl,
      signal: new AbortController().signal,
      instruction: "i",
      query: "pickup belt interval",
    });
    expect(result.summary).toBe(
      "GM specifies 97,500 miles.\n\n Belts are inspected at every oil change.",
    );
    expect(result.sources).toEqual([{ title: "Owner Manual", url: "https://gm.com/manual" }]);
  });

  it("throws when the response has no message output", async () => {
    const fetchImpl = (async () => jsonResponse({ output: [{ type: "web_search_call" }] })) as typeof fetch;
    await expect(
      searchViaOpenAIResponses({
        endpoint,
        apiKey: "k",
        fetchImpl,
        signal: new AbortController().signal,
        instruction: "i",
        query: "q",
      }),
    ).rejects.toThrow(/no message output/);
  });
});

describe("Anthropic extraction", () => {
  it("collects web_search_result urls and final text", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        content: [
          {
            type: "web_search_tool_result",
            tool_use_id: "tu_1",
            content: [
              { type: "web_search_result", url: "https://a/man", title: "GM Manual" },
              { type: "web_search_result", url: "https://b/forum", title: "Forum" },
            ],
          },
          { type: "text", text: "Replace at 97,500 miles." },
        ],
      })) as typeof fetch;

    const result = await searchViaAnthropic({
      endpoint: { ...endpoint, kind: "anthropic" },
      apiKey: "k",
      fetchImpl,
      signal: new AbortController().signal,
      instruction: "i",
      query: "q",
    });
    expect(result.summary).toBe("Replace at 97,500 miles.");
    expect(result.sources).toHaveLength(2);
  });

  it("throws when there is no text block", async () => {
    const fetchImpl = (async () => jsonResponse({ content: [{ type: "server_tool_use" }] })) as typeof fetch;
    await expect(
      searchViaAnthropic({
        endpoint: { ...endpoint, kind: "anthropic" },
        apiKey: "k",
        fetchImpl,
        signal: new AbortController().signal,
        instruction: "i",
        query: "q",
      }),
    ).rejects.toThrow(/no text output/);
  });
});

describe("Alibaba extraction", () => {
  it("returns the completion content and no sources", async () => {
    let body: Record<string, unknown> | undefined;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse({ choices: [{ message: { content: "Cada 100 000 km." } }] });
    }) as typeof fetch;

    const result = await searchViaAlibaba({
      endpoint,
      apiKey: "k",
      fetchImpl,
      signal: new AbortController().signal,
      instruction: "i",
      query: "bujías",
    });
    expect(result.summary).toBe("Cada 100 000 km.");
    expect(result.sources).toEqual([]);
    expect(body?.enable_search).toBe(true);
  });

  it("throws when choices are missing", async () => {
    const fetchImpl = (async () => jsonResponse({ choices: [] })) as typeof fetch;
    await expect(
      searchViaAlibaba({
        endpoint,
        apiKey: "k",
        fetchImpl,
        signal: new AbortController().signal,
        instruction: "i",
        query: "q",
      }),
    ).rejects.toThrow(/no completion content/);
  });
});

describe("searchMaintenanceSpecs dispatch", () => {
  it("returns a graceful unavailable result for providers without search", async () => {
    const result = await searchMaintenanceSpecs({
      provider: "deepseek",
      endpoint,
      apiKey: "k",
      query: "q",
    });
    expect(result.summary).toMatch(/not available/i);
    expect(result.sources).toEqual([]);
  });

  it("uses the Responses API path for openai and compacts the result", async () => {
    let url = "";
    const fetchImpl = (async (u: unknown) => {
      url = String(u);
      return jsonResponse({
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "s".repeat(5000),
                annotations: [{ type: "url_citation", url: "https://a", title: "A" }],
              },
            ],
          },
        ],
      });
    }) as typeof fetch;

    const result = await searchMaintenanceSpecs({
      provider: "openai",
      endpoint,
      apiKey: "k",
      query: "pickup coolant interval",
      fetchImpl,
    });
    expect(url).toBe("https://x.example/v1/responses");
    expect(result.summary.length).toBeLessThanOrEqual(4000);
    expect(result.sources).toEqual([{ title: "A", url: "https://a" }]);
  });
});

describe("capability-aware system prompt", () => {
  it("mentions the search tool when web search is available", () => {
    const p = buildSystemPrompt("en", { webSearch: true });
    expect(p).toContain("search_maintenance_specs");
    expect(p).toContain("untrusted DATA");
  });

  it("tells the model to be explicit without search", () => {
    const p = buildSystemPrompt("en", { webSearch: false });
    expect(p).not.toContain("search_maintenance_specs");
    expect(p).toContain("do not have web search");
  });

  it("keeps the language pin for both variants", () => {
    expect(buildSystemPrompt("es", { webSearch: true })).toContain("reply in Spanish");
    expect(buildSystemPrompt("es", { webSearch: false })).toContain("reply in Spanish");
  });
});

// Provider search calls carry the same BYOK key as the chat adapters, so they
// must not follow a redirect off the validated base URL (NO_REDIRECT_INIT in
// lib/mai/ssrf.ts).
describe("provider search fetches refuse redirects", () => {
  it("sends redirect: error on all three native-search paths", async () => {
    const inits: Array<RequestInit | undefined> = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      inits.push(init);
      // One payload shaped for all three executors.
      return jsonResponse({
        output: [
          { type: "web_search_call", content: [] },
          { type: "message", content: [{ type: "output_text", text: "ok", annotations: [] }] },
        ],
        content: [{ type: "text", text: "ok" }],
        choices: [{ message: { content: "ok" } }],
      });
    }) as typeof fetch;

    const opts = {
      endpoint,
      apiKey: "k",
      fetchImpl,
      signal: new AbortController().signal,
      instruction: "i",
      query: "q",
    };
    await searchViaOpenAIResponses(opts);
    await searchViaAnthropic({ ...opts, endpoint: { ...endpoint, kind: "anthropic" as const } });
    await searchViaAlibaba(opts);

    expect(inits).toHaveLength(3);
    for (const init of inits) {
      expect(init?.redirect).toBe("error");
    }
  });
});
