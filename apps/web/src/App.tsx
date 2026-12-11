import { useState } from "react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Bot, Settings2 } from "lucide-react";
import { api } from "./lib/api";
import { ConversationList } from "./components/ConversationList";
import { FleetPanel } from "./components/FleetPanel";
import { MaiChatPanel } from "./components/MaiChatPanel";
import { ProviderSettings } from "./components/ProviderSettings";
import { ThemeToggle } from "./components/ThemeToggle";
import { Toaster } from "./components/ui/sonner";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

function Workspace() {
  const { t } = useTranslation();
  const [activeId, setActiveId] = useState<string | null>(null);
  const status = useQuery({ queryKey: ["maiStatus"], queryFn: () => api.getMaiStatus() });

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-teal-050 text-teal-700">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-sm font-semibold leading-tight">{t("app.title")}</h1>
            <p className="text-xs text-muted-foreground">{t("app.subtitle")}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {status.data && (
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                status.data.enabled
                  ? "bg-status-safe/15 text-status-safe-text"
                  : "bg-status-warning/15 text-status-warning-text"
              }`}
            >
              {status.data.enabled
                ? t("app.providerChip", { provider: status.data.provider })
                : t("app.disabledChip")}
            </span>
          )}
          <ThemeToggle />
        </div>
      </header>

      {status.data && !status.data.enabled && (
        <p className="border-b border-border bg-status-warning/10 px-4 py-2 text-xs text-status-warning-text">
          {t("app.disabledHint")}
        </p>
      )}

      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-[15rem_minmax(0,1fr)_20rem]">
        <aside className="flex min-h-0 flex-col gap-3 lg:border-r lg:border-border lg:pr-3">
          <ConversationList activeId={activeId} onSelect={setActiveId} onNew={() => setActiveId(null)} />
          <details className="rounded-lg border border-border">
            <summary className="flex cursor-pointer items-center gap-1.5 px-2.5 py-2 text-xs font-medium">
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t("mai.settings.title")}
            </summary>
            <div className="px-2.5 pb-3">
              <ProviderSettings />
            </div>
          </details>
        </aside>

        <Card className="flex min-h-[28rem] flex-col overflow-hidden lg:min-h-0">
          <MaiChatPanel conversationId={activeId} onConversationCreated={setActiveId} className="h-full" />
        </Card>

        <aside className="min-h-0 lg:border-l lg:border-border lg:pl-3">
          <Card className="h-full">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">{t("fleet.title")}</CardTitle>
            </CardHeader>
            <CardContent className="h-[calc(100%-3rem)] min-h-0">
              <FleetPanel />
            </CardContent>
          </Card>
        </aside>
      </main>

      <Toaster />
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Workspace />
    </QueryClientProvider>
  );
}