import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import {
  maiConfigSchema,
  maiConversationCreateSchema,
  maiSendMessageSchema,
  type MaiProvider,
} from "@mai/shared";
import { encryptSecret, decryptSecret, maskSecret, MaiCryptoError } from "../lib/mai/crypto.js";
import { validateBaseUrl, SsrfError } from "../lib/mai/ssrf.js";
import {
  MaiProviderError,
  MAI_PROVIDERS,
  pingProvider,
  providerUnreachableCode,
  publicProviderInfo,
  resolveEndpoint,
  resolveValidatedEndpoint,
  type ResolvedEndpoint,
} from "../lib/mai/providers.js";
import { appSearchEnabled, detectAppSearchProvider } from "../lib/mai/websearch.js";
import {
  buildTurnContext,
  chatRateLimit,
  deriveTitle,
  releaseRun,
  tryAcquireRun,
} from "../lib/mai/agent.js";
import { runAgentConversation, buildProposalCard } from "../lib/mai/loop.js";
import {
  approveProposal,
  rejectProposal,
  ProposalConflictError,
  ProposalStaleError,
} from "../lib/mai/proposals.js";
import type { ValidatedAction } from "../lib/mai/tools.js";

const HEARTBEAT_MS = 15_000;

const listConversationsSchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(25),
});

/** Effective web-search capability: provider-native OR app-side executor. */
function effectiveWebSearch(provider: MaiProvider): boolean {
  return (MAI_PROVIDERS[provider]?.webSearch ?? false) || appSearchEnabled();
}

