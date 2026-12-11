import { z } from "zod";
import type { FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import type { MaiProvider } from "@mai/shared";
import { prisma } from "../prisma.js";
import { MAI_PROVIDERS, resolveEndpoint } from "./providers.js";
import { appWebSearch, detectAppSearchProvider } from "./websearch.js";
import { searchMaintenanceSpecs } from "./search.js";
import { runTurn } from "./agent.js";
import {
  executeReadTool,
  proposedActionSchema,
  toolsForEndpoint,
  validateProposedActions,
  type MaiToolContext,
  type ProposedAction,
  type ValidatedAction,
} from "./tools.js";
import type { MaiChatMessage } from "./types.js";

/** Max LLM round-trips per turn (agent loop bound). */
export const MAX_TOOL_ITERATIONS = 8;

// --- search_maintenance_specs handling ---------------------------------------

const searchArgsSchema = z.object({ query: z.string().min(3).max(500) }).strict();

/**
 * Execute the web-search tool. Providers with built-in search use it natively
 * (OpenAI Responses / Anthropic server tool / Alibaba enable_search); all
 * others fall back to the app-side executor (websearch.ts) when configured.
 * Errors become tool results (the model can retry or degrade) instead of
 * aborting the whole turn.
 */
export async function executeSearchTool(opts: {
  argsJson: string;
  provider: MaiProvider;
  endpoint: ReturnType<typeof resolveEndpoint>;
  apiKey: string;
  signal?: AbortSignal;
  log?: FastifyRequest["log"];
}): Promise<Record<string, unknown>> {
  let args: unknown;
  try {
    args = JSON.parse(opts.argsJson || "{}");
  } catch {
    return { error: "invalid_arguments", hint: "arguments must be a JSON object like {\"query\": \"...\"}" };
  }
  const parsed = searchArgsSchema.safeParse(args);
  if (!parsed.success) {
    return { error: "invalid_arguments", errors: parsed.error.issues.map((i) => i.message) };
  }
  const query = parsed.data.query;
  const native = MAI_PROVIDERS[opts.provider]?.webSearch ?? false;
  const appProvider = detectAppSearchProvider();

  const tryAppSide = async (): Promise<Record<string, unknown> | null> => {
    if (!appProvider) return null;
    try {
      return await appWebSearch({ query, provider: appProvider, signal: opts.signal });
    } catch (err) {
      opts.log?.warn({ err, query, appProvider }, "MAI app-side web search failed");
      return { error: "search_failed", query };
    }
  };

  if (native) {
    try {
      return await searchMaintenanceSpecs({
        provider: opts.provider,
        endpoint: opts.endpoint,
        apiKey: opts.apiKey,
        query,
        signal: opts.signal,
      });
    } catch (err) {
      opts.log?.warn({ err, query }, "MAI native web search failed");
      const fallback = await tryAppSide();
      return fallback ?? { error: "search_failed", query };
    }
  }

  const appResult = await tryAppSide();
  if (appResult) return appResult;
  return {
    error: "search_unavailable",
    query,
    detail: "Web search is not available for this provider and no app-side search is configured.",
  };
}

// --- propose_actions handling -------------------------------------------------

type ProposalCardAction = {
  type: ValidatedAction["type"];
  label: string;
  entityId?: string;
  changes?: Array<{ field: string; from: unknown; to: unknown }>;
};

function scalarOf(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const n = Number(v as { toString(): string });
    return Number.isFinite(n) ? n : String(v);
  }
  return v;
}

/** Build the human-readable approval card: labels + current→new diffs. */
export async function buildProposalCard(
  orgId: string,
  actions: ValidatedAction[],
): Promise<ProposalCardAction[]> {
  const cards: ProposalCardAction[] = [];
  for (const action of actions) {
    switch (action.type) {
      case "update_part": {
        const part = await prisma.part.findFirst({ where: { id: action.partId, orgId, deletedAt: null } });
        if (!part) {
          cards.push({ type: action.type, label: action.partId });
          break;
        }
        const changes: ProposalCardAction["changes"] = [];
        const d = action.data as Record<string, unknown>;
        for (const [field, to] of Object.entries(d)) {
          const from = scalarOf((part as unknown as Record<string, unknown>)[field]);
          const toS = scalarOf(to);
          if (JSON.stringify(from) !== JSON.stringify(toS)) {
            changes.push({ field, from, to: toS });
          }
        }
        cards.push({ type: action.type, label: part.name, entityId: part.id, changes });
        break;
      }
      case "update_vehicle": {
        const vehicle = await prisma.vehicle.findFirst({
          where: { id: action.vehicleId, orgId, deletedAt: null },
        });
        if (!vehicle) {
          cards.push({ type: action.type, label: action.vehicleId });
          break;
        }
        const changes: ProposalCardAction["changes"] = [];
        const d = action.data as Record<string, unknown>;
        for (const [field, to] of Object.entries(d)) {
          const from = scalarOf((vehicle as unknown as Record<string, unknown>)[field]);
          const toS = scalarOf(to);
          if (JSON.stringify(from) !== JSON.stringify(toS)) {
            changes.push({ field, from, to: toS });
          }
        }
        cards.push({ type: action.type, label: vehicle.name, entityId: vehicle.id, changes });
        break;
      }
      case "add_odometer_reading": {
        const vehicle = await prisma.vehicle.findFirst({
          where: { id: action.vehicleId, orgId, deletedAt: null },
          select: { name: true, currentUsage: true },
        });
        cards.push({
          type: action.type,
          label: vehicle?.name ?? action.vehicleId,
          entityId: action.vehicleId,
          changes: [
            {
              field: "odometer",
              from: vehicle ? Number(vehicle.currentUsage) : null,
              to: action.data.value,
            },
          ],
        });
        break;
      }
      case "create_vehicle":
        cards.push({ type: action.type, label: action.data.name });
        break;
      case "create_part":
        cards.push({ type: action.type, label: action.data.name });
        break;
      case "create_reminder":
        cards.push({ type: action.type, label: action.data.description });
        break;
      case "create_log_entry":
        cards.push({ type: action.type, label: action.data.description.slice(0, 80) });
        break;
    }
  }
  return cards;
}

/**
 * Validate the model's proposed actions and persist a MaiProposal (pending).
 * Invalid proposals return field errors so the model can correct itself — no
 * row is persisted for those. `onProposal` fans the approval card out (SSE in
 * the chat turn; a no-op in continuation turns — pending cards are reloaded
 * from `pendingProposals` on the next messages fetch).
 */
export async function handleProposeActions(opts: {
  orgId: string;
  conversationId: string;
  argsJson: string;
  onProposal?: (payload: unknown) => void;
}): Promise<Record<string, unknown>> {
  let args: unknown;
  try {
    args = JSON.parse(opts.argsJson || "{}");
  } catch {
    return { error: "invalid_arguments", detail: "arguments must be a JSON object" };
  }
  const parsed = z
    .object({ actions: z.array(proposedActionSchema).min(1).max(10) })
    .safeParse(args);
  if (!parsed.success) {
    return { error: "validation_failed", errors: parsed.error.issues.map((i) => i.message) };
  }

  const validated = validateProposedActions(parsed.data.actions as ProposedAction[]);
  if (!validated.ok) {
    return {
      error: "validation_failed",
      errors: validated.errors,
      hint: "Every payload field (including vehicleId/partId) must be nested inside 'data'. create_reminder needs kind='date' plus dueDate, or kind='usage' plus dueUsageValue. Use exactly the vehicleId values returned by list_vehicles.",
    };
  }

  const proposal = await prisma.maiProposal.create({
    data: {
      orgId: opts.orgId,
      conversationId: opts.conversationId,
      actions: validated.actions as unknown as Prisma.InputJsonValue,
    },
  });
  const card = await buildProposalCard(opts.orgId, validated.actions);
  opts.onProposal?.({ proposalId: proposal.id, actions: card, createdAt: proposal.createdAt.toISOString() });

  return {
    ok: true,
    proposalId: proposal.id,
    detail:
      "Proposal created and shown to the user as an approval card. Do not repeat it; wait for the user's decision.",
  };
}

// --- The agent loop ------------------------------------------------------------

export type AgentTurnEvents = {
  onDelta?(text: string): void;
  onToolStart?(name: string): void;
  onToolEnd?(name: string): void;
  onProposal?(payload: unknown): void;
};

/**
 * Run one bounded agent turn (stream → tool calls → results → … → final
 * answer), persisting every assistant/tool message. Used by the chat SSE
 * route.
 */
