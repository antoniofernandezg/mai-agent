import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appWebSearch,
  detectAppSearchProvider,
  searchViaBrave,
  searchViaDuckDuckGo,
  searchViaSerpApi,
  searchViaTavily,
  unwrapDdgUrl,
} from "../lib/mai/websearch.js";

function jsonResponse(body: string | unknown, status = 200): Response {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, { status, headers: { "Content-Type": "text/html" } });
}

const signal = new AbortController().signal;

describe("detectAppSearchProvider", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns null when nothing is configured", () => {
    expect(detectAppSearchProvider({} as NodeJS.ProcessEnv)).toBeNull();
  });

  it("prefers tavily, then brave, then serpapi, then the duckduckgo opt-in", () => {
    expect(detectAppSearchProvider({ TAVILY_API_KEY: "t" } as NodeJS.ProcessEnv)).toBe("tavily");
    expect(
      detectAppSearchProvider({ TAVILY_API_KEY: "", BRAVE_API_KEY: "b", SERPAPI_API_KEY: "s" } as NodeJS.ProcessEnv),
    ).toBe("brave");
    expect(detectAppSearchProvider({ SERPAPI_API_KEY: "s" } as NodeJS.ProcessEnv)).toBe("serpapi");
    expect(detectAppSearchProvider({ MAI_SEARCH_PROVIDER: "DuckDuckGo" } as NodeJS.ProcessEnv)).toBe("duckduckgo");
  });

  it("treats empty-string env vars as unset", () => {
    expect(detectAppSearchProvider({ TAVILY_API_KEY: "" } as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe("searchViaTavily", () => {
  it("maps answer + results into a summary with sources", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        answer: "Polaris recommends oil changes every 100 hours.",
        results: [
          { title: "Ranger 570 schedule", url: "https://example.com/ranger", content: "Engine oil: 100 h" },
        ],
      })) as typeof fetch;
    const out = await searchViaTavily({ query: "ranger 570 oil", apiKey: "k", fetchImpl, signal });
    expect(out.summary).toContain("every 100 hours");
    expect(out.summary).toContain("Engine oil: 100 h");
    expect(out.sources).toEqual([{ title: "Ranger 570 schedule", url: "https://example.com/ranger" }]);
  });

  it("throws when there are no results", async () => {
    const fetchImpl = (async () => jsonResponse({ answer: null, results: [] })) as typeof fetch;
    await expect(searchViaTavily({ query: "q", apiKey: "k", fetchImpl, signal })).rejects.toThrow();
  });
});

describe("searchViaBrave", () => {
  it("strips highlight tags from descriptions", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        web: {
          results: [
            {
              title: "Brave result",
              url: "https://example.com/brave",
              description: "oil change <b>every 100 h</b>",
            },
          ],
        },
      })) as typeof fetch;
    const out = await searchViaBrave({ query: "q", apiKey: "k", fetchImpl, signal });
    expect(out.summary).toContain("oil change every 100 h");
    expect(out.summary).not.toContain("<b>");
  });

  it("throws when web results are missing", async () => {
    const fetchImpl = (async () => jsonResponse({})) as typeof fetch;
    await expect(searchViaBrave({ query: "q", apiKey: "k", fetchImpl, signal })).rejects.toThrow("no results");
  });
});

describe("searchViaSerpApi", () => {
  it("prefaces the summary with the answer box when present", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        answer_box: { answer: "100 hours" },
        organic_results: [{ title: "OEM", link: "https://oem.example/x", snippet: "Every 100 hours" }],
      })) as typeof fetch;
    const out = await searchViaSerpApi({ query: "q", apiKey: "k", fetchImpl, signal });
    expect(out.summary.startsWith("100 hours")).toBe(true);
    expect(out.sources).toEqual([{ title: "OEM", url: "https://oem.example/x" }]);
  });

  it("throws with neither answer box nor organic results", async () => {
    const fetchImpl = (async () => jsonResponse({ organic_results: [] })) as typeof fetch;
    await expect(searchViaSerpApi({ query: "q", apiKey: "k", fetchImpl, signal })).rejects.toThrow("no results");
  });
});

describe("searchViaDuckDuckGo", () => {
  const FIXTURE = `
    <div class="result results_links results_links_deep web-result ">
      <h2 class="result__title">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.polaris.com%2Fen-us%2Franger%2F&amp;rut=abc">
          Ranger <b>570</b> Maintenance Schedule
        </a>
      </h2>
      <a class="result__snippet" href="#">Oil change every &amp;quot;100 hours&amp;quot; on the ProStar engine.</a>
    </div>
    <a rel="nofollow" class="result__a" href="https://direct.example.com/page">Direct result</a>
    <a class="result__snippet" href="#">Second snippet</a>
  `;

  it("unwraps uddg redirect URLs", () => {
    expect(unwrapDdgUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fx&rut=a")).toBe(
      "https://example.com/x",
    );
    expect(unwrapDdgUrl("https://already-direct.example/")).toBe("https://already-direct.example/");
  });

  it("parses titles, unwrapped URLs and snippets from the HTML", async () => {
    const fetchImpl = (async () => jsonResponse(FIXTURE)) as typeof fetch;
    const out = await searchViaDuckDuckGo({ query: "ranger 570 service", fetchImpl, signal });
    expect(out.sources[0]).toEqual({
      title: "Ranger 570 Maintenance Schedule",
      url: "https://www.polaris.com/en-us/ranger/",
    });
    expect(out.summary).toContain("Oil change every \"100 hours\"");
    expect(out.sources[1]?.url).toBe("https://direct.example.com/page");
  });

  it("throws when the HTML has no parseable results", async () => {
    const fetchImpl = (async () => jsonResponse("<html><body>anomaly detected</body></html>")) as typeof fetch;
    await expect(searchViaDuckDuckGo({ query: "q", fetchImpl, signal })).rejects.toThrow("no parseable results");
  });
});

describe("appWebSearch dispatch", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers gracefully when no provider is configured", async () => {
    const out = await appWebSearch({ query: "q", env: {} as NodeJS.ProcessEnv });
    expect(out.summary).toMatch(/No app-side search provider/);
    expect(out.sources).toEqual([]);
  });

  it("routes to the configured provider", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (_url: unknown) => {
      calls.push(String(_url));
      return jsonResponse({ answer: "ok", results: [] });
    }) as unknown as typeof fetch;
    const out = await appWebSearch({
      query: "ranger 570",
      provider: "tavily",
      fetchImpl,
      env: { TAVILY_API_KEY: "k" } as NodeJS.ProcessEnv,
    });
    expect(calls[0]).toContain("api.tavily.com");
    expect(out.summary).toContain("ok");
  });
});
