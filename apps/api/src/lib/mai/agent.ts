import { prisma } from "../prisma.js";
import { buildSystemPrompt } from "./prompt.js";
import { streamAnthropic } from "./anthropic.js";
import { streamOpenAICompat } from "./openai-compat.js";
import { streamReplay } from "./replay.js";
import type { MaiChatMessage, MaiEndpoint, MaiStreamEvent, MaiToolCall } from "./types.js";

/**
 * Context budget for one model call. The history window is counted in
 * messages and the total in characters (a cheap stand-in for tokens: tool-call
 * arguments are included, because a propose_actions call can carry large JSON).
 */
const MAX_CONTEXT_MESSAGES = 50;
// ~24k tokens at ~4 chars/token — leaves headroom for output under 32k models.
const CONTEXT_CHAR_BUDGET = 96_000;

export type MaiTurnContext = {
  messages: MaiChatMessage[];
  truncated: boolean;
};

/** Assemble the model context for a turn: system prompt + most recent history. */
export async function buildTurnContext(opts: {
  conversationId: string;
  locale: "en" | "es";
  /** Whether the configured provider can search the web (shapes the system prompt). */
  webSearch?: boolean;
}): Promise<MaiTurnContext> {
  const rows = await prisma.maiMessage.findMany({
    where: { conversationId: opts.conversationId },
    orderBy: { createdAt: "desc" },
    take: MAX_CONTEXT_MESSAGES,
  });
  rows.reverse();

  // Tool results are persisted WITHOUT their call id (MaiMessage has no
  // tool_call_id column) — but the assistant message stores the full
  // tool-call group, so zip the following tool messages against it to
  // reconstruct valid provider pairs.
  let pendingCalls: MaiToolCall[] = [];
  let callIdx = 0;
  const mapped: MaiChatMessage[] = rows.map((m) => {
    if (m.role === "assistant" && m.toolCalls) {
      pendingCalls = (m.toolCalls as unknown as MaiToolCall[]) ?? [];
      callIdx = 0;
      return {
        role: m.role,
        content: m.content,
        toolCalls: pendingCalls,
      };
    }
    if (m.role === "tool") {
      const call = pendingCalls[callIdx];
      if (call) {
        callIdx++;
        return {
          role: "tool",
          content: m.content,
          toolCallId: call.id,
          name: m.toolName ?? call.name,
        };
      }
      // Standalone tool message with no pending tool call (the persisted
      // `proposal_result` written on approve/reject): a literal tool mapping
      // would emit a dangling tool_call_id that providers reject. Surface it
      // as a system-style user note — valid for every adapter, and exactly
      // the trigger the model needs to continue after an approval.
      const label =
        m.toolName === "proposal_result"
          ? "[proposal_result — the user decided]"
          : `[${m.toolName ?? "tool"} result]`;
      return { role: "user", content: `${label}\n${m.content}` };
    }
    return { role: m.role, content: m.content };
  });
  // Repair aborted turns at read time: an abort (client disconnect) can
  // persist an assistant message with toolCalls whose tool results never
  // landed. Providers reject dangling tool_calls (400 on every later turn
  // until the message leaves the window), so keep only calls that have a
  // persisted result and drop messages left with nothing to say.
  const answeredCallIds = new Set(
    mapped.filter((m) => m.role === "tool" && m.toolCallId).map((m) => m.toolCallId as string),
  );
  for (let i = mapped.length - 1; i >= 0; i--) {
    const m = mapped[i]!;
    if (m.role !== "assistant" || !m.toolCalls?.length) continue;
    const kept = m.toolCalls.filter((c) => answeredCallIds.has(c.id));
    if (kept.length === m.toolCalls.length) continue;
    m.toolCalls = kept.length ? kept : undefined;
    if (!m.content && !m.toolCalls) mapped.splice(i, 1);
  }
  const system: MaiChatMessage = {
    role: "system",
    content: buildSystemPrompt(opts.locale, { webSearch: opts.webSearch }),
  };

  // Token-ish budget: drop oldest history while over budget, but never split a
  // tool-call group (an assistant message carrying toolCalls must stay
  // adjacent to its tool results or the providers reject the request).
  const totalOf = (msgs: MaiChatMessage[]) =>
    msgs.reduce(
      (acc, m) =>
        acc +
        m.content.length +
        (m.toolCalls?.reduce((sum, c) => sum + (c.arguments?.length ?? 0), 0) ?? 0),
      0,
    );
  let truncated = false;
  while (system.content.length + totalOf(mapped) > CONTEXT_CHAR_BUDGET && mapped.length > 1) {
    let drop = 1;
    const first = mapped[0];
    if (first?.role === "assistant" && first.toolCalls?.length) {
      drop = Math.min(1 + first.toolCalls.length, mapped.length);
    } else if (first?.role === "tool") {
      drop = mapped.length; // degenerate ordering; drop everything rather than emit a dangling tool msg
    }
    mapped.splice(0, drop);
    truncated = true;
  }

  return { messages: [system, ...mapped], truncated };
}

/**
 * Run one streaming model call against the configured provider. `endpoint`
 * is resolved once per user turn and reused for every call the agent loop
 * makes inside it, which is what lets the replay adapter keep its position.
 */
export async function* runTurn(opts: {
  endpoint: MaiEndpoint;
  apiKey: string;
  messages: MaiChatMessage[];
  tools?: import("./types.js").MaiToolDef[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): AsyncGenerator<MaiStreamEvent> {
  const params = {
    endpoint: opts.endpoint,
    apiKey: opts.apiKey,
    messages: opts.messages,
    tools: opts.tools,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
  };
  if (opts.endpoint.kind === "anthropic") {
    yield* streamAnthropic(params);
  } else if (opts.endpoint.kind === "replay") {
    yield* streamReplay(params);
  } else {
    yield* streamOpenAICompat(params);
  }
}

// --- In-process coordination -------------------------------------------------

/**
 * One agent run per conversation: overlapping POSTs get 409. In-process on
 * purpose (single instance); with more than one instance this has to move to
 * a shared store or a database advisory lock.
 */
const activeRuns = new Set<string>();

export function tryAcquireRun(conversationId: string): boolean {
  if (activeRuns.has(conversationId)) return false;
  activeRuns.add(conversationId);
  return true;
}

export function releaseRun(conversationId: string): void {
  activeRuns.delete(conversationId);
}

const CHAT_RATE_MAX = 20;
const CHAT_RATE_WINDOW_MS = 60_000;
/** Sweep threshold for the process-lifetime per-user map (see chatRateLimit). */
const CHAT_HITS_MAX_KEYS = 10_000;
const chatHits = new Map<string, number[]>();
let chatHitsLastSweep = 0;

/**
 * Per-user sliding-window rate limit for the chat endpoint (keyed on the
 * caller's id, not IP — offices behind NAT share an IP). Deliberately
 * in-process and deterministic instead of relying on plugin hook ordering.
 *
 * The map is keyed by user for the process lifetime, so once it grows past
 * CHAT_HITS_MAX_KEYS idle users are swept at most once per window — memory
 * stays proportional to users active in the last minute, not to all history.
 */
export function chatRateLimit(userId: string): boolean {
  const now = Date.now();
  if (chatHits.size > CHAT_HITS_MAX_KEYS && now - chatHitsLastSweep > CHAT_RATE_WINDOW_MS) {
    chatHitsLastSweep = now;
    for (const [key, times] of chatHits) {
      const last = times[times.length - 1];
      if (last === undefined || now - last >= CHAT_RATE_WINDOW_MS) chatHits.delete(key);
    }
  }
  const hits = (chatHits.get(userId) ?? []).filter((t) => now - t < CHAT_RATE_WINDOW_MS);
  if (hits.length >= CHAT_RATE_MAX) {
    chatHits.set(userId, hits);
    return false;
  }
  hits.push(now);
  chatHits.set(userId, hits);
  return true;
}

/** Conversation title derivation: first user message, truncated. */
export function deriveTitle(content: string, max = 60): string {
  const clean = content.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
