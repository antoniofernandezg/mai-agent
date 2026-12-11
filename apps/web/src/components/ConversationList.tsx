import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MessageSquare, Plus } from "lucide-react";
import { api } from "../lib/api";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

/** Conversation list. The parent owns the selected id and the new-chat action. */
export function ConversationList({
  activeId,
  onSelect,
  onNew,
}: {
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
}) {
  const { t } = useTranslation();
  const conversations = useQuery({
    queryKey: ["maiConversations"],
    queryFn: () => api.getMaiConversations(),
  });

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <Button size="sm" onClick={onNew} className="w-full justify-start">
        <Plus className="mr-1.5 h-4 w-4" />
        {t("mai.conversations.new")}
      </Button>

      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto" aria-label={t("mai.conversations.title")}>
        {(conversations.data?.items ?? []).map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelect(c.id)}
            aria-current={c.id === activeId ? "true" : undefined}
            className={cn(
              "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
              c.id === activeId
                ? "bg-teal-050 font-medium text-teal-700"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{c.title || t("mai.conversations.untitled")}</span>
          </button>
        ))}
        {conversations.data && conversations.data.items.length === 0 && (
          <p className="px-2.5 py-1 text-xs text-muted-foreground">{t("mai.conversations.empty")}</p>
        )}
      </nav>
    </div>
  );
}