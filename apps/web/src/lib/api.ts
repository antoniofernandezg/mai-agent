/**
 * Typed client for the API. The dev server proxies /api to the API process, so
 * the browser only talks to its own origin.
 *
 * Errors carry a dotted code and no prose; the UI maps codes to text with the
 * `mai.errors.*` keys.
 */
const API_BASE = "/api/v1";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly issues?: unknown,
  ) {
    super(code);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; issues?: unknown } };
  if (!res.ok) {
    throw new ApiError(res.status, body?.error?.code ?? "request.failed", body?.error?.issues);
  }
  return body;
}

// --- Agent types -------------------------------------------------------------

export type MaiProposalAction = {
  type: string;
  label: string;
  entityId?: string;
  changes?: Array<{ field: string; from: unknown; to: unknown }>;
};

/** An approval card: exactly the shape of the SSE `proposal` event. */
export type MaiProposalCard = {
  proposalId: string;
  actions: MaiProposalAction[];
  createdAt?: string;
};

export type MaiProposalResult = { type: string; entityId: string; summary: string };

export type MaiStatus = { enabled: boolean; provider: string | null; webSearch: boolean };

export type ProviderInfo = { defaultModel: string; modelSuggestions: string[]; webSearch: boolean };

export type MaiConfig = {
  provider: string;
  model: string | null;
  baseUrl: string | null;
  enabled: boolean;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  updatedAt: string | null;
  providers: Record<string, ProviderInfo>;
  searchProvider: string | null;
};

export type MaiConversation = {
  id: string;
  title: string | null;
  vehicleId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  toolName: string | null;
  createdAt: string;
};

export type MaiMessagesResponse = {
  conversation: { id: string; title: string | null; vehicleId: string | null };
  pendingProposals: MaiProposalCard[];
  items: ChatMessage[];
};

export type MaiStreamHandlers = {
  onDelta?: (text: string) => void;
  onToolStart?: (name: string) => void;
  onToolEnd?: (name: string) => void;
  onProposal?: (proposal: MaiProposalCard) => void;
  onDone?: (data: { messageId: string | null; title: string | null }) => void;
  onError?: (code: string) => void;
};

// --- Demo fleet types --------------------------------------------------------

export type DemoVehicle = {
  id: string;
  name: string;
  make: string | null;
  model: string | null;
  year: number | null;
  type: string;
  fuel: string;
  unit: string;
  currentUsage: number | null;
  licensePlate: string | null;
  notes: string | null;
};

export type DemoAlert = {
  level: "urgent" | "warning" | "info";
  source: string;
  entityId: string;
  category: string | null;
  worstPartName: string | null;
  usagePct: number | null;
  daysLeft: number | null;
};

export type DemoPart = {
  id: string;
  name: string;
  category: string;
  status: string;
  criticality: string;
  cycleValue: number | null;
  usageAtLastService: number | null;
  timeCycleMonths: number | null;
  lastServiceDate: string | null;
};

export type DemoReminder = {
  id: string;
  vehicleName: string;
  description: string;
  kind: string;
  dueDate: string | null;
  dueUsageValue: number | null;
  unit: string;
};

export type DemoLogEntry = {
  id: string;
  date: string | null;
  type: string;
  description: string;
  usageValue: number | null;
};

export type AuditEvent = {
  id: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
};

export const api = {
  // --- Agent ---

  getMaiStatus: () => request<MaiStatus>("/mai/status"),

  getMaiConfig: () => request<MaiConfig>("/mai/config"),

  updateMaiConfig: (data: {
    provider: string;
    model?: string;
    baseUrl?: string;
    apiKey?: string | null;
    enabled: boolean;
  }) =>
    request<{
      provider: string;
      model: string | null;
      baseUrl: string | null;
      enabled: boolean;
      hasApiKey: boolean;
    }>("/mai/config", { method: "PUT", body: JSON.stringify(data) }),

  testMaiConfig: () =>
    request<{ ok: boolean; provider: string; model: string }>("/mai/config/test", {
      method: "POST",
      body: "{}",
    }),

  getMaiConversations: () =>
    request<{ items: MaiConversation[]; nextCursor: string | null }>("/mai/conversations"),

  createMaiConversation: (data?: { title?: string; vehicleId?: string }) =>
    request<MaiConversation>("/mai/conversations", { method: "POST", body: JSON.stringify(data ?? {}) }),

  getMaiMessages: (conversationId: string) =>
    request<MaiMessagesResponse>(`/mai/conversations/${conversationId}/messages`),

  approveMaiProposal: (proposalId: string) =>
    request<{ proposalId: string; status: "approved"; results: MaiProposalResult[] }>(
      `/mai/proposals/${proposalId}/approve`,
      { method: "POST", body: "{}" },
    ),

  rejectMaiProposal: (proposalId: string) =>
    request<{ proposalId: string; status: "rejected" }>(`/mai/proposals/${proposalId}/reject`, {
      method: "POST",
      body: "{}",
    }),

  getMaiAudit: () => request<{ items: AuditEvent[] }>("/mai/audit"),

  /**
   * Stream one chat turn over SSE. A POST is needed, so the browser's
   * EventSource cannot be used; frames are parsed by hand instead. Heartbeat
   * comment lines (`: ping`) are skipped.
   */
  async streamMaiChat(
    conversationId: string,
    body: { content: string; locale?: string },
    handlers: MaiStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await fetch(`${API_BASE}/mai/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok || !res.body) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
      throw new ApiError(res.status, errBody?.error?.code ?? "request.failed");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = "message";
        const dataLines: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith(":")) continue;
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (event === "delta") handlers.onDelta?.(String(payload.text ?? ""));
        else if (event === "done") handlers.onDone?.(payload as { messageId: string | null; title: string | null });
        else if (event === "error") handlers.onError?.(String(payload.code ?? "mai.providerError"));
        else if (event === "tool_start") handlers.onToolStart?.(String(payload.name ?? ""));
        else if (event === "tool_end") handlers.onToolEnd?.(String(payload.name ?? ""));
        else if (event === "proposal") handlers.onProposal?.(payload as unknown as MaiProposalCard);
      }
    }
  },

  // --- Demo fleet (read-only) ---

  getDemoVehicles: () => request<{ items: DemoVehicle[] }>("/demo/vehicles"),

  getDemoVehicleAlerts: (vehicleId: string) =>
    request<{ vehicleId: string; alerts: DemoAlert[] }>(`/demo/vehicles/${vehicleId}/alerts`),

  getDemoVehicleParts: (vehicleId: string) =>
    request<{ vehicleId: string; unit: string; items: DemoPart[] }>(`/demo/vehicles/${vehicleId}/parts`),

  getDemoVehicleLogs: (vehicleId: string) =>
    request<{ vehicleId: string; items: DemoLogEntry[] }>(`/demo/vehicles/${vehicleId}/log-entries`),

  getDemoReminders: () => request<{ items: DemoReminder[] }>("/demo/reminders"),
};
