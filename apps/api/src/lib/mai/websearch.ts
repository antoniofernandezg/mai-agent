import type { MaiSearchResult } from "./search.js";
import { compactSearchResult } from "./search.js";
import { assertOkResponse } from "./types.js";
import { NO_REDIRECT_INIT } from "./ssrf.js";

/**
 * App-side web search (onboarding seeding plan, Option C): lets providers
 * WITHOUT built-in search (custom/Ollama, DeepSeek) use
 * `search_maintenance_specs` through a server-side search API. Configured via
 * env keys — first match wins:
 *
 *   TAVILY_API_KEY      → Tavily search API
 *   BRAVE_API_KEY       → Brave Search API
 *   SERPAPI_API_KEY     → SerpAPI (Google results)
 *   MAI_SEARCH_PROVIDER=duckduckgo → keyless DuckDuckGo HTML scrape (opt-in;
 *                         brittle and rate-limited, not a silent default)
 *
 * Results are UNTRUSTED DATA for the model — the system prompt's guardrail
 * (declared whenever search is available) covers extraction discipline.
 */

export type AppSearchProviderId = "tavily" | "brave" | "serpapi" | "duckduckgo";

const APP_SEARCH_TIMEOUT_MS = 15_000;

export function detectAppSearchProvider(env: NodeJS.ProcessEnv = process.env): AppSearchProviderId | null {
  if (env.TAVILY_API_KEY) return "tavily";
  if (env.BRAVE_API_KEY) return "brave";
  if (env.SERPAPI_API_KEY) return "serpapi";
  if ((env.MAI_SEARCH_PROVIDER ?? "").trim().toLowerCase() === "duckduckgo") return "duckduckgo";
  return null;
}

export function appSearchEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return detectAppSearchProvider(env) !== null;
}

function envKeyFor(provider: AppSearchProviderId, env: NodeJS.ProcessEnv = process.env): string {
  switch (provider) {
    case "tavily":
      return env.TAVILY_API_KEY ?? "";
    case "brave":
      return env.BRAVE_API_KEY ?? "";
    case "serpapi":
      return env.SERPAPI_API_KEY ?? "";
    case "duckduckgo":
      return "";
  }
}

