import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Check, ClipboardList, Clock, X } from "lucide-react";
import { api, ApiError, type MaiProposalCard as ProposalCardData } from "../lib/api";
import { invalidateAfterApproval } from "../lib/query";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

type Decision = "pending" | "approved" | "rejected";

/** Must match PROPOSAL_TTL_MS in the API (lib/mai/proposals.ts). */
const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  return String(v);
}

/** "Expires in 23h" chip; an expired proposal is refused by the server. */
function ExpiryChip({ createdAt }: { createdAt?: string }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const remaining = useMemo(() => {
    if (!createdAt) return null;
    const created = new Date(createdAt).getTime();
    if (Number.isNaN(created)) return null;
    return PROPOSAL_TTL_MS - (now - created);
  }, [createdAt, now]);

  if (remaining === null) return null;
  if (remaining <= 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        <Clock className="h-3 w-3" />
        {t("mai.proposal.expired")}
      </span>
    );
  }
  const hours = Math.floor(remaining / 3_600_000);
  const minutes = Math.floor((remaining % 3_600_000) / 60_000);
  const label =
    hours > 0
      ? t("mai.proposal.expiresInHours", { count: hours })
      : t("mai.proposal.expiresInMinutes", { count: Math.max(minutes, 1) });
  const urgent = remaining < 2 * 3_600_000;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        urgent ? "bg-status-warning/15 text-status-warning-text" : "bg-muted text-muted-foreground",
      )}
    >
      <Clock className="h-3 w-3" />
      {label}
    </span>
  );
}

/**
 * The approval card. Nothing in this proposal has been written yet: the buttons
 * are the only path to a change, and the server applies the whole bundle in one
 * transaction.
 */
export function ProposalCard({
  proposal,
  conversationId,
}: {
  proposal: ProposalCardData;
  /** Active conversation — scopes the refresh after a decision. */
  conversationId: string | null;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [decision, setDecision] = useState<Decision>("pending");

  const decide = useMutation({
    mutationFn: async (approve: boolean) =>
      approve ? api.approveMaiProposal(proposal.proposalId) : api.rejectMaiProposal(proposal.proposalId),
    onSuccess: async (_data, approve) => {
      setDecision(approve ? "approved" : "rejected");
      toast.success(t(approve ? "mai.proposal.approved" : "mai.proposal.rejected"));
      if (approve) await invalidateAfterApproval(queryClient, conversationId);
      else await queryClient.invalidateQueries({ queryKey: ["maiMessages", conversationId] });
    },
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : "request.failed";
      const key = code.startsWith("mai.") ? code.slice(4) : "requestFailed";
      toast.error(t(`mai.errors.${key}`, t("mai.errors.requestFailed")));
    },
  });

  const decided = decision !== "pending";

  return (
    <div className="max-w-[85%] rounded-2xl border border-border bg-card p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-teal-700">
          <ClipboardList className="h-3.5 w-3.5" />
          {t("mai.proposal.title")}
        </div>
        {!decided && <ExpiryChip createdAt={proposal.createdAt} />}
      </div>

      {decided ? (
        <p
          className={cn(
            "flex items-center gap-1.5 text-xs font-medium",
            decision === "approved" ? "text-status-safe-text" : "text-status-critical-text",
          )}
        >
          {decision === "approved" ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
          {t(decision === "approved" ? "mai.proposal.approved" : "mai.proposal.rejected")}
          <span className="font-normal text-muted-foreground">· {t("mai.proposal.auditNote")}</span>
        </p>
      ) : (
        <>
          <ul className="space-y-1.5">
            {proposal.actions.map((a, idx) => (
              <li key={idx} className="rounded-md bg-muted/60 px-2.5 py-1.5 text-sm">
                <div className="font-medium">
                  {t(`mai.proposal.actions.${a.type}`, a.type)}: {a.label}
                </div>
                {a.changes && a.changes.length > 0 ? (
                  <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    {a.changes.map((c, ci) => (
                      <li key={ci} className="flex flex-wrap items-baseline gap-1 tabular-nums">
                        <span>{c.field}:</span>
                        <span className="line-through">{formatValue(c.from)}</span>
                        <span>→</span>
                        <span className="font-medium text-foreground">{formatValue(c.to)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>

          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => decide.mutate(true)} disabled={decide.isPending}>
              <Check className="mr-1 h-3.5 w-3.5" />
              {t("mai.proposal.approve")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => decide.mutate(false)}
              disabled={decide.isPending}
            >
              <X className="mr-1 h-3.5 w-3.5" />
              {t("mai.proposal.reject")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}