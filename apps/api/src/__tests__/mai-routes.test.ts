import { describe, it, expect, vi, beforeEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

/**
 * Route-level tests for the MAI provider configuration on a fake database.
 * The agent loop and the turn-context builder are mocked: these tests exercise
 * the HTTP surface (config save, status, config test, chat-turn admission),
 * not the model pipeline (covered by mai-loop.test.ts).
 */
const { store } = vi.hoisted(() => ({
  store: { config: null as Record<string, unknown> | null },
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    maiConfig: {
      findUnique: vi.fn(async () => store.config),
      upsert: vi.fn(async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        store.config = { id: "config-1", ...store.config, ...create, ...update, updatedAt: new Date() };
        return store.config;
      }),
    },
    maiAuditEvent: { create: vi.fn(async () => ({})) },
    maiConversation: {
      findFirst: vi.fn(async () => ({ id: "conv-1", title: "Demo", vehicleId: null })),
      create: vi.fn(async () => ({ id: "conv-1" })),
    },
    maiMessage: {
      create: vi.fn(async () => ({ id: "m1" })),
      findMany: vi.fn(async () => []),
    },
    maiProposal: { findMany: vi.fn(async () => []) },
    vehicle: { findFirst: vi.fn(async () => null) },
  },
}));

vi.mock("../lib/mai/agent.js", () => ({
  buildTurnContext: vi.fn(async () => ({ messages: [] })),
  chatRateLimit: vi.fn(() => true),
  deriveTitle: vi.fn((s: string) => s.slice(0, 60)),
  releaseRun: vi.fn(),
  tryAcquireRun: vi.fn(() => true),
}));

vi.mock("../lib/mai/loop.js", () => ({
  runAgentConversation: vi.fn(async () => ({ assistantMessageId: "m-final" })),
  buildProposalCard: vi.fn(async () => []),
}));

const { maiRoutes } = await import("../routes/mai.js");
const { requireDemoIdentity, DEMO_ORG_ID } = await import("../lib/demo-auth.js");
const { runAgentConversation } = await import("../lib/mai/loop.js");

const OLLAMA_URL = "http://127.0.0.1:11434/v1";

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  requireDemoIdentity(app);
  await app.register(maiRoutes, { prefix: "/api/v1" });
  return app;
}

/** A stored keyless custom config, as saved by the PUT below. */
function keylessCustomConfig() {
  return {
    id: "config-1",
    orgId: DEMO_ORG_ID,
    provider: "custom",
    model: "qwen3:8b",
    baseUrl: OLLAMA_URL,
    apiKeyEncrypted: null,
    enabled: true,
  };
}

beforeEach(() => {
  store.config = null;
  vi.clearAllMocks();
});

describe("PUT /mai/config — keyless custom provider", () => {
  it("enables custom with a local base URL and no key (Ollama)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/mai/config",
      payload: { provider: "custom", baseUrl: OLLAMA_URL, model: "qwen3:8b", enabled: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ provider: "custom", enabled: true, hasApiKey: false });

    // The capability endpoint agrees: the agent is usable without a key.
    const status = await app.inject({ method: "GET", url: "/api/v1/mai/status" });
    expect(status.json()).toMatchObject({ enabled: true, provider: "custom" });
    await app.close();
  });

  it("still requires a key for hosted providers", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/mai/config",
      payload: { provider: "openai", enabled: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: "mai.keyRequired" } });
    await app.close();
  });

  it("still requires baseUrl for custom (schema refinement)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/mai/config",
      payload: { provider: "custom", enabled: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("validation.failed");
    await app.close();
  });
});

describe("chat turn admission with a keyless custom config", () => {
  it("resolves the provider and runs the turn with an empty key", async () => {
    store.config = keylessCustomConfig();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mai/conversations/conv-1/messages",
      payload: { content: "What is overdue on my fleet?" },
    });
    expect(res.statusCode).toBe(200);
    expect(runAgentConversation).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "custom", apiKey: "" }),
    );
    // The SSE stream completed normally (no mai.notConfigured error frame).
    expect(res.body).toContain("event: done");
    expect(res.body).not.toContain("mai.notConfigured");
    await app.close();
  });

  it("still refuses a hosted provider with no stored key", async () => {
    store.config = { ...keylessCustomConfig(), provider: "openai", baseUrl: null };
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/mai/conversations/conv-1/messages",
      payload: { content: "hello" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: "mai.notConfigured" } });
    expect(runAgentConversation).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("POST /mai/config/test — keyless custom provider", () => {
  it("pings the endpoint without a stored key", async () => {
    store.config = keylessCustomConfig();
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const app = await buildApp();
      const res = await app.inject({ method: "POST", url: "/api/v1/mai/config/test" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, provider: "custom", model: "qwen3:8b" });
      // Local servers ignore the Authorization header; an empty bearer is sent.
      const init = fetchMock.mock.calls[0]![1] as RequestInit;
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ");
      await app.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
