#!/usr/bin/env node
/**
 * Generate the golden fixture used by the Spark SQL parity notebook.
 *
 * The oracle is the real TypeScript engine in `packages/shared`, not a
 * re-implementation: build the shared package first, then run this script.
 * Every case exercises one branch of `computeAlerts`,
 * `computeCategoryAggregates` and `computeCategoryAlerts`.
 *
 *   pnpm --filter @mai/shared build
 *   node databricks/tools/generate_alert_fixtures.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  computeAlerts,
  computeCategoryAggregates,
  computeCategoryAlerts,
  computeVehicleStatus,
} from "../../packages/shared/dist/alerts.js";
import {
  PartCategory,
  PartStatus,
  ReminderKind,
  Recurrence,
} from "../../packages/shared/dist/enums.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "..", "fixtures", "alert_engine_cases.json");

const SETTINGS = {
  urgentThreshold: 1.1,
  warningThreshold: 0.85,
  reminderWarningDays: 14,
};

const NOW = "2026-08-01T12:00:00Z";
const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";

function vehicle(overrides = {}) {
  return {
    id: V1,
    orgId: "org1",
    currentUsage: 50000,
    unit: "km",
    deletedAt: null,
    ...overrides,
  };
}

function part(overrides = {}) {
  return {
    id: "p1",
    orgId: "org1",
    vehicleId: V1,
    name: "Brake Pads",
    category: PartCategory.BRAKES,
    status: PartStatus.OK,
    cycleValue: 40000,
    usageAtLastService: 20000,
    timeCycleMonths: null,
    lastServiceDate: null,
    deletedAt: null,
    ...overrides,
  };
}

function reminder(overrides = {}) {
  return {
    id: "r1",
    orgId: "org1",
    vehicleId: V1,
    description: "Oil change",
    kind: ReminderKind.DATE,
    dueDate: "2026-08-15",
    recurrence: Recurrence.ANNUAL,
    dueUsageValue: null,
    recurEveryValue: null,
    active: true,
    completedAt: null,
    ...overrides,
  };
}

/**
 * `ord` keeps the input order explicit. The TypeScript engine iterates the
 * arrays in insertion order; Spark has no order unless one is carried, which
 * matters for worst-part tie-breaking.
 */
function withOrdinal(items) {
  return items.map((item, index) => ({ ...item, ord: index }));
}

function caseOf({ id, description, vehicles, parts, reminders, readings = [], now = NOW }) {
  const nowDate = new Date(now);
  const alerts = computeAlerts(
    vehicles,
    parts,
    reminders,
    SETTINGS,
    nowDate,
    readings,
  );
  const categoryAggregates = computeCategoryAggregates(
    vehicles,
    parts,
    SETTINGS,
    nowDate,
  );
  const categoryAlerts = computeCategoryAlerts(
    vehicles,
    parts,
    SETTINGS,
    nowDate,
    readings,
  );
  return {
    id,
    description,
    now,
    settings: SETTINGS,
    vehicles: withOrdinal(vehicles),
    parts: withOrdinal(parts),
    reminders: withOrdinal(reminders),
    odometerReadings: withOrdinal(readings),
    expected: {
      alerts,
      categoryAggregates,
      categoryAlerts,
      vehicleStatus: Object.fromEntries(
        vehicles.map((v) => [
          v.id,
          computeVehicleStatus(v.id, [...alerts, ...categoryAlerts]),
        ]),
      ),
    },
  };
}

const cases = [];

// ── Part usage ────────────────────────────────────────────────────────────────
cases.push(
  caseOf({
    id: "part-usage-urgent",
    description: "usage_pct exactly at the urgent threshold (1.1)",
    vehicles: [vehicle({ currentUsage: 11000 })],
    parts: [part({ cycleValue: 10000, usageAtLastService: 0 })],
    reminders: [],
  }),
  caseOf({
    id: "part-usage-warning",
    description: "usage_pct between warning (0.85) and urgent (1.1)",
    vehicles: [vehicle({ currentUsage: 9000 })],
    parts: [part({ cycleValue: 10000, usageAtLastService: 0 })],
    reminders: [],
  }),
  caseOf({
    id: "part-usage-info",
    description: "healthy baselined part still emits an info alert",
    vehicles: [vehicle({ currentUsage: 5000 })],
    parts: [part({ cycleValue: 10000, usageAtLastService: 0 })],
    reminders: [],
  }),
  caseOf({
    id: "part-negative-diff",
    description: "odometer correction: a negative diff emits no usage alert",
    vehicles: [vehicle({ currentUsage: 40000 })],
    parts: [part({ cycleValue: 10000, usageAtLastService: 50000 })],
    reminders: [],
  }),
  caseOf({
    id: "part-usage-zero-cycle",
    description: "cycleValue 0 never produces a usage alert",
    vehicles: [vehicle({ currentUsage: 40000 })],
    parts: [part({ cycleValue: 0, usageAtLastService: 0 })],
    reminders: [],
  }),
);

// ── Manual status override ───────────────────────────────────────────────────
cases.push(
  caseOf({
    id: "part-manual-urgent",
    description: "manual status urgent overrides a healthy usage percentage",
    vehicles: [vehicle({ currentUsage: 1000 })],
    parts: [
      part({
        cycleValue: 10000,
        usageAtLastService: 0,
        status: PartStatus.URGENT,
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "part-manual-review",
    description: "manual status review_soon maps to warning",
    vehicles: [vehicle({ currentUsage: 1000 })],
    parts: [
      part({
        cycleValue: 10000,
        usageAtLastService: 0,
        status: PartStatus.REVIEW_SOON,
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "part-manual-urgent-vs-usage-warning",
    description: "highest of usage and manual status wins (urgent)",
    vehicles: [vehicle({ currentUsage: 9000 })],
    parts: [
      part({
        cycleValue: 10000,
        usageAtLastService: 0,
        status: PartStatus.URGENT,
      }),
    ],
    reminders: [],
  }),
);

// ── Time cycles ──────────────────────────────────────────────────────────────
cases.push(
  caseOf({
    id: "part-time-overdue",
    description: "a time-only part 13 months past service is urgent",
    vehicles: [vehicle()],
    parts: [
      part({
        cycleValue: null,
        usageAtLastService: null,
        timeCycleMonths: 12,
        lastServiceDate: "2024-07-01",
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "part-time-warning-merge",
    description: "time warning upgrades a usage info alert and adds daysLeft",
    vehicles: [vehicle({ currentUsage: 1000 })],
    parts: [
      part({
        cycleValue: 10000,
        usageAtLastService: 0,
        timeCycleMonths: 12,
        lastServiceDate: "2025-08-10",
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "part-time-same-level",
    description: "equal usage and time levels keep the usage alert without daysLeft",
    vehicles: [vehicle({ currentUsage: 9000 })],
    parts: [
      part({
        cycleValue: 10000,
        usageAtLastService: 0,
        timeCycleMonths: 12,
        lastServiceDate: "2025-08-10",
      }),
    ],
    reminders: [],
  }),
);

// ── Predicted due dates from odometer readings ───────────────────────────────
cases.push(
  caseOf({
    id: "part-predicted-due",
    description: "90-day reading window yields a predicted due date",
    vehicles: [vehicle({ currentUsage: 9000 })],
    parts: [part({ cycleValue: 10000, usageAtLastService: 0 })],
    reminders: [],
    readings: [
      { vehicleId: V1, value: 0, readingDate: "2026-05-15" },
      { vehicleId: V1, value: 9000, readingDate: "2026-07-31" },
    ],
  }),
  caseOf({
    id: "part-predicted-due-ignored",
    description: "readings older than 90 days are excluded",
    vehicles: [vehicle({ currentUsage: 9000 })],
    parts: [part({ cycleValue: 10000, usageAtLastService: 0 })],
    reminders: [],
    readings: [
      { vehicleId: V1, value: 0, readingDate: "2026-01-01" },
      { vehicleId: V1, value: 9000, readingDate: "2026-07-31" },
    ],
  }),
);

// ── Reminders ────────────────────────────────────────────────────────────────
cases.push(
  caseOf({
    id: "reminders-date-and-usage",
    description: "date reminders at all three levels plus usage reminders at all three levels",
    vehicles: [vehicle({ currentUsage: 50000 })],
    parts: [],
    reminders: [
      reminder({ id: "r-over", dueDate: "2026-07-15" }),
      reminder({ id: "r-warn", dueDate: "2026-08-10" }),
      reminder({ id: "r-info", dueDate: "2026-12-01" }),
      reminder({ id: "r-null-date", dueDate: null }),
      reminder({
        id: "r-usage-over",
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: 45000,
        recurEveryValue: 10000,
      }),
      reminder({
        id: "r-usage-warn",
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: 52000,
        recurEveryValue: 10000,
      }),
      reminder({
        id: "r-usage-info",
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: 80000,
        recurEveryValue: 10000,
      }),
      reminder({
        id: "r-usage-null",
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: null,
      }),
      reminder({ id: "r-inactive", dueDate: "2026-07-01", active: false }),
      reminder({
        id: "r-completed",
        dueDate: "2026-07-01",
        completedAt: "2026-07-01T00:00:00Z",
      }),
    ],
  }),
);

// ── Deleted rows ─────────────────────────────────────────────────────────────
cases.push(
  caseOf({
    id: "deleted-rows",
    description: "soft-deleted parts and vehicles are skipped everywhere",
    vehicles: [
      vehicle(),
      vehicle({ id: V2, deletedAt: "2026-01-01T00:00:00Z" }),
    ],
    parts: [
      part({ deletedAt: "2026-01-01T00:00:00Z" }),
      part({ id: "p2", vehicleId: V2 }),
    ],
    reminders: [],
  }),
);

// ── Category aggregates and alerts ──────────────────────────────────────────
cases.push(
  caseOf({
    id: "category-average",
    description: "two brake parts average to 0.575 and emit an info category alert",
    vehicles: [vehicle()],
    parts: [
      part(),
      part({
        id: "p2",
        name: "Brake Rotors",
        cycleValue: 50000,
        usageAtLastService: 30000,
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "category-negative-excluded",
    description: "a negative member is counted but excluded from the average",
    vehicles: [vehicle()],
    parts: [
      part(),
      part({
        id: "p2",
        name: "New Pads",
        cycleValue: 10000,
        usageAtLastService: 55000,
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "category-rv-rollup",
    description: "rv_systems folds into the other bucket",
    vehicles: [vehicle()],
    parts: [
      part({
        id: "p-rv",
        name: "Sewer Hose",
        category: PartCategory.RV_SYSTEMS,
        cycleValue: 10000,
        usageAtLastService: 0,
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "category-multi-vehicle",
    description: "one aggregate per vehicle and category",
    vehicles: [vehicle(), vehicle({ id: V2, currentUsage: 60000 })],
    parts: [
      part(),
      part({
        id: "p2",
        category: PartCategory.HOSES,
        cycleValue: null,
        usageAtLastService: null,
      }),
      part({ id: "p3", vehicleId: V2 }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "category-time-driven",
    description: "an overdue time cycle drives a category_time_urgent alert",
    vehicles: [vehicle()],
    parts: [
      part({
        cycleValue: null,
        usageAtLastService: null,
        timeCycleMonths: 12,
        lastServiceDate: "2025-07-15",
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "category-manual",
    description: "a manual urgent member propagates to the category",
    vehicles: [vehicle()],
    parts: [
      part({
        cycleValue: null,
        usageAtLastService: null,
        status: PartStatus.URGENT,
      }),
    ],
    reminders: [],
  }),
  caseOf({
    id: "category-predicted-due",
    description: "earliest due usage plus readings yields a predicted category date",
    vehicles: [vehicle()],
    parts: [part()],
    reminders: [],
    readings: [
      { vehicleId: V1, value: 49000, readingDate: "2026-07-01" },
      { vehicleId: V1, value: 50000, readingDate: "2026-07-31" },
    ],
  }),
  caseOf({
    id: "category-no-baseline",
    description: "a category with no baseline, time cycle, or override emits nothing",
    vehicles: [vehicle()],
    parts: [
      part({ cycleValue: null, usageAtLastService: null }),
    ],
    reminders: [],
  }),
);

// ── Mixed end-to-end ────────────────────────────────────────────────────────
cases.push(
  caseOf({
    id: "mixed-end-to-end",
    description: "one vehicle with part, reminder, and category alerts together",
    vehicles: [vehicle({ currentUsage: 57000 })],
    parts: [
      part({ id: "oil", name: "Engine Oil", category: PartCategory.ENGINE, cycleValue: 5000, usageAtLastService: 50000 }),
      part({ id: "brakes", name: "Brake Pads", category: PartCategory.BRAKES, cycleValue: 40000, usageAtLastService: 20000 }),
      part({
        id: "battery",
        name: "12V Battery",
        category: PartCategory.BATTERY,
        cycleValue: null,
        usageAtLastService: null,
        timeCycleMonths: 36,
        lastServiceDate: "2023-08-01",
      }),
    ],
    reminders: [
      reminder({ id: "inspection", description: "State inspection", dueDate: "2026-07-20" }),
      reminder({
        id: "tires",
        description: "Rotate tires",
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: 58000,
        recurEveryValue: 10000,
      }),
    ],
    readings: [
      { vehicleId: V1, value: 54000, readingDate: "2026-06-15" },
      { vehicleId: V1, value: 57000, readingDate: "2026-07-30" },
    ],
  }),
);

const payload = {
  generatedBy: "databricks/tools/generate_alert_fixtures.mjs",
  oracle: "packages/shared/src/alerts.ts",
  settings: SETTINGS,
  cases,
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(payload, null, 2) + "\n");
console.log(`WROTE | ${OUT} | cases=${cases.length}`);
