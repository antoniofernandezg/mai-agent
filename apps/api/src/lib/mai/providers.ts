import type { MaiProvider } from "@mai/shared";
import { NO_REDIRECT_INIT, SsrfError, validateBaseUrl } from "./ssrf.js";
import { loadReplayScript } from "./replay.js";
import type { ReplayScript } from "./types.js";

export type MaiProviderKind = "openai-compat" | "anthropic" | "replay";

export type MaiProviderInfo = {
  kind: MaiProviderKind;
  baseUrl: string;
  defaultModel: string;
  modelSuggestions: string[];
  /** Whether the provider offers built-in web search. */
  webSearch: boolean;
};

export const MAI_PROVIDERS: Record<MaiProvider, MaiProviderInfo> = {
  openai: {
    kind: "openai-compat",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5-mini",
    modelSuggestions: ["gpt-5-mini", "gpt-5", "gpt-4.1-mini", "gpt-4o-mini"],
    webSearch: true,
  },
  anthropic: {
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5",
    modelSuggestions: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-3-5-haiku-latest"],
    webSearch: true,
  },
  alibaba: {
    kind: "openai-compat",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    modelSuggestions: ["qwen-plus", "qwen-max", "qwen-turbo"],
    webSearch: true,
  },
  deepseek: {
    kind: "openai-compat",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    modelSuggestions: ["deepseek-chat", "deepseek-reasoner"],
    webSearch: false,
  },
  custom: {
    kind: "openai-compat",
    baseUrl: "",
    defaultModel: "",
    modelSuggestions: [],
    webSearch: false,
  },
  // Not a hosted provider: replays a scripted conversation with no network
  // access at all (see replay.ts). Listed here so it is configured exactly
  // like any other provider.
  replay: {
    kind: "replay",
    baseUrl: "",
    defaultModel: "scripted",
    modelSuggestions: [],
    webSearch: false,
  },
};

/** Public shape returned to the Settings UI (no internal fields). */
export function publicProviderInfo(): Record<
  string,
  { defaultModel: string; modelSuggestions: string[]; webSearch: boolean }
> {
  return Object.fromEntries(
    Object.entries(MAI_PROVIDERS).map(([id, info]) => [
      id,
      { defaultModel: info.defaultModel, modelSuggestions: info.modelSuggestions, webSearch: info.webSearch },
    ]),
  );
}

export class MaiProviderError extends Error {
  code: string;
  status?: number;
  constructor(code: string, message?: string, status?: number) {
    super(message || code);
    this.code = code;
    this.status = status;
  }
}

export type ResolvedEndpoint = {
  kind: MaiProviderKind;
  baseUrl: string;
  model: string;
  /** Replay provider only: the scripted conversation and its position. */
  script?: ReplayScript;
  cursor?: number;
};

/** Resolve the effective endpoint (base URL + model) for a stored org config. */
export function resolveEndpoint(config: {
  provider: MaiProvider;
  model: string | null;
  baseUrl: string | null;
}): ResolvedEndpoint {
  const info = MAI_PROVIDERS[config.provider];
  if (info.kind === "replay") {
    // No URL to reach and nothing to validate: the "endpoint" is a scenario.
    return { kind: "replay", baseUrl: "", model: info.defaultModel, script: loadReplayScript(), cursor: 0 };
  }
  const baseUrl = (config.provider === "custom" ? config.baseUrl : info.baseUrl) || "";
  const model = config.model?.trim() || info.defaultModel;
  if (!baseUrl) {
    throw new MaiProviderError("mai.notConfigured", "provider base URL is missing");
  }
  if (!model) {
    throw new MaiProviderError("mai.notConfigured", "provider model is missing");
  }
  return { kind: info.kind, baseUrl: baseUrl.replace(/\/+$/, ""), model };
}

/**
 * Re-run the SSRF guard on an endpoint that is about to be fetched.
 *
 * The save-time guard (PUT /mai/config → validateBaseUrl) is not sufficient: a
 * hostname that resolved to a public address when the config was saved can
 * later resolve to 169.254.169.254 or an internal service (DNS rebinding /
 * TOCTOU), which would let the API be used as a proxy into the internal network
 * while leaking the decrypted BYOK key in the Authorization / x-api-key headers.
 *
 * Validation runs once per outbound **turn** — `pingProvider` (config test)
 * and `resolveValidatedEndpoint` (chat turns) — NOT per individual fetch: a
 * turn makes up to MAX_TOOL_ITERATIONS adapter calls, and re-resolving each
 * one would add latency without shrinking the window meaningfully. Honors
 * MAI_ALLOW_PRIVATE_URLS exactly like the save-time guard (same call), so LAN
 * self-hosted models keep working in development and in opted-in production
 * deployments.
 *
 * Throws MaiProviderError (never a raw SsrfError) so routes answer with a
 * dotted error code instead of a 500: policy violations → the configured URL
 * is bad (`mai.baseUrlInvalid`, same code as save time); unresolvable host →
 * `mai.providerUnreachable` (the same code as a network failure).
 */
