import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Gauge, ScrollText } from "lucide-react";
import { api, type DemoAlert, type DemoPart } from "../lib/api";
import { cn } from "@/lib/utils";

const LEVEL_CLASS: Record<DemoAlert["level"], string> = {
  urgent: "bg-status-critical/15 text-status-critical-text",
  warning: "bg-status-warning/15 text-status-warning-text",
  info: "bg-status-info/15 text-status-info-text",
};

/**
 * Usage percentage of a tracked part: distance (or hours) since the last
 * service over its replacement cycle. Null when the part has no baseline or no
 * cycle — such a part cannot be "overdue" yet.
 */
function usagePct(part: DemoPart, currentUsage: number | null): number | null {
  if (currentUsage === null || part.cycleValue === null || part.usageAtLastService === null) return null;
  if (part.cycleValue <= 0) return null;
  return (currentUsage - part.usageAtLastService) / part.cycleValue;
}

function UsageBar({ pct }: { pct: number }) {
  const width = Math.max(0, Math.min(1, pct)) * 100;
  const tone = pct >= 1 ? "bg-status-critical" : pct >= 0.85 ? "bg-status-warning" : "bg-status-safe";
  return (
    <span className="inline-flex h-1.5 w-16 overflow-hidden rounded-full bg-muted align-middle">
      <span className={cn("h-full rounded-full", tone)} style={{ width: `${width}%` }} />
    </span>
  );
}

/**
 * What the agent can see and change: the demo fleet, as the read tools report
 * it. Approving a proposal refreshes this panel, which is how the effect of an
 * approval becomes visible.
 */
export function FleetPanel() {
  const { t } = useTranslation();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const vehicles = useQuery({ queryKey: ["demoVehicles"], queryFn: () => api.getDemoVehicles() });
  const selected = vehicles.data?.items.find((v) => v.id === selectedId) ?? null;

  const alerts = useQuery({
    queryKey: ["demoAlerts", selectedId],
    queryFn: () => api.getDemoVehicleAlerts(selectedId as string),
    enabled: !!selectedId,
  });
  const parts = useQuery({
    queryKey: ["demoParts", selectedId],
    queryFn: () => api.getDemoVehicleParts(selectedId as string),
    enabled: !!selectedId,
  });
  const logs = useQuery({
    queryKey: ["demoLogs", selectedId],
    queryFn: () => api.getDemoVehicleLogs(selectedId as string),
    enabled: !!selectedId,
  });
  const audit = useQuery({ queryKey: ["maiAudit"], queryFn: () => api.getMaiAudit() });

  const currentUsage = selected?.currentUsage ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
      <section>
        <h2 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("fleet.vehicles")}
        </h2>
        <ul className="space-y-1">
          {(vehicles.data?.items ?? []).map((v) => (
            <li key={v.id}>
              <button
                type="button"
                onClick={() => setSelectedId(v.id === selectedId ? null : v.id)}
                aria-expanded={v.id === selectedId}
                className={cn(
                  "w-full rounded-lg border px-2.5 py-2 text-left text-sm transition-colors",
                  v.id === selectedId
                    ? "border-teal-500/40 bg-teal-050"
                    : "border-border hover:bg-muted",
                )}
              >
                <span className="block font-medium">{v.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {[v.year, v.make, v.model].filter(Boolean).join(" ")} · {v.currentUsage ?? 0} {v.unit}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {selected && (
        <>
          <section>
            <h2 className="mb-1.5 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {t("fleet.alerts")}
            </h2>
            {alerts.data && alerts.data.alerts.length === 0 && (
              <p className="text-xs text-muted-foreground">{t("fleet.noAlerts")}</p>
            )}
            <ul className="space-y-1">
              {(alerts.data?.alerts ?? []).map((a) => (
                <li
                  key={`${a.source}:${a.entityId}:${a.worstPartName ?? ""}`}
                  className={cn("rounded-md px-2 py-1 text-xs", LEVEL_CLASS[a.level])}
                >
                  <span className="font-medium">{t(`fleet.level.${a.level}`, a.level)}</span>
                  {" · "}
                  {a.category ?? t("fleet.reminder")}
                  {a.worstPartName ? ` · ${a.worstPartName}` : ""}
                  {a.usagePct !== null && ` (${Math.round(a.usagePct * 100)}%)`}
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="mb-1.5 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <Gauge className="h-3 w-3" aria-hidden="true" />
              {t("fleet.parts")}
            </h2>
            <ul className="space-y-1">
              {(parts.data?.items ?? []).map((p) => {
                const pct = usagePct(p, currentUsage);
                return (
                  <li key={p.id} className="flex items-center justify-between gap-2 px-1 text-xs">
                    <span className="truncate">{p.name}</span>
                    <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-muted-foreground">
                      {pct === null ? (
                        <span title={t("fleet.noBaseline")}>—</span>
                      ) : (
                        <>
                          <UsageBar pct={pct} />
                          {Math.round(pct * 100)}%
                        </>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <section>
            <h2 className="mb-1.5 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <ScrollText className="h-3 w-3" aria-hidden="true" />
              {t("fleet.logs")}
            </h2>
            <ul className="space-y-1">
              {(logs.data?.items ?? []).slice(0, 4).map((l) => (
                <li key={l.id} className="text-xs">
                  <span className="tabular-nums text-muted-foreground">{l.date}</span>{" "}
                  <span className="truncate">{l.description}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <section className="mt-auto border-t border-border pt-2">
        <h2 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("fleet.audit")}
        </h2>
        <ul className="space-y-0.5">
          {(audit.data?.items ?? []).slice(0, 5).map((e) => (
            <li key={e.id} className="truncate text-xs text-muted-foreground">
              <span className="tabular-nums">{e.createdAt.slice(11, 19)}</span> {e.action}
            </li>
          ))}
          {audit.data && audit.data.items.length === 0 && (
            <li className="text-xs text-muted-foreground">{t("fleet.auditEmpty")}</li>
          )}
        </ul>
      </section>
    </div>
  );
}