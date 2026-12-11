import type { PrismaClient } from "@prisma/client";
import { computeAlerts, computeCategoryAlerts } from "@mai/shared";
import { ALERT_SETTINGS } from "./alert-settings.js";

/** Alert row as returned to the model (tool result) and to the UI (demo API). */
export type VehicleAlert = {
  level: string;
  source: string;
  entityId: string;
  /** Part category for a category alert; null for a reminder alert. */
  category: string | null;
  /** The most worn member of the category, so an average cannot hide it. */
  worstPartName: string | null;
  messageKey: string;
  messageParams: Record<string, unknown>;
  usagePct: number | null;
  daysLeft: number | null;
};

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Compute the maintenance alerts of one vehicle with the pure shared engine.
 * Alerts are computed on read, never stored: category rollups over worn parts
 * plus reminders that are due. Returns null when the vehicle does not exist
 * in this organization.
 */
export async function computeVehicleAlerts(
  prisma: PrismaClient,
  orgId: string,
  vehicleId: string,
): Promise<{ vehicleId: string; alerts: VehicleAlert[] } | null> {
  const [vehicle, parts, reminders] = await Promise.all([
    prisma.vehicle.findFirst({ where: { id: vehicleId, orgId, deletedAt: null } }),
    prisma.part.findMany({ where: { vehicleId, orgId, deletedAt: null } }),
    prisma.reminder.findMany({
      where: { vehicleId, orgId, active: true, completedAt: null },
    }),
  ]);
  if (!vehicle) return null;

  // Recent odometer readings feed the usage-rate estimate of time-based alerts.
  const ninetyDaysAgo = new Date();
  ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
  const readings = await prisma.odometerReading.findMany({
    where: { vehicleId, orgId, readingDate: { gte: ninetyDaysAgo } },
    orderBy: { readingDate: "asc" },
  });

  const vehicleInput = [
    {
      id: vehicle.id,
      orgId: vehicle.orgId,
      currentUsage: Number(vehicle.currentUsage),
      unit: vehicle.unit,
      deletedAt: vehicle.deletedAt ? vehicle.deletedAt.toISOString() : null,
    },
  ];
  const partInputs = parts.map((p) => ({
    id: p.id,
    orgId: p.orgId,
    vehicleId: p.vehicleId,
    name: p.name,
    category: p.category as never,
    status: p.status as never,
    cycleValue: p.cycleValue ? Number(p.cycleValue) : null,
    usageAtLastService: p.usageAtLastService ? Number(p.usageAtLastService) : null,
    timeCycleMonths: p.timeCycleMonths,
    lastServiceDate: p.lastServiceDate ? p.lastServiceDate.toISOString().slice(0, 10) : null,
    deletedAt: p.deletedAt ? p.deletedAt.toISOString() : null,
  }));
  const reminderInputs = reminders.map((r) => ({
    id: r.id,
    orgId: r.orgId,
    vehicleId: r.vehicleId,
    description: r.description,
    kind: r.kind as never,
    dueDate: r.dueDate ? r.dueDate.toISOString().slice(0, 10) : null,
    recurrence: r.recurrence as never,
    dueUsageValue: r.dueUsageValue ? Number(r.dueUsageValue) : null,
    recurEveryValue: r.recurEveryValue ? Number(r.recurEveryValue) : null,
    active: r.active,
    completedAt: r.completedAt ? r.completedAt.toISOString() : null,
  }));
  const readingInputs = readings.map((r) => ({
    vehicleId: r.vehicleId,
    value: Number(r.value),
    readingDate: r.readingDate.toISOString().slice(0, 10),
  }));

  // Part-level alerts are not reported separately: wear shows up as its
  // category rollup, and computeAlerts contributes the reminder alerts.
  const now = new Date();
  const alerts = [
    ...computeCategoryAlerts(vehicleInput, partInputs, ALERT_SETTINGS, now, readingInputs),
    ...computeAlerts(vehicleInput, partInputs, reminderInputs, ALERT_SETTINGS, now, readingInputs).filter(
      (a) => a.source === "reminder",
    ),
  ];
  return {
    vehicleId,
    alerts: alerts.map((a) => ({
      level: a.level as string,
      source: a.source,
      entityId: a.entityId,
      category: a.source === "category" ? (a.messageParams.category as string) : null,
      worstPartName:
        a.source === "category" ? ((a.messageParams.worstPartName as string | undefined) ?? null) : null,
      messageKey: a.messageKey,
      messageParams: a.messageParams,
      usagePct: a.usagePct ?? null,
      daysLeft: a.daysLeft ?? null,
    })),
  };
}