export async function assertEndpointAllowed(baseUrl: string): Promise<void> {
  try {
    await validateBaseUrl(baseUrl);
  } catch (err) {
    if (err instanceof SsrfError) {
      throw new MaiProviderError(
        err.kind === "dns" ? "mai.providerUnreachable" : "mai.baseUrlInvalid",
        `provider base URL failed validation: ${err.message}`,
      );
    }
    throw err;
  }
}

/** `resolveEndpoint` plus the per-turn SSRF re-validation described above. */
export async function resolveValidatedEndpoint(config: {
  provider: MaiProvider;
  model: string | null;
  baseUrl: string | null;
}): Promise<ResolvedEndpoint> {
  const endpoint = resolveEndpoint(config);
  if (endpoint.kind !== "replay") await assertEndpointAllowed(endpoint.baseUrl);
  return endpoint;
}

export const MAI_TEST_TIMEOUT_MS = 15_000;

/**
 * Node network-level failure codes (err.cause.code from fetch/undici) that
 * mean "the provider host was unreachable", not "bad model/key/URL": typical
 * causes are a firewall or network filter blocking the process, the host being
 * down, or DNS failing. Returns the distinct API error code, or null when the
 * error is something else.
 */
const NETWORK_UNREACHABLE_CODES = new Set([
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "EPIPE",
]);

export function providerUnreachableCode(err: unknown): string | null {
  const cause = (err as { cause?: { code?: unknown } })?.cause;
  const code = (err as { code?: unknown })?.code ?? cause?.code;
  return typeof code === "string" && NETWORK_UNREACHABLE_CODES.has(code)
    ? "mai.providerUnreachable"
    : null;
}

/**
 * Minimal 1-token round-trip used by POST /mai/config/test: it only proves
 * that the endpoint, model and key work.
 */
export async function pingProvider(endpoint: ResolvedEndpoint, apiKey: string): Promise<void> {
  // The replay provider has nothing to reach; loading its scenario in
  // resolveEndpoint was the only check it needs.
  if (endpoint.kind === "replay") return;

  // Per-turn SSRF re-validation (see assertEndpointAllowed): this is an outbound
  // request to a user-supplied URL and it carries the decrypted BYOK key.
  await assertEndpointAllowed(endpoint.baseUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MAI_TEST_TIMEOUT_MS);
  try {
    let url: string;
    let headers: Record<string, string>;
    let body: unknown;
    if (endpoint.kind === "anthropic") {
      url = `${endpoint.baseUrl}/messages`;
      headers = {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      };
      body = { model: endpoint.model, max_tokens: 1, messages: [{ role: "user", content: "ping" }] };
    } else {
      url = `${endpoint.baseUrl}/chat/completions`;
      headers = { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
      body = {
        model: endpoint.model,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      };
    }

    const res = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers,
      body: JSON.stringify(body),
      // Validating the URL is not enough on its own: a 30x would carry this
      // request (and the key in `headers`) to an unvalidated address.
      ...NO_REDIRECT_INIT,
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new MaiProviderError("mai.providerAuthFailed", "provider rejected the API key", res.status);
      }
      const text = await res.text().catch(() => "");
      throw new MaiProviderError(
        "mai.providerError",
        `provider returned ${res.status}: ${text.slice(0, 300)}`,
        res.status,
      );
    }
  } catch (err) {
    if (err instanceof MaiProviderError) throw err;
    const unreachable = providerUnreachableCode(err);
    if (unreachable) {
      throw new MaiProviderError(
        unreachable,
        `provider host unreachable (${String((err as { cause?: { code?: unknown } })?.cause?.code)})`,
      );
    }
    if ((err as Error).name === "AbortError") {
      throw new MaiProviderError("mai.providerError", `provider timed out after ${MAI_TEST_TIMEOUT_MS}ms`);
    }
    throw new MaiProviderError("mai.providerError", `could not reach provider: ${(err as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}
