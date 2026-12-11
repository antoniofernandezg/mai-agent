import type { AlertLevel, PartCategory, PartStatus, ReminderKind, Recurrence } from "./enums.js";
import { AlertLevel as AL, PartStatus as PS, ReminderKind as RK } from "./enums.js";
import { rollupCategory } from "./classify.js";

/** Manual part statuses that carry an alert level. */
const MANUAL_STATUS_LEVEL: Partial<Record<PartStatus, AlertLevel>> = {
  [PS.URGENT]: AL.URGENT,
  [PS.REVIEW_SOON]: AL.WARNING,
};

/** Level → i18n message key, one map per alert family (no nested ternaries). */
const PART_MESSAGE_KEYS: Record<AlertLevel, string> = {
  [AL.URGENT]: "alerts.part_urgent",
  [AL.WARNING]: "alerts.part_warning",
  [AL.INFO]: "alerts.part_info",
};
const REMINDER_MESSAGE_KEYS: Record<AlertLevel, string> = {
  [AL.URGENT]: "alerts.reminder_overdue",
  [AL.WARNING]: "alerts.reminder_upcoming",
  [AL.INFO]: "alerts.reminder_scheduled",
};
const REMINDER_USAGE_MESSAGE_KEYS: Record<AlertLevel, string> = {
  [AL.URGENT]: "alerts.reminder_usage_exceeded",
  [AL.WARNING]: "alerts.reminder_usage_upcoming",
  [AL.INFO]: "alerts.reminder_usage_scheduled",
};

const LEVEL_RANK: Record<AlertLevel, number> = {
  [AL.URGENT]: 3,
  [AL.WARNING]: 2,
  [AL.INFO]: 1,
};

export interface AlertVehicle {
  id: string;
  orgId: string;
  currentUsage: number;
  unit: string;
  deletedAt: string | null;
}

export interface AlertPart {
  id: string;
  orgId: string;
  vehicleId: string;
  name: string;
  category: PartCategory;
  status: PartStatus;
  cycleValue: number | null;
  usageAtLastService: number | null;
  timeCycleMonths: number | null;
  lastServiceDate: string | null;
  deletedAt: string | null;
}

export interface AlertReminder {
  id: string;
  orgId: string;
  vehicleId: string;
  description: string;
  kind: ReminderKind;
  dueDate: string | null;
  recurrence: Recurrence;
  dueUsageValue: number | null;
  recurEveryValue: number | null;
  active: boolean;
  completedAt: string | null;
}

export interface AlertSettings {
  urgentThreshold: number;
  warningThreshold: number;
  reminderWarningDays: number;
}

export interface Alert {
  level: AlertLevel;
  source: "part" | "reminder" | "category";
  messageKey: string;
  messageParams: Record<string, string | number>;
  vehicleId: string;
  entityId: string;
  daysLeft?: number;
  usagePct?: number;
}

export interface OdometerReadingForAlert {
  vehicleId: string;
  value: number;
  readingDate: string;
}

function computeAvgDailyUsage(
  readings: OdometerReadingForAlert[],
  now: Date,
): number | null {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - 90);
  const recent = readings
    .filter((r) => new Date(r.readingDate) >= cutoff)
    .sort((a, b) => new Date(a.readingDate).getTime() - new Date(b.readingDate).getTime());

  if (recent.length < 2) return null;

  const first = recent[0];
  const last = recent[recent.length - 1];
  const valueDiff = last.value - first.value;
  const msDiff = new Date(last.readingDate).getTime() - new Date(first.readingDate).getTime();
  const daysDiff = msDiff / (1000 * 60 * 60 * 24);

  if (daysDiff <= 0 || valueDiff < 0) return null;
  return valueDiff / daysDiff;
}

export function computeAlerts(
  vehicles: AlertVehicle[],
  parts: AlertPart[],
  reminders: AlertReminder[],
  settings: AlertSettings,
  now: Date,
  odometerReadings: OdometerReadingForAlert[] = [],
): Alert[] {
  const alerts: Alert[] = [];
  const vehicleMap = new Map<string, AlertVehicle>();
  for (const v of vehicles) {
    if (!v.deletedAt) vehicleMap.set(v.id, v);
  }

  const readingsByVehicle = new Map<string, OdometerReadingForAlert[]>();
  for (const r of odometerReadings) {
    const arr = readingsByVehicle.get(r.vehicleId) ?? [];
    arr.push(r);
    readingsByVehicle.set(r.vehicleId, arr);
  }

  for (const part of parts) {
    if (part.deletedAt) continue;
    const vehicle = vehicleMap.get(part.vehicleId);
    if (!vehicle) continue;

    const manualOverride: AlertLevel | null = MANUAL_STATUS_LEVEL[part.status] ?? null;

    let usageAlert: AlertLevel | null = null;
    let usagePct: number | undefined;

    if (part.cycleValue !== null && part.cycleValue > 0 && part.usageAtLastService !== null) {
      const usageDiff = vehicle.currentUsage - part.usageAtLastService;
      if (usageDiff >= 0) {
        usagePct = usageDiff / part.cycleValue;
        if (usagePct >= settings.urgentThreshold) {
          usageAlert = AL.URGENT;
        } else if (usagePct >= settings.warningThreshold) {
          usageAlert = AL.WARNING;
        } else {
          usageAlert = AL.INFO;
        }
      }
    }

    const level = pickHighestLevel(usageAlert, manualOverride);

    if (level) {
      const nextServiceUsage =
        part.cycleValue !== null && part.cycleValue > 0 && part.usageAtLastService !== null
          ? part.usageAtLastService + part.cycleValue
          : undefined;

      const avgDaily = computeAvgDailyUsage(
        readingsByVehicle.get(part.vehicleId) ?? [],
        now,
      );
      let predictedDueDate: string | undefined;
      if (nextServiceUsage !== undefined && avgDaily !== null && avgDaily > 0) {
        const remaining = nextServiceUsage - vehicle.currentUsage;
        if (remaining > 0) {
          const daysUntil = remaining / avgDaily;
          const dueDate = new Date(now);
          dueDate.setDate(dueDate.getDate() + Math.round(daysUntil));
          predictedDueDate = dueDate.toISOString().slice(0, 10);
        }
      }

      const messageKey = PART_MESSAGE_KEYS[level];

      alerts.push({
        level,
        source: "part",
        messageKey,
        messageParams: {
          partName: part.name,
          usagePct: usagePct !== undefined ? Math.round(usagePct * 100) : 0,
          ...(predictedDueDate ? { predictedDueDate } : {}),
        },
        vehicleId: part.vehicleId,
        entityId: part.id,
        usagePct,
      });
    }

    if (part.timeCycleMonths !== null && part.timeCycleMonths > 0 && part.lastServiceDate) {
      const lastService = new Date(part.lastServiceDate);
      const dueDate = new Date(lastService);
      dueDate.setMonth(dueDate.getMonth() + part.timeCycleMonths);
      const msDiff = dueDate.getTime() - now.getTime();
      const daysLeft = Math.ceil(msDiff / (1000 * 60 * 60 * 24));

      let timeLevel: AlertLevel | null = null;
      if (daysLeft < 0) {
        timeLevel = AL.URGENT;
      } else if (daysLeft <= settings.reminderWarningDays) {
        timeLevel = AL.WARNING;
      }

      if (timeLevel) {
        const existingPartAlert = alerts.find((a) => a.entityId === part.id && a.source === "part");
        const finalLevel = pickHighestLevel(timeLevel, existingPartAlert?.level ?? null);
        if (finalLevel && (!existingPartAlert || finalLevel !== existingPartAlert.level)) {
          if (existingPartAlert) {
            existingPartAlert.level = finalLevel;
            existingPartAlert.messageKey = PART_MESSAGE_KEYS[finalLevel];
            existingPartAlert.daysLeft = daysLeft;
            existingPartAlert.messageParams = {
              ...existingPartAlert.messageParams,
              daysLeft: Math.abs(daysLeft),
            };
          } else {
            alerts.push({
              level: timeLevel,
              source: "part",
              messageKey:
                timeLevel === AL.URGENT
                  ? "alerts.part_time_urgent"
                  : "alerts.part_time_warning",
              messageParams: {
                partName: part.name,
                daysLeft: Math.abs(daysLeft),
              },
              vehicleId: part.vehicleId,
              entityId: part.id,
              daysLeft,
            });
          }
        }
      }
    }
  }

  for (const reminder of reminders) {
    if (!reminder.active || reminder.completedAt) continue;
    const vehicle = vehicleMap.get(reminder.vehicleId);
    if (!vehicle) continue;

    if (reminder.kind === RK.DATE && reminder.dueDate && reminder.dueDate !== null) {
      const dueDate = new Date(reminder.dueDate);
      const msDiff = dueDate.getTime() - now.getTime();
      const daysLeft = Math.ceil(msDiff / (1000 * 60 * 60 * 24));

      let level: AlertLevel;
      if (daysLeft < 0) {
        level = AL.URGENT;
      } else if (daysLeft <= settings.reminderWarningDays) {
        level = AL.WARNING;
      } else {
        level = AL.INFO;
      }

      alerts.push({
        level,
        source: "reminder",
        messageKey: REMINDER_MESSAGE_KEYS[level],
        messageParams: {
          description: reminder.description,
          daysLeft: Math.abs(daysLeft),
        },
        vehicleId: reminder.vehicleId,
        entityId: reminder.id,
        daysLeft,
      });
    }

    if (reminder.kind === RK.USAGE && reminder.dueUsageValue !== null && reminder.dueUsageValue !== undefined) {
      const remaining = reminder.dueUsageValue - vehicle.currentUsage;
      const withinTenPct = remaining <= reminder.dueUsageValue * 0.1;

      let level: AlertLevel;
      if (remaining <= 0) {
        level = AL.URGENT;
      } else if (withinTenPct) {
        level = AL.WARNING;
      } else {
        level = AL.INFO;
      }

      alerts.push({
        level,
        source: "reminder",
        messageKey: REMINDER_USAGE_MESSAGE_KEYS[level],
        messageParams: {
          description: reminder.description,
          dueUsageValue: reminder.dueUsageValue,
          remaining: Math.max(0, remaining),
        },
        vehicleId: reminder.vehicleId,
        entityId: reminder.id,
      });
    }
  }

  return alerts;
}

// --- Category (Tracker) alert engine ---

export interface CategoryWorstPart {
  id: string;
  name: string;
  usagePct: number;
}

export interface CategoryAggregate {
  vehicleId: string;
  category: PartCategory;
  partCount: number;
  baselinedCount: number;
  usagePct: number | null;
  worstPart: CategoryWorstPart | null;
  earliestDueUsage: number | null;
  minDaysLeft: number | null;
  status: "ok" | "review_soon" | "urgent";
  /**
   * Manual part statuses propagated to the category (urgent wins, review_soon →
   * warning). Computed here so `computeCategoryAlerts` consumes it instead of
   * re-grouping the parts and re-scanning members.
   */
  manualStatusLevel: AlertLevel | null;
}

function groupPartsByRollupCategory(
  vehicles: AlertVehicle[],
  parts: AlertPart[],
): Map<string, AlertPart[]> {
  const vehicleMap = new Map<string, AlertVehicle>();
  for (const v of vehicles) {
    if (!v.deletedAt) vehicleMap.set(v.id, v);
  }

  const groups = new Map<string, AlertPart[]>();
  for (const part of parts) {
    // The very derivation isCategoryMember exposes, so the grouping and any
    // member-list payload can never disagree about who is in a bucket.
    const bucket = categoryBucketFor(part);
    if (bucket === null) continue;
    if (!vehicleMap.has(part.vehicleId)) continue;
    const key = `${part.vehicleId}:${bucket}`;
    const arr = groups.get(key);
    if (arr) arr.push(part);
    else groups.set(key, [part]);
  }
  return groups;
}