/** Run one app-side web search with the detected provider. */
export async function appWebSearch(opts: {
  query: string;
  provider?: AppSearchProviderId;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}): Promise<MaiSearchResult> {
  const provider = opts.provider ?? detectAppSearchProvider(opts.env);
  if (!provider) {
    return { query: opts.query, summary: "No app-side search provider is configured.", sources: [] };
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), APP_SEARCH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", onAbort);
  const signal = controller.signal;
  try {
    let result: MaiSearchResult;
    switch (provider) {
      case "tavily":
        result = await searchViaTavily({
          query: opts.query,
          apiKey: envKeyFor("tavily", opts.env),
          fetchImpl,
          signal,
        });
        break;
      case "brave":
        result = await searchViaBrave({
          query: opts.query,
          apiKey: envKeyFor("brave", opts.env),
          fetchImpl,
          signal,
        });
        break;
      case "serpapi":
        result = await searchViaSerpApi({
          query: opts.query,
          apiKey: envKeyFor("serpapi", opts.env),
          fetchImpl,
          signal,
        });
        break;
      case "duckduckgo":
        result = await searchViaDuckDuckGo({ query: opts.query, fetchImpl, signal });
        break;
    }
    return compactSearchResult(result);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

type KeyedSearchOpts = {
  query: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
};

function joinSnippets(items: Array<{ title: string; url: string; snippet: string }>): {
  summary: string;
  sources: Array<{ title: string; url: string }>;
} {
  const sources = items.map((r) => ({ title: r.title, url: r.url }));
  const summary = items
    .map((r, i) => `[${i + 1}] ${r.title}\n${r.snippet}`)
    .join("\n\n");
  return { summary, sources };
}

// --- Tavily -------------------------------------------------------------------

type TavilyPayload = {
  answer?: string | null;
  results?: Array<{ title?: string; url?: string; content?: string }>;
};

export async function searchViaTavily(opts: KeyedSearchOpts): Promise<MaiSearchResult> {
  const res = await opts.fetchImpl("https://api.tavily.com/search", {
    ...NO_REDIRECT_INIT,
    method: "POST",
    signal: opts.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({
      query: opts.query,
      max_results: 8,
      include_answer: true,
      search_depth: "basic",
    }),
  });
  await assertOkResponse(res, "Tavily");
  const data = (await res.json()) as TavilyPayload;
  const items = (data.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({ title: r.title ?? r.url!, url: r.url!, snippet: r.content?.slice(0, 500) ?? "" }));
  const { summary: snippets, sources } = joinSnippets(items);
  const summary = data.answer ? `${data.answer}\n\n${snippets}` : snippets;
  if (!summary.trim()) throw new Error("Tavily returned no results");
  return { query: opts.query, summary, sources };
}

// --- Brave Search --------------------------------------------------------------

type BravePayload = {
  web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
};

export async function searchViaBrave(opts: KeyedSearchOpts): Promise<MaiSearchResult> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(opts.query)}&count=8`;
  const res = await opts.fetchImpl(url, {
    ...NO_REDIRECT_INIT,
    method: "GET",
    signal: opts.signal,
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": opts.apiKey,
    },
  });
  await assertOkResponse(res, "Brave Search");
  const data = (await res.json()) as BravePayload;
  const items = (data.web?.results ?? [])
    .filter((r) => r.url)
    .map((r) => ({
      title: r.title ?? r.url!,
      url: r.url!,
      snippet: (r.description ?? "").replace(/<[^>]+>/g, "").slice(0, 500),
    }));
  if (items.length === 0) throw new Error("Brave returned no results");
  const { summary, sources } = joinSnippets(items);
  return { query: opts.query, summary, sources };
}

// --- SerpAPI (Google) ------------------------------------------------------------

type SerpApiPayload = {
  answer_box?: { answer?: string | number | null; title?: string };
  organic_results?: Array<{ title?: string; link?: string; snippet?: string }>;
};

export async function searchViaSerpApi(opts: KeyedSearchOpts): Promise<MaiSearchResult> {
  const url = `https://serpapi.com/search.json?api_key=${encodeURIComponent(opts.apiKey)}&num=8&q=${encodeURIComponent(opts.query)}`;
  const res = await opts.fetchImpl(url, {
    ...NO_REDIRECT_INIT,
    method: "GET",
    signal: opts.signal,
  });
  await assertOkResponse(res, "SerpAPI");
  const data = (await res.json()) as SerpApiPayload;
  const items = (data.organic_results ?? [])
    .filter((r) => r.link)
    .map((r) => ({
      title: r.title ?? r.link!,
      url: r.link!,
      snippet: r.snippet?.slice(0, 500) ?? "",
    }));
  if (items.length === 0 && !data.answer_box?.answer) {
    throw new Error("SerpAPI returned no results");
  }
  const { summary: snippets, sources } = joinSnippets(items);
  const answer = data.answer_box?.answer != null ? String(data.answer_box.answer) : null;
  const summary = answer ? `${answer}\n\n${snippets}` : snippets;
  return { query: opts.query, summary, sources };
}

// --- DuckDuckGo HTML (keyless, opt-in via MAI_SEARCH_PROVIDER=duckduckgo) ---------

type DdgHit = { title: string; url: string; snippet: string };

const DDG_RESULT_HREF = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
const DDG_SNIPPET = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** DDG wraps result URLs in a /l/?uddg=<encoded> redirect — unwrap when present. */
export function unwrapDdgUrl(href: string): string {
  let url = href;
  const uddg = /[?&]uddg=([^&]+)/.exec(url);
  if (uddg) url = decodeURIComponent(uddg[1]!);
  if (url.startsWith("//")) url = `https:${url}`;
  return url;
}

export async function searchViaDuckDuckGo(opts: {
  query: string;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
}): Promise<MaiSearchResult> {
  const res = await opts.fetchImpl("https://html.duckduckgo.com/html/", {
    ...NO_REDIRECT_INIT,
    method: "POST",
    signal: opts.signal,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Mozilla/5.0 (compatible; mai-agent/0.1)",
      Accept: "text/html",
    },
    body: new URLSearchParams({ q: opts.query, kl: "us-en" }).toString(),
  });
  await assertOkResponse(res, "DuckDuckGo");
  const html = await res.text();

  const titles: Array<{ url: string; title: string }> = [];
  for (const m of html.matchAll(DDG_RESULT_HREF)) {
    titles.push({ url: unwrapDdgUrl(m[1]!), title: stripTags(m[2]!) });
  }
  const snippets: string[] = [];
  for (const m of html.matchAll(DDG_SNIPPET)) {
    snippets.push(stripTags(m[1]!));
  }
  const items: DdgHit[] = titles.slice(0, 8).map((t, i) => ({
    title: t.title,
    url: t.url,
    snippet: snippets[i] ?? "",
  }));
  if (items.length === 0) throw new Error("DuckDuckGo returned no parseable results");
  const { summary, sources } = joinSnippets(items);
  return { query: opts.query, summary, sources };
}
