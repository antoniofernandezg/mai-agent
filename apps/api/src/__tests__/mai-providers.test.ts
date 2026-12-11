import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import dns from "node:dns/promises";
import type { MaiProvider } from "@mai/shared";
import {
  MaiProviderError,
  assertEndpointAllowed,
  pingProvider,
  providerUnreachableCode,
  resolveEndpoint,
  resolveValidatedEndpoint,
  type ResolvedEndpoint,
} from "../lib/mai/providers.js";

vi.mock("node:dns/promises", () => ({
  default: {
    lookup: vi.fn(),
  },
}));

const lookupMock = dns.lookup as unknown as Mock;

/** Run `fn` with process.env patched, restoring it afterwards. */
async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const customConfig = (baseUrl: string | null, model = "glm-test") => ({
  provider: "custom" as MaiProvider,
  model,
  baseUrl,
});

describe("providerUnreachableCode", () => {
  it("maps fetch cause codes to mai.providerUnreachable", () => {
    const err = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "EHOSTUNREACH" },
    });
    expect(providerUnreachableCode(err)).toBe("mai.providerUnreachable");
  });

  it("maps direct error codes (non-fetch throwers)", () => {
    const err = Object.assign(new Error("connect timeout"), { code: "ETIMEDOUT" });
    expect(providerUnreachableCode(err)).toBe("mai.providerUnreachable");
  });

  it("covers the network failure family", () => {
    for (const code of [
      "EHOSTUNREACH",
      "ENETUNREACH",
      "ETIMEDOUT",
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
      "ECONNRESET",
      "EPIPE",
    ]) {
      expect(
        providerUnreachableCode(Object.assign(new Error("x"), { cause: { code } })),
      ).toBe("mai.providerUnreachable");
    }
  });

  it("returns null for HTTP-level and unknown errors", () => {
    const httpErr = Object.assign(new Error("provider returned 404: nope"), { status: 404 });
    expect(providerUnreachableCode(httpErr)).toBeNull();
    expect(providerUnreachableCode(new Error("no code at all"))).toBeNull();
  });

  it("ignores non-string cause codes", () => {
    expect(providerUnreachableCode({ cause: { code: 42 } })).toBeNull();
  });
});

// The save-time guard (PUT /mai/config) is not enough: the stored URL is fetched
// again on every turn, so a hostname that resolved publicly at save time can be
// rebound to an internal address later and receive the decrypted BYOK key.
describe("resolveValidatedEndpoint (per-turn SSRF re-validation)", () => {
  beforeEach(() => {
    lookupMock.mockReset();
  });

  it("returns exactly what resolveEndpoint returns when the URL is allowed", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
      const config = customConfig("https://llm.example.com/v1");
      await expect(resolveValidatedEndpoint(config)).resolves.toEqual(resolveEndpoint(config));
      expect(lookupMock).toHaveBeenCalledWith("llm.example.com", { all: true, verbatim: true });
    });
  });

  it("maps a rebinding/policy refusal to mai.baseUrlInvalid (localized, never a 500)", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      lookupMock.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
      const err = await resolveValidatedEndpoint(
        customConfig("https://rebind.example.com/v1"),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(MaiProviderError);
      expect((err as MaiProviderError).code).toBe("mai.baseUrlInvalid");
    });
  });

  it("maps an unresolvable host to mai.providerUnreachable", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      lookupMock.mockRejectedValue(new Error("ENOTFOUND"));
      await expect(
        resolveValidatedEndpoint(customConfig("https://gone.example.com/v1")),
      ).rejects.toMatchObject({ code: "mai.providerUnreachable" });
    });
  });

  it("blocks a private IP literal saved while the opt-in was on", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      await expect(
        resolveValidatedEndpoint(customConfig("http://192.168.1.10:11434/v1")),
      ).rejects.toMatchObject({ code: "mai.baseUrlInvalid" });
      expect(lookupMock).not.toHaveBeenCalled();
    });
  });

  it("still honors MAI_ALLOW_PRIVATE_URLS at request time (LAN models keep working)", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: "true" }, async () => {
      await expect(
        resolveValidatedEndpoint(customConfig("http://192.168.1.10:11434/v1")),
      ).resolves.toMatchObject({ baseUrl: "http://192.168.1.10:11434/v1" });
      expect(lookupMock).not.toHaveBeenCalled();
    });
  });

  it("keeps mai.notConfigured when a custom provider has no base URL", async () => {
    await withEnv({ NODE_ENV: "production" }, async () => {
      await expect(resolveValidatedEndpoint(customConfig(null))).rejects.toMatchObject({
        code: "mai.notConfigured",
      });
    });
  });

  it("validates built-in provider URLs too — one uniform per-turn guard", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      lookupMock.mockResolvedValue([{ address: "10.0.0.9", family: 4 }]);
      await expect(
        resolveValidatedEndpoint({
          provider: "openai" as MaiProvider,
          model: "gpt-5-mini",
          baseUrl: null,
        }),
      ).rejects.toMatchObject({ code: "mai.baseUrlInvalid" });
    });
  });
});

describe("assertEndpointAllowed", () => {
  beforeEach(() => {
    lookupMock.mockReset();
  });

  it("resolves silently for an allowed URL", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
      await expect(assertEndpointAllowed("https://api.example.com/v1")).resolves.toBeUndefined();
    });
  });

  it("never throws a bare SsrfError (routes only handle MaiProviderError)", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      await expect(assertEndpointAllowed("http://127.0.0.1:11434/v1")).rejects.toBeInstanceOf(
        MaiProviderError,
      );
    });
  });
});

describe("pingProvider re-validates before any fetch", () => {
  beforeEach(() => {
    lookupMock.mockReset();
  });

  it("does not call fetch (and does not send the key) for a forbidden endpoint", async () => {
    await withEnv({ NODE_ENV: "production", MAI_ALLOW_PRIVATE_URLS: undefined }, async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response("{}", { status: 200 }));
      const endpoint: ResolvedEndpoint = {
        kind: "openai-compat",
        baseUrl: "http://10.0.0.9:11434/v1",
        model: "glm-test",
      };
      await expect(pingProvider(endpoint, "sk-secret")).rejects.toMatchObject({
        code: "mai.baseUrlInvalid",
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });
  });

  it("fetches once when validation passes", async () => {
    await withEnv({ NODE_ENV: "development" }, async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response("{}", { status: 200 }));
      const endpoint: ResolvedEndpoint = {
        kind: "openai-compat",
        baseUrl: "http://192.168.1.10:11434/v1",
        model: "glm-test",
      };
      await expect(pingProvider(endpoint, "sk-secret")).resolves.toBeUndefined();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
      // The validated URL must not be able to 30x the key to another host.
      expect(init.redirect).toBe("error");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-secret");
      fetchSpy.mockRestore();
    });
  });
});