export async function maiRoutes(app: FastifyInstance) {
  // Cost protection on the endpoints that call a model provider, on top of
  // the process-wide limiter registered in server.ts.
  await app.register(rateLimit, {
    max: 20,
    timeWindow: "1 minute",
  });

  /**
   * Resolve and validate the stored provider configuration for a chat turn.
   * Returns null after writing an error response when the agent is not usable.
   */
  const resolveProvider = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{
    apiKey: string;
    endpoint: ResolvedEndpoint;
    provider: MaiProvider;
    webSearch: boolean;
  } | null> => {
    const config = await prisma.maiConfig.findUnique({ where: { orgId: req.auth.orgId } });
    // A custom endpoint may be a keyless local server (Ollama ignores the
    // Authorization header); every other provider needs a stored key.
    const keylessCustom = config?.provider === "custom";
    if (!config?.enabled || (!config.apiKeyEncrypted && !keylessCustom)) {
      reply.status(400).send({ error: { code: "mai.notConfigured" } });
      return null;
    }
    const provider = config.provider as MaiProvider;
    let apiKey = "";
    if (config.apiKeyEncrypted) {
      try {
        apiKey = decryptSecret(config.apiKeyEncrypted);
      } catch (err) {
        if (err instanceof MaiCryptoError) {
          reply.status(500).send({ error: { code: err.code } });
          return null;
        }
        throw err;
      }
    }
    try {
      // Per-turn SSRF re-validation (DNS rebinding / TOCTOU — see
      // assertEndpointAllowed in providers.ts). The save-time guard on
      // PUT /mai/config is not enough: the stored URL is fetched again on every
      // chat turn, carrying the decrypted provider key. Failures arrive as
      // MaiProviderError and are mapped to a 400 with a dotted code below.
      const endpoint = await resolveValidatedEndpoint({
        provider,
        model: config.model,
        baseUrl: config.baseUrl,
      });
      return { apiKey, endpoint, provider, webSearch: effectiveWebSearch(provider) };
    } catch (err) {
      if (err instanceof MaiProviderError) {
        reply.status(400).send({ error: { code: err.code } });
        return null;
      }
      throw err;
    }
  };

  // --- Provider configuration --------------------------------------------------

  app.get("/mai/config", async (req) => {
    const config = await prisma.maiConfig.findUnique({ where: { orgId: req.auth.orgId } });

    let apiKeyMasked: string | null = null;
    if (config?.apiKeyEncrypted) {
      try {
        apiKeyMasked = maskSecret(decryptSecret(config.apiKeyEncrypted));
      } catch {
        apiKeyMasked = null;
      }
    }

    return {
      provider: config?.provider ?? "openai",
      model: config?.model ?? null,
      baseUrl: config?.baseUrl ?? null,
      enabled: config?.enabled ?? false,
      hasApiKey: Boolean(config?.apiKeyEncrypted),
      apiKeyMasked,
      updatedAt: config?.updatedAt ?? null,
      providers: publicProviderInfo(),
      // App-side search executor id (tavily/brave/serpapi/duckduckgo) or null.
      // Lets the settings screen show the EFFECTIVE search capability
      // (provider-native OR app-side), which matters for local model servers.
      searchProvider: detectAppSearchProvider(),
    };
  });

  app.put("/mai/config", async (req, reply) => {
    const body = maiConfigSchema.safeParse(req.body);
    if (!body.success) {
      return reply.status(400).send({ error: { code: "validation.failed", issues: body.error.issues } });
    }
    const data = body.data;

    // Save-time SSRF guard: a custom base URL is validated before it is stored.
    if (data.provider === "custom") {
      try {
        await validateBaseUrl(data.baseUrl ?? "");
      } catch (err) {
        if (err instanceof SsrfError) {
          // Honor the failure kind (lib/mai/ssrf.ts): a policy violation means
          // "fix your base URL", a DNS failure means "the host is unreachable".
          const code = err.kind === "dns" ? "mai.providerUnreachable" : "mai.baseUrlInvalid";
          return reply.status(400).send({ error: { code } });
        }
        throw err;
      }
    }

    let apiKeyEncrypted: string | null | undefined; // undefined = keep existing
    if (data.apiKey === null) {
      apiKeyEncrypted = null;
    } else if (typeof data.apiKey === "string" && data.apiKey.trim()) {
      try {
        apiKeyEncrypted = encryptSecret(data.apiKey.trim());
      } catch (err) {
        if (err instanceof MaiCryptoError) {
          return reply.status(500).send({ error: { code: err.code } });
        }
        throw err;
      }
    }

    const existing = await prisma.maiConfig.findUnique({ where: { orgId: req.auth.orgId } });
    const nextKey = apiKeyEncrypted !== undefined ? apiKeyEncrypted : (existing?.apiKeyEncrypted ?? null);
    // Omitted = keep existing. A default of `false` here once silently switched
    // a configured agent off whenever a save did not resend the toggle.
    const nextEnabled = data.enabled ?? existing?.enabled ?? false;
    // `custom` may point at a keyless local server (Ollama & friends); hosted
    // providers still require a key before the agent can be enabled.
    if (nextEnabled && !nextKey && data.provider !== "custom") {
      return reply.status(400).send({ error: { code: "mai.keyRequired" } });
    }

    const saved = await prisma.maiConfig.upsert({
      where: { orgId: req.auth.orgId },
      update: {
        provider: data.provider,
        model: data.model?.trim() || null,
        baseUrl: data.provider === "custom" ? (data.baseUrl ?? null) : null,
        enabled: nextEnabled,
        updatedBy: req.auth.userId,
        ...(apiKeyEncrypted !== undefined ? { apiKeyEncrypted } : {}),
      },
      create: {
        orgId: req.auth.orgId,
        provider: data.provider,
        model: data.model?.trim() || null,
        baseUrl: data.provider === "custom" ? (data.baseUrl ?? null) : null,
        apiKeyEncrypted: nextKey,
        enabled: nextEnabled,
        updatedBy: req.auth.userId,
      },
    });

    await prisma.maiAuditEvent.create({
      data: {
        orgId: req.auth.orgId,
        userId: req.auth.userId,
        action: "mai.config.update",
        entityType: "maiConfig",
        entityId: saved.id,
      },
    });

    return {
      provider: saved.provider,
      model: saved.model,
      baseUrl: saved.baseUrl,
      enabled: saved.enabled,
      hasApiKey: Boolean(saved.apiKeyEncrypted),
    };
  });

  app.post("/mai/config/test", async (req, reply) => {
    const config = await prisma.maiConfig.findUnique({ where: { orgId: req.auth.orgId } });
    // Keyless custom endpoints (local model servers) can be tested too.
    if (!config?.apiKeyEncrypted && config?.provider !== "custom") {
      return reply.status(400).send({ error: { code: "mai.notConfigured" } });
    }

    let apiKey = "";
    if (config.apiKeyEncrypted) {
      try {
        apiKey = decryptSecret(config.apiKeyEncrypted);
      } catch (err) {
        if (err instanceof MaiCryptoError) {
          return reply.status(500).send({ error: { code: err.code } });
        }
        throw err;
      }
    }

    let endpoint: ResolvedEndpoint;
    try {
      // Plain resolve here on purpose: pingProvider re-validates the base URL
      // itself (per-turn SSRF guard), so validating twice would only add a
      // second DNS lookup to the same request.
      endpoint = resolveEndpoint({
        provider: config.provider as MaiProvider,
        model: config.model,
        baseUrl: config.baseUrl,
      });
    } catch (err) {
      if (err instanceof MaiProviderError) {
        return reply.status(400).send({ error: { code: err.code } });
      }
      throw err;
    }

    try {
      await pingProvider(endpoint, apiKey);
      return { ok: true, provider: config.provider, model: endpoint.model };
    } catch (err) {
      if (err instanceof MaiProviderError) {
        req.log.warn(
          { err, provider: config.provider, status: err.status },
          "MAI config test failed",
        );
        // Configuration problems (a rejected key, a base URL refused by the
        // SSRF guard) are 400s the user can fix; anything else is upstream.
        const configProblem =
          err.code === "mai.providerAuthFailed" || err.code === "mai.baseUrlInvalid";
        return reply.status(configProblem ? 400 : 502).send({ error: { code: err.code } });
      }
      throw err;
    }
  });

  // --- Conversations -----------------------------------------------------------

  // Capability info for the client (the UI hides the chat when disabled). It
  // reveals the provider name and capability, never any key material.
  app.get("/mai/status", async (req) => {
    const config = await prisma.maiConfig.findUnique({ where: { orgId: req.auth.orgId } });
    const provider = (config?.provider ?? null) as MaiProvider | null;
    return {
      enabled: Boolean(config?.enabled && (config.apiKeyEncrypted || config.provider === "custom")),
      provider,
      webSearch: provider ? effectiveWebSearch(provider) : false,
    };
  });

  app.get("/mai/conversations", async (req) => {
    const { cursor, limit } = listConversationsSchema.parse(req.query || {});
    const where: Record<string, unknown> = { orgId: req.auth.orgId };
    if (cursor) where.createdAt = { lt: new Date(cursor) };

    const rows = await prisma.maiConversation.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit + 1,
    });
    const page = rows.length > limit ? rows.slice(0, limit) : rows;
    return {
      items: page.map((c) => ({
        id: c.id,
        title: c.title,
        vehicleId: c.vehicleId,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      })),
      nextCursor:
        rows.length > limit ? (page[page.length - 1]?.createdAt.toISOString() ?? null) : null,
    };
  });

  app.post("/mai/conversations", async (req, reply) => {
    const body = maiConversationCreateSchema.safeParse(req.body ?? {});
    if (!body.success) {
      return reply.status(400).send({ error: { code: "validation.failed", issues: body.error.issues } });
    }
    if (body.data.vehicleId) {
      const vehicle = await prisma.vehicle.findFirst({
        where: { id: body.data.vehicleId, orgId: req.auth.orgId },
      });
      if (!vehicle) {
        return reply.status(404).send({ error: { code: "notFound" } });
      }
    }
    const conversation = await prisma.maiConversation.create({
      data: {
        orgId: req.auth.orgId,
        createdBy: req.auth.userId,
        title: body.data.title ?? null,
        vehicleId: body.data.vehicleId ?? null,
      },
    });
    return {
      id: conversation.id,
      title: conversation.title,
      vehicleId: conversation.vehicleId,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
  });

  app.get("/mai/conversations/:id/messages", async (req, reply) => {
    const { id } = req.params as { id: string };
    const conversation = await prisma.maiConversation.findFirst({
      where: { id, orgId: req.auth.orgId },
    });
    if (!conversation) {
      return reply.status(404).send({ error: { code: "notFound" } });
    }
    const rows = await prisma.maiMessage.findMany({
      where: { conversationId: id },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    rows.reverse();

    // Pending approval cards survive reloads: attach open proposals with the
    // same card shape the `proposal` SSE event carries.
    const pending = await prisma.maiProposal.findMany({
      where: { conversationId: id, orgId: req.auth.orgId, status: "pending" },
      orderBy: { createdAt: "asc" },
    });
    const pendingProposals = await Promise.all(
      pending.map(async (p) => ({
        proposalId: p.id,
        actions: await buildProposalCard(req.auth.orgId, p.actions as unknown as ValidatedAction[]),
        createdAt: p.createdAt.toISOString(),
      })),
    );

    return {
      conversation: { id: conversation.id, title: conversation.title, vehicleId: conversation.vehicleId },
      pendingProposals,
      items: rows.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        toolName: m.toolName,
        userId: m.userId,
        createdAt: m.createdAt,
      })),
    };
  });

  app.post("/mai/conversations/:id/messages", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = maiSendMessageSchema.safeParse(req.body);
    if (!body.success) {
      return reply.status(400).send({ error: { code: "validation.failed", issues: body.error.issues } });
    }

    const conversation = await prisma.maiConversation.findFirst({
      where: { id, orgId: req.auth.orgId },
    });
    if (!conversation) {
      return reply.status(404).send({ error: { code: "notFound" } });
    }

    const resolved = await resolveProvider(req, reply);
    if (!resolved) return reply;

    if (!chatRateLimit(req.auth.userId)) {
      return reply.status(429).send({ error: { code: "mai.rateLimited" } });
    }
    if (!tryAcquireRun(id)) {
      return reply.status(409).send({ error: { code: "mai.conversationBusy" } });
    }

    // The SSE finally block releases the run lock once the socket is hijacked;
    // a failure in the user-message write must release it too, or one transient
    // DB error would 409 this conversation until process restart.
    let userMessage: { id: string };
    try {
      userMessage = await prisma.maiMessage.create({
        data: {
          conversationId: id,
          userId: req.auth.userId,
          role: "user",
          content: body.data.content,
        },
      });
    } catch (err) {
      releaseRun(id);
      throw err;
    }
    let title = conversation.title;
    if (!title) {
      title = deriveTitle(body.data.content);
      // Cosmetic only: the user message is already persisted, so a failed title
      // write must not 500 (a retry would duplicate the message). The derived
      // title still reaches the client via the SSE start/done frames.
      await prisma.maiConversation
        .update({ where: { id }, data: { title } })
        .catch((err) => req.log.warn({ err, conversationId: id }, "MAI title update failed"));
    }

    // --- SSE response ---
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event: string, data: unknown) => {
      if (!raw.writableEnded) {
        raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    const controller = new AbortController();
    const onClose = () => controller.abort();
    req.raw.on("close", onClose);
    const heartbeat = setInterval(() => {
      if (!raw.writableEnded) raw.write(": ping\n\n");
    }, HEARTBEAT_MS);

    send("start", { userMessageId: userMessage.id, title });

    let partialText = "";
    const persistPartial = async () => {
      if (!partialText.trim()) return;
      await prisma.maiMessage
        .create({
          data: { conversationId: id, role: "assistant", content: partialText },
        })
        .catch(() => undefined);
    };

    try {
      const locale = body.data.locale ?? "en";
      const context = await buildTurnContext({
        conversationId: id,
        locale,
        webSearch: resolved.webSearch,
      });

      const result = await runAgentConversation({
        conversationId: id,
        orgId: req.auth.orgId,
        conversationVehicleId: conversation.vehicleId,
        provider: resolved.provider,
        endpoint: resolved.endpoint,
        apiKey: resolved.apiKey,
        locale,
        history: context.messages,
        signal: controller.signal,
        events: {
          onDelta: (text) => {
            partialText += text;
            send("delta", { text });
          },
          onToolStart: (name) => {
            partialText = "";
            send("tool_start", { name });
          },
          onToolEnd: (name) => send("tool_end", { name }),
          onProposal: (payload) => send("proposal", payload),
        },
      });

      send("done", { messageId: result.assistantMessageId, title });
    } catch (err) {
      const aborted = controller.signal.aborted || (err as Error)?.name === "AbortError";
      if (aborted) {
        await persistPartial();
      } else {
        req.log.warn(
          { err, conversationId: id, cause: (err as { cause?: { code?: string } })?.cause?.code },
          "MAI turn failed",
        );
        const status = (err as { status?: number })?.status;
        let code = providerUnreachableCode(err);
        if (!code) {
          if (err instanceof MaiProviderError) code = err.code;
          else if (status === 401 || status === 403) code = "mai.providerAuthFailed";
          else code = "mai.providerError";
        }
        await persistPartial();
        send("error", { code });
      }
    } finally {
      clearInterval(heartbeat);
      req.raw.removeListener("close", onClose);
      releaseRun(id);
      if (!raw.writableEnded) raw.end();
    }
  });

  // --- Proposals (nothing is written without an explicit decision) ------------

  app.post("/mai/proposals/:id/approve", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const result = await approveProposal({
        prisma,
        proposalId: id,
        orgId: req.auth.orgId,
        userId: req.auth.userId,
        log: req.log,
      });
      return { proposalId: id, status: result.status, results: result.results };
    } catch (err) {
      if (err instanceof ProposalConflictError) {
        return reply.status(409).send({ error: { code: err.code } });
      }
      if (err instanceof ProposalStaleError) {
        req.log.warn({ err, proposalId: id }, "MAI proposal approve failed (stale)");
        return reply.status(409).send({ error: { code: err.code } });
      }
      throw err;
    }
  });

  app.post("/mai/proposals/:id/reject", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const result = await rejectProposal({
        prisma,
        proposalId: id,
        orgId: req.auth.orgId,
        userId: req.auth.userId,
        log: req.log,
      });
      return { proposalId: id, ...result };
    } catch (err) {
      if (err instanceof ProposalConflictError) {
        return reply.status(409).send({ error: { code: err.code } });
      }
      if (err instanceof ProposalStaleError) {
        req.log.warn({ err, proposalId: id }, "MAI proposal reject failed (stale)");
        return reply.status(409).send({ error: { code: err.code } });
      }
      throw err;
    }
  });

  // --- Audit trail -------------------------------------------------------------

  /** What the agent changed and who decided it, newest first. */
  app.get("/mai/audit", async (req) => {
    const rows = await prisma.maiAuditEvent.findMany({
      where: { orgId: req.auth.orgId },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return { items: rows };
  });
}