function categoryDaysLeft(part: AlertPart, now: Date): number | null {
  if (part.timeCycleMonths === null || part.timeCycleMonths <= 0 || !part.lastServiceDate) {
    return null;
  }
  const dueDate = new Date(part.lastServiceDate);
  dueDate.setMonth(dueDate.getMonth() + part.timeCycleMonths);
  return Math.ceil((dueDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

/** Manual statuses propagated to the category: urgent wins, else review_soon. */
function manualStatusLevelFor(members: AlertPart[]): AlertLevel | null {
  let level: AlertLevel | null = null;
  for (const part of members) {
    if (part.status === PS.URGENT) return AL.URGENT;
    if (part.status === PS.REVIEW_SOON) level = AL.WARNING;
  }
  return level;
}

function levelForUsagePct(usagePct: number, settings: AlertSettings): AlertLevel {
  if (usagePct >= settings.urgentThreshold) return AL.URGENT;
  if (usagePct >= settings.warningThreshold) return AL.WARNING;
  return AL.INFO;
}

function levelForDaysLeft(daysLeft: number, warningDays: number): AlertLevel | null {
  if (daysLeft < 0) return AL.URGENT;
  if (daysLeft <= warningDays) return AL.WARNING;
  return null;
}

/**
 * The tracked-category bucket a part belongs to, or null when it belongs to none
 * (soft-deleted). ONE derivation, consumed by both the grouping inside
 * `computeCategoryAggregates` and `isCategoryMember` below, so a payload that
 * lists a category's members cannot drift from the aggregate beside it.
 */
export function categoryBucketFor(
  part: Pick<AlertPart, "deletedAt" | "category">,
): PartCategory | null {
  if (part.deletedAt) return null;
  return rollupCategory(part.category);
}

/**
 * Membership test for one tracked-category bucket — the same key
 * `computeCategoryAggregates` groups by (`vehicleId:rollupCategory(category)`),
 * via `categoryBucketFor`. Exported so API payloads that list a category's
 * members cannot drift from the aggregate/severity rendered next to them.
 * Vehicle scoping is the caller's job (the engine groups per vehicle).
 */
export function isCategoryMember(part: AlertPart, category: PartCategory): boolean {
  return categoryBucketFor(part) === category;
}

/**
 * One part's usage as a fraction of its cycle, or null when it cannot be
 * computed: no positive cycle, no recorded baseline, or a NEGATIVE diff
 * (odometer correction, unit switch, out-of-order backfill). The engine excludes
 * those parts from the category average rather than averaging in a negative
 * percentage — callers rendering a single member must apply the same clamp or
 * the member contradicts the aggregate beside it.
 */
export function memberUsagePct(
  currentUsage: number,
  part: Pick<AlertPart, "cycleValue" | "usageAtLastService">,
): number | null {
  const { cycleValue, usageAtLastService } = part;
  if (cycleValue === null || cycleValue <= 0 || usageAtLastService === null) return null;
  const diff = currentUsage - usageAtLastService;
  return diff >= 0 ? diff / cycleValue : null;
}

export function computeCategoryAggregates(
  vehicles: AlertVehicle[],
  parts: AlertPart[],
  settings: AlertSettings,
  now: Date,
): CategoryAggregate[] {
  const vehicleMap = new Map<string, AlertVehicle>();
  for (const v of vehicles) {
    if (!v.deletedAt) vehicleMap.set(v.id, v);
  }

  const aggregates: CategoryAggregate[] = [];
  for (const [key, members] of groupPartsByRollupCategory(vehicles, parts)) {
    const sep = key.indexOf(":");
    const vehicleId = key.slice(0, sep);
    const category = key.slice(sep + 1) as PartCategory;
    const vehicle = vehicleMap.get(vehicleId);
    if (!vehicle) continue;

    const usagePcts: { part: AlertPart; usagePct: number }[] = [];
    let baselinedCount = 0;
    let earliestDueUsage: number | null = null;
    let minDaysLeft: number | null = null;

    for (const part of members) {
      const { cycleValue, usageAtLastService } = part;
      if (cycleValue !== null && cycleValue > 0 && usageAtLastService !== null) {
        baselinedCount += 1;
        const dueUsage = usageAtLastService + cycleValue;
        if (earliestDueUsage === null || dueUsage < earliestDueUsage) earliestDueUsage = dueUsage;
        // Shared clamp, so any per-member payload rendered next to this average
        // (e.g. the alert-detail category members) cannot disagree with it.
        const pct = memberUsagePct(vehicle.currentUsage, part);
        if (pct !== null) usagePcts.push({ part, usagePct: pct });
      }
      const daysLeft = categoryDaysLeft(part, now);
      if (daysLeft !== null && (minDaysLeft === null || daysLeft < minDaysLeft)) {
        minDaysLeft = daysLeft;
      }
    }

    let usagePct: number | null = null;
    let worstPart: CategoryWorstPart | null = null;
    if (usagePcts.length > 0) {
      let sum = 0;
      let worst = usagePcts[0];
      for (const u of usagePcts) {
        sum += u.usagePct;
        if (u.usagePct > worst.usagePct) worst = u;
      }
      usagePct = sum / usagePcts.length;
      worstPart = { id: worst.part.id, name: worst.part.name, usagePct: worst.usagePct };
    }

    const manualStatusLevel = manualStatusLevelFor(members);
    let severity = 0;
    if (usagePct !== null) {
      if (usagePct >= settings.urgentThreshold) severity = 2;
      else if (usagePct >= settings.warningThreshold) severity = 1;
    }
    if (minDaysLeft !== null) {
      if (minDaysLeft < 0) severity = 2;
      else if (minDaysLeft <= settings.reminderWarningDays && severity < 2) severity = 1;
    }
    if (manualStatusLevel === AL.URGENT) severity = 2;
    else if (manualStatusLevel !== null && severity < 2) severity = Math.max(severity, 1);

    aggregates.push({
      vehicleId,
      category,
      partCount: members.length,
      baselinedCount,
      usagePct,
      worstPart,
      earliestDueUsage,
      minDaysLeft,
      status: severityToStatus(severity),
      manualStatusLevel,
    });
  }
  return aggregates;
}

export function computeCategoryAlerts(
  vehicles: AlertVehicle[],
  parts: AlertPart[],
  settings: AlertSettings,
  now: Date,
  odometerReadings: OdometerReadingForAlert[] = [],
): Alert[] {
  const aggregates = computeCategoryAggregates(vehicles, parts, settings, now);
  if (aggregates.length === 0) return [];

  const vehicleMap = new Map<string, AlertVehicle>();
  for (const v of vehicles) {
    if (!v.deletedAt) vehicleMap.set(v.id, v);
  }

  const readingsByVehicle = new Map<string, OdometerReadingForAlert[]>();
  for (const r of odometerReadings) {
    const arr = readingsByVehicle.get(r.vehicleId) ?? [];
    arr.push(r);
    readingsByVehicle.set(r.vehicleId, arr);
  }

  const alerts: Alert[] = [];
  for (const agg of aggregates) {
    const usageLevel: AlertLevel | null =
      agg.usagePct === null ? null : levelForUsagePct(agg.usagePct, settings);

    const timeLevel: AlertLevel | null =
      agg.minDaysLeft === null
        ? null
        : levelForDaysLeft(agg.minDaysLeft, settings.reminderWarningDays);

    const level = pickHighestLevel(pickHighestLevel(usageLevel, timeLevel), agg.manualStatusLevel);
    if (!level) continue;

    const timeRank = timeLevel ? levelRank(timeLevel) : 0;
    const otherRank = Math.max(
      usageLevel ? levelRank(usageLevel) : 0,
      agg.manualStatusLevel ? levelRank(agg.manualStatusLevel) : 0,
    );
    const timeDriven = timeLevel !== null && timeRank > otherRank;

    let messageKey: string;
    if (timeDriven) {
      messageKey =
        level === AL.URGENT ? "alerts.category_time_urgent" : "alerts.category_time_warning";
    } else if (level === AL.URGENT) {
      messageKey = "alerts.category_urgent";
    } else if (level === AL.WARNING) {
      messageKey = "alerts.category_warning";
    } else {
      messageKey = "alerts.category_info";
    }

    const messageParams: Record<string, string | number> = {
      category: agg.category,
      partCount: agg.partCount,
      usagePct: agg.usagePct !== null ? Math.round(agg.usagePct * 100) : 0,
    };
    if (agg.worstPart) messageParams.worstPartName = agg.worstPart.name;
    if (timeLevel !== null && agg.minDaysLeft !== null) {
      messageParams.daysLeft = Math.abs(agg.minDaysLeft);
    }

    const vehicle = vehicleMap.get(agg.vehicleId);
    if (vehicle && agg.earliestDueUsage !== null) {
      const avgDaily = computeAvgDailyUsage(readingsByVehicle.get(agg.vehicleId) ?? [], now);
      if (avgDaily !== null && avgDaily > 0) {
        const remaining = agg.earliestDueUsage - vehicle.currentUsage;
        if (remaining > 0) {
          const daysUntil = remaining / avgDaily;
          const dueDate = new Date(now);
          dueDate.setDate(dueDate.getDate() + Math.round(daysUntil));
          messageParams.predictedDueDate = dueDate.toISOString().slice(0, 10);
        }
      }
    }

    alerts.push({
      level,
      source: "category",
      messageKey,
      messageParams,
      vehicleId: agg.vehicleId,
      entityId: `${agg.vehicleId}:${agg.category}`,
      ...(timeLevel !== null && agg.minDaysLeft !== null ? { daysLeft: agg.minDaysLeft } : {}),
      ...(agg.usagePct !== null ? { usagePct: agg.usagePct } : {}),
    });
  }
  return alerts;
}

/** Severity rank → status label (0 = ok, 1 = review_soon, 2 = urgent). */
function severityToStatus(severity: number): "urgent" | "review_soon" | "ok" {
  if (severity >= 2) return "urgent";
  if (severity === 1) return "review_soon";
  return "ok";
}

function levelRank(level: AlertLevel): number {
  return LEVEL_RANK[level];
}

function pickHighestLevel(a: AlertLevel | null, b: AlertLevel | null): AlertLevel | null {
  const va = a ? LEVEL_RANK[a] : 0;
  const vb = b ? LEVEL_RANK[b] : 0;
  if (va >= vb) return a;
  return b;
}

export function computeVehicleStatus(
  vehicleId: string,
  alerts: Alert[],
): "red" | "yellow" | "green" {
  const vehicleAlerts = alerts.filter((a) => a.vehicleId === vehicleId);
  if (vehicleAlerts.some((a) => a.level === AL.URGENT)) return "red";
  if (vehicleAlerts.some((a) => a.level === AL.WARNING)) return "yellow";
  return "green";
}