export async function runAgentConversation(opts: {
  conversationId: string;
  orgId: string;
  /** Conversation-level vehicle (fallback when a tool call omits vehicleId). */
  conversationVehicleId?: string | null;
  provider: MaiProvider;
  endpoint: ReturnType<typeof resolveEndpoint>;
  apiKey: string;
  locale: "en" | "es";
  history: MaiChatMessage[];
  signal?: AbortSignal;
  events?: AgentTurnEvents;
}): Promise<{ assistantMessageId: string | null }> {
  const toolCtx: MaiToolContext = {
    prisma,
    orgId: opts.orgId,
    vehicleId: opts.conversationVehicleId ?? null,
  };
  const tools = toolsForEndpoint(opts.provider);
  const history = opts.history;
  let assistantMessageId: string | null = null;
  let finished = false;

  for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
    let assistantText = "";
    const collectedToolCalls: import("./types.js").MaiToolCall[] = [];

    for await (const ev of runTurn({
      endpoint: opts.endpoint,
      apiKey: opts.apiKey,
      messages: history,
      tools,
      signal: opts.signal,
    })) {
      if (ev.type === "text_delta") {
        assistantText += ev.text;
        opts.events?.onDelta?.(ev.text);
      } else if (ev.type === "tool_call") {
        collectedToolCalls.push(ev.call);
      }
    }

    if (collectedToolCalls.length === 0) {
      if (assistantText.trim()) {
        const saved = await prisma.maiMessage.create({
          data: { conversationId: opts.conversationId, role: "assistant", content: assistantText },
        });
        assistantMessageId = saved.id;
      }
      finished = true;
      break;
    }

    // Persist the assistant's tool-call request, execute each tool, feed
    // results back, and keep looping.
    await prisma.maiMessage.create({
      data: {
        conversationId: opts.conversationId,
        role: "assistant",
        content: assistantText,
        toolCalls: collectedToolCalls as unknown as Prisma.InputJsonValue,
      },
    });
    history.push({
      role: "assistant",
      content: assistantText,
      toolCalls: collectedToolCalls,
    });

    for (const call of collectedToolCalls) {
      opts.events?.onToolStart?.(call.name);
      let result: Record<string, unknown>;
      if (call.name === "propose_actions") {
        result = await handleProposeActions({
          orgId: opts.orgId,
          conversationId: opts.conversationId,
          argsJson: call.arguments,
          onProposal: (payload) => opts.events?.onProposal?.(payload),
        });
      } else if (call.name === "search_maintenance_specs") {
        result = await executeSearchTool({
          argsJson: call.arguments,
          provider: opts.provider,
          endpoint: opts.endpoint,
          apiKey: opts.apiKey,
          signal: opts.signal,
        });
      } else {
        let args: unknown;
        try {
          args = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          result = { error: "invalid_arguments" };
          await prisma.maiMessage.create({
            data: {
              conversationId: opts.conversationId,
              role: "tool",
              toolName: call.name,
              content: JSON.stringify(result),
            },
          });
          history.push({ role: "tool", toolCallId: call.id, name: call.name, content: JSON.stringify(result) });
          opts.events?.onToolEnd?.(call.name);
          continue;
        }
        result = await executeReadTool(toolCtx, call.name, args);
      }
      const content = JSON.stringify(result);
      await prisma.maiMessage.create({
        data: {
          conversationId: opts.conversationId,
          role: "tool",
          toolName: call.name,
          content,
        },
      });
      history.push({ role: "tool", toolCallId: call.id, name: call.name, content });
      opts.events?.onToolEnd?.(call.name);
    }
  }

  // The iteration cap was reached without a final answer: persist and stream a
  // closing line so the turn never ends on tool results with no assistant text
  // (the UI would show "done" with nothing to read).
  if (!finished) {
    const closing =
      opts.locale === "es"
        ? `Me detuve después de ${MAX_TOOL_ITERATIONS} llamadas a herramientas (el límite por turno). Todo lo anterior queda guardado; envía otro mensaje y continúo desde ahí.`
        : `I stopped after ${MAX_TOOL_ITERATIONS} tool calls (the per-turn limit). Everything above is saved; send another message and I will continue from there.`;
    opts.events?.onDelta?.(closing);
    const saved = await prisma.maiMessage.create({
      data: { conversationId: opts.conversationId, role: "assistant", content: closing },
    });
    assistantMessageId = saved.id;
  }

  return { assistantMessageId };
}
