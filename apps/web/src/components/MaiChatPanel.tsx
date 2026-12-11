import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Bot, SendHorizonal, Square } from "lucide-react";
import { api, ApiError, type MaiProposalCard } from "../lib/api";
import { cn } from "@/lib/utils";
import { ProposalCard } from "./ProposalCard";
import { ToolActivity } from "./ToolActivity";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  createdAt: string;
};

/**
 * The conversation view: message history, live streaming, tool activity,
 * proposal cards and the composer. The parent owns which conversation is
 * open; the panel creates one lazily on first send and reports it through
 * `onConversationCreated`.
 */
export function MaiChatPanel({
  conversationId,
  onConversationCreated,
  className,
}: {
  conversationId: string | null;
  onConversationCreated?: (id: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [activeId, setActiveId] = useState<string | null>(conversationId);
  const [draft, setDraft] = useState("");
  const [streamText, setStreamText] = useState<string | null>(null);
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [liveProposals, setLiveProposals] = useState<MaiProposalCard[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  // Which conversation the in-flight stream belongs to (null = no stream).
  const streamConversationRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // The create-on-first-send flow updates this prop to the conversation the
    // in-flight stream already belongs to — that is NOT a switch: keep
    // streaming and skip the UI reset, or the abort would kill the new turn.
    if (streamConversationRef.current !== null && streamConversationRef.current === conversationId) {
      setActiveId(conversationId);
      return;
    }
    // A real switch: stop the old stream so its deltas cannot land in the new
    // view, and clear the turn UI (composer re-enables immediately).
    abortRef.current?.abort();
    abortRef.current = null;
    streamConversationRef.current = null;
    setIsStreaming(false);
    setActiveId(conversationId);
    setStreamText(null);
    setPendingUser(null);
    setLiveProposals([]);
    setActiveTool(null);
  }, [conversationId]);

  const messagesQuery = useQuery({
    queryKey: ["maiMessages", activeId],
    queryFn: () => api.getMaiMessages(activeId as string),
    enabled: !!activeId,
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messagesQuery.data, streamText, pendingUser, activeTool, liveProposals.length]);

  const showError = (code: string) => {
    const key = code.startsWith("mai.") ? code.slice(4) : "requestFailed";
    toast.error(t(`mai.errors.${key}`, t("mai.errors.requestFailed")));
  };

  const send = async (text?: string) => {
    const content = (text ?? draft).trim();
    if (!content || isStreaming) return;

    let targetId = activeId;
    if (!targetId) {
      try {
        const c = await api.createMaiConversation();
        targetId = c.id;
        setActiveId(c.id);
        onConversationCreated?.(c.id);
        await queryClient.invalidateQueries({ queryKey: ["maiConversations"] });
      } catch (e) {
        showError(e instanceof ApiError ? e.code : "request.failed");
        return;
      }
    }

    setDraft("");
    setPendingUser(content);
    setStreamText("");
    setLiveProposals([]);
    setIsStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    streamConversationRef.current = targetId;

    try {
      await api.streamMaiChat(
        targetId,
        { content },
        {
          onDelta: (delta) => setStreamText((prev) => (prev ?? "") + delta),
          onToolStart: (name) => setActiveTool(name),
          onToolEnd: () => setActiveTool(null),
          onProposal: (p) =>
            setLiveProposals((prev) => [...prev.filter((x) => x.proposalId !== p.proposalId), p]),
          onDone: () => undefined,
          onError: (code) => showError(code),
        },
        controller.signal,
      );
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") {
        showError(e instanceof ApiError ? e.code : "request.failed");
      }
    } finally {
      // Only tear down the UI when this is still the active stream: a
      // conversation switch aborted it and already reset state — a new turn
      // may own the panel by now, and this finally must not clobber it.
      if (abortRef.current === controller) {
        abortRef.current = null;
        streamConversationRef.current = null;
        setIsStreaming(false);
        setActiveTool(null);
        setPendingUser(null);
        setStreamText(null);
      }
      await queryClient.invalidateQueries({ queryKey: ["maiMessages", targetId] });
      await queryClient.invalidateQueries({ queryKey: ["maiConversations"] });
    }
  };

  const stop = () => abortRef.current?.abort();

  const history: ChatMessage[] = (messagesQuery.data?.items ?? []).filter((m) => m.role !== "tool");
  // Reloaded pending proposals: show the ones not already rendered live.
  const serverProposals: MaiProposalCard[] = messagesQuery.data?.pendingProposals ?? [];
  const seenIds = new Set(liveProposals.map((p) => p.proposalId));
  const pendingProposals = [...liveProposals, ...serverProposals.filter((p) => !seenIds.has(p.proposalId))];
  const suggestions = t("mai.suggestions", { returnObjects: true }) as string[];
  const isEmpty = history.length === 0 && pendingUser === null && streamText === null && !isStreaming;

  return (
    <section className={cn("flex min-h-0 flex-col", className)}>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {isEmpty && (
          <div className="flex h-full flex-col items-center justify-center gap-3 py-10 text-center">
            <Bot className="h-8 w-8 text-teal-600" aria-hidden="true" />
            <p className="max-w-md text-sm text-muted-foreground">{t("mai.noConversationsHint")}</p>
            <SuggestionChips
              suggestions={suggestions}
              onSelect={(value) => void send(value)}
              className="justify-center"
            />
          </div>
        )}

        {history.map((m, idx) => (
          <Bubble
            key={m.id}
            role={m.role}
            content={m.content}
            showAvatar={m.role !== "user" && (idx === 0 || history[idx - 1]?.role !== m.role)}
          />
        ))}

        {pendingProposals.map((p) => (
          <ProposalCard key={p.proposalId} proposal={p} conversationId={activeId} />
        ))}

        {pendingUser !== null && <Bubble role="user" content={pendingUser} />}
        {streamText !== null && streamText.length > 0 && <Bubble role="assistant" content={streamText} />}
        {isStreaming && activeTool !== null && <ToolActivity toolName={activeTool} />}
        {isStreaming && (streamText === "" || streamText === null) && activeTool === null && <TypingDots />}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-border p-3">
        <div className="flex items-end gap-2">
          <Textarea
            id="mai-composer"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={t("mai.inputPlaceholder")}
            rows={1}
            className="max-h-32 min-h-10 resize-none"
            disabled={isStreaming}
          />
          {isStreaming ? (
            <Button variant="destructive" size="icon" onClick={stop} aria-label={t("mai.stop")}>
              <Square className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              size="icon"
              onClick={() => void send()}
              disabled={!draft.trim()}
              aria-label={t("mai.send")}
              className="w-11 shrink-0"
            >
              <SendHorizonal className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

export function Bubble({
  role,
  content,
  showAvatar = true,
}: {
  role: "user" | "assistant" | "tool";
  content: string;
  showAvatar?: boolean;
}) {
  const { t } = useTranslation();
  const isUser = role === "user";
  return (
    <div className={cn("flex items-start gap-2", isUser ? "justify-end" : "justify-start")}>
      {/* Assistant messages carry the avatar; the user side is plain. */}
      {!isUser &&
        (showAvatar ? (
          <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-050 text-teal-700">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </span>
        ) : (
          <span className="w-7 shrink-0" aria-hidden="true" />
        ))}
      <div
        className={cn(
          "max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm",
          isUser
            ? "rounded-br-md border border-border bg-card text-card-foreground shadow-sm"
            : "rounded-bl-md bg-teal-050 text-foreground",
        )}
      >
        {!isUser && showAvatar && (
          <div className="mb-1 text-xs font-medium text-teal-700">{t("mai.title")}</div>
        )}
        {content}
      </div>
    </div>
  );
}

/** Three-dot thinking indicator. */
export function TypingDots() {
  return (
    <div className="flex items-center gap-2 pl-9">
      <span className="inline-flex items-center gap-1 rounded-full bg-teal-050 px-3 py-1.5">
        <span className="mai-typing-dot h-1.5 w-1.5 rounded-full bg-teal-500" />
        <span className="mai-typing-dot mai-typing-dot-2 h-1.5 w-1.5 rounded-full bg-teal-500" />
        <span className="mai-typing-dot mai-typing-dot-3 h-1.5 w-1.5 rounded-full bg-teal-500" />
      </span>
    </div>
  );
}

/** Clickable starter prompts for an empty conversation. */
export function SuggestionChips({
  suggestions,
  onSelect,
  className,
}: {
  suggestions: string[];
  onSelect: (value: string) => void;
  className?: string;
}) {
  if (suggestions.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {suggestions.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onSelect(s)}
          className="min-h-11 rounded-full bg-teal-050 px-3.5 text-sm font-medium text-teal-700 transition-colors hover:bg-teal-050/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {s}
        </button>
      ))}
    </div>
  );
}
