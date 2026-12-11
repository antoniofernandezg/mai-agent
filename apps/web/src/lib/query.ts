import type { QueryClient } from "@tanstack/react-query";

/**
 * Every query whose data an approved proposal can change. Approving executes
 * real writes (vehicles, parts, log entries), so anything read from the API may
 * now be stale: the chat, the demo fleet and the audit trail all refresh.
 */
const AFFECTED_QUERY_KEYS = [
  "maiAudit",
  "demoVehicles",
  "demoAlerts",
  "demoParts",
  "demoLogs",
  "demoReminders",
] as const;

export async function invalidateAfterApproval(
  queryClient: QueryClient,
  conversationId: string | null,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: conversationId ? ["maiMessages", conversationId] : ["maiMessages"],
    }),
    ...AFFECTED_QUERY_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
  ]);
}