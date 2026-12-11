import { describe, it, expect } from "vitest";
import {
  computeCategoryAggregates,
  computeCategoryAlerts,
  computeAlerts,
  categoryBucketFor,
  isCategoryMember,
  memberUsagePct,
} from "../alerts.js";
import type {
  AlertVehicle,
  AlertPart,
  AlertSettings,
} from "../alerts.js";
import {
  PartCategory,
  PartStatus,
  AlertLevel,
} from "../enums.js";
import { TRACKED_CATEGORIES, TRACKER_EXCLUDED, rollupCategory } from "../classify.js";

const DEFAULT_SETTINGS: AlertSettings = {
  urgentThreshold: 1.1,
  warningThreshold: 0.85,
  reminderWarningDays: 14,
};

const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";

const now = new Date("2026-08-01T12:00:00Z");

function vehicle(overrides: Partial<AlertVehicle> = {}): AlertVehicle {
  return {
    id: V1,
    orgId: "org1",
    currentUsage: 50000,
    unit: "km",
    deletedAt: null,
    ...overrides,
  };
}

function part(overrides: Partial<AlertPart> = {}): AlertPart {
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

describe("TRACKED_CATEGORIES", () => {
  it("has 15 categories and excludes rv_systems", () => {
    expect(TRACKED_CATEGORIES).toHaveLength(15);
    expect(TRACKED_CATEGORIES).not.toContain(PartCategory.RV_SYSTEMS);
    expect(TRACKER_EXCLUDED).toEqual([PartCategory.RV_SYSTEMS]);
  });

  it("rollupCategory folds rv_systems into other", () => {
    expect(rollupCategory(PartCategory.RV_SYSTEMS)).toBe(PartCategory.OTHER);
    expect(rollupCategory(PartCategory.BRAKES)).toBe(PartCategory.BRAKES);
  });
});

describe("computeCategoryAggregates", () => {
  it("averages member usagePcts within a category", () => {
    // p1: (50000-20000)/40000 = 0.75 ; p2: (50000-30000)/50000 = 0.4 → avg 0.575
    const aggregates = computeCategoryAggregates(
      [vehicle()],
      [
        part(),
        part({ id: "p2", name: "Brake Rotors", cycleValue: 50000, usageAtLastService: 30000 }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates).toHaveLength(1);
    const agg = aggregates[0];
    expect(agg?.category).toBe(PartCategory.BRAKES);
    expect(agg?.partCount).toBe(2);
    expect(agg?.baselinedCount).toBe(2);
    expect(agg?.usagePct).toBeCloseTo(0.575);
    expect(agg?.worstPart?.id).toBe("p1");
    expect(agg?.status).toBe("ok");
  });

  it("computes one aggregate per (vehicle, category)", () => {
    const aggregates = computeCategoryAggregates(
      [vehicle(), vehicle({ id: V2, currentUsage: 60000 })],
      [
        part(),
        part({ id: "p2", category: PartCategory.HOSES, cycleValue: null, usageAtLastService: null }),
        part({ id: "p3", vehicleId: V2, category: PartCategory.BRAKES }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates).toHaveLength(3);
    const byKey = new Map(aggregates.map((a) => [`${a.vehicleId}:${a.category}`, a]));
    expect(byKey.get(`${V1}:${PartCategory.BRAKES}`)?.usagePct).toBeCloseTo(0.75);
    expect(byKey.get(`${V1}:${PartCategory.HOSES}`)?.usagePct).toBeNull();
    expect(byKey.get(`${V2}:${PartCategory.BRAKES}`)?.usagePct).toBeCloseTo(1.0);
  });

  it("folds rv_systems parts into other", () => {
    const aggregates = computeCategoryAggregates(
      [vehicle()],
      [part({ category: PartCategory.RV_SYSTEMS, name: "Sewer Hose" })],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates).toHaveLength(1);
    expect(aggregates[0]?.category).toBe(PartCategory.OTHER);
  });

  it("excludes negative-diff members from the average but keeps them counted", () => {
    // p2 baseline above current usage (rebuilt before its cycle) → excluded from average
    const aggregates = computeCategoryAggregates(
      [vehicle()],
      [
        part(),
        part({ id: "p2", name: "New Pads", cycleValue: 10000, usageAtLastService: 55000 }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates).toHaveLength(1);
    const agg = aggregates[0];
    expect(agg?.partCount).toBe(2);
    expect(agg?.baselinedCount).toBe(2);
    expect(agg?.usagePct).toBeCloseTo(0.75); // only p1 contributes
  });

  it("derives earliestDueUsage and minDaysLeft across members", () => {
    const aggregates = computeCategoryAggregates(
      [vehicle()],
      [
        part({ usageAtLastService: 20000, cycleValue: 40000 }), // due 60000
        part({ id: "p2", cycleValue: 20000, usageAtLastService: 25000 }), // due 45000
        part({
          id: "p3",
          cycleValue: null,
          usageAtLastService: null,
          timeCycleMonths: 12,
          lastServiceDate: "2025-09-01", // due 2026-09-01 → 31 days left
        }),
        part({
          id: "p4",
          cycleValue: null,
          usageAtLastService: null,
          timeCycleMonths: 6,
          lastServiceDate: "2026-03-15", // due 2026-09-15 → 45 days left
        }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    const agg = aggregates[0];
    expect(agg?.earliestDueUsage).toBe(45000);
    expect(agg?.minDaysLeft).toBe(31);
  });

  it("marks review_soon when the average crosses the warning threshold", () => {
    // avg = 0.9 (>= 0.85 warning, < 1.1 urgent)
    const aggregates = computeCategoryAggregates(
      [vehicle({ currentUsage: 57000 })],
      [part()],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates[0]?.usagePct).toBeCloseTo(0.925);
    expect(aggregates[0]?.status).toBe("review_soon");
  });

  it("marks urgent when the average crosses the urgent threshold", () => {
    const aggregates = computeCategoryAggregates(
      [vehicle({ currentUsage: 65000 })],
      [part()],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates[0]?.usagePct).toBeCloseTo(1.125);
    expect(aggregates[0]?.status).toBe("urgent");
  });

  it("propagates manual member overrides (urgent and review_soon)", () => {
    const aggregates = computeCategoryAggregates(
      [vehicle()],
      [
        part({ status: PartStatus.URGENT, cycleValue: null, usageAtLastService: null }),
        part({ id: "p2", status: PartStatus.REVIEW_SOON, cycleValue: null, usageAtLastService: null }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates[0]?.status).toBe("urgent");
    // The propagated level is part of the aggregate, consumed by
    // computeCategoryAlerts without a second grouping/scan pass.
    expect(aggregates[0]?.manualStatusLevel).toBe(AlertLevel.URGENT);

    const review = computeCategoryAggregates(
      [vehicle()],
      [part({ status: PartStatus.REVIEW_SOON, cycleValue: null, usageAtLastService: null })],
      DEFAULT_SETTINGS,
      now,
    );
    expect(review[0]?.status).toBe("review_soon");
    expect(review[0]?.manualStatusLevel).toBe(AlertLevel.WARNING);
  });

  it("skips deleted parts and deleted vehicles", () => {
    const aggregates = computeCategoryAggregates(
      [vehicle(), vehicle({ id: V2, deletedAt: "2026-01-01T00:00:00Z" })],
      [
        part({ deletedAt: "2026-01-01T00:00:00Z" }),
        part({ id: "p2", vehicleId: V2 }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggregates).toHaveLength(0);
  });
});

describe("computeCategoryAlerts", () => {
  it("emits info alerts for healthy baselined categories with composite identity", () => {
    const alerts = computeCategoryAlerts([vehicle()], [part()], DEFAULT_SETTINGS, now);
    expect(alerts).toHaveLength(1);
    const alert = alerts[0];
    expect(alert?.source).toBe("category");
    expect(alert?.entityId).toBe(`${V1}:${PartCategory.BRAKES}`);
    expect(alert?.level).toBe(AlertLevel.INFO);
    expect(alert?.messageKey).toBe("alerts.category_info");
    expect(alert?.messageParams.category).toBe(PartCategory.BRAKES);
    expect(alert?.messageParams.partCount).toBe(1);
    expect(alert?.usagePct).toBeCloseTo(0.75);
  });

  it("emits warning/urgent when the average crosses org thresholds", () => {
    const warning = computeCategoryAlerts(
      [vehicle({ currentUsage: 57000 })],
      [part()],
      DEFAULT_SETTINGS,
      now,
    );
    expect(warning[0]?.level).toBe(AlertLevel.WARNING);
    expect(warning[0]?.messageKey).toBe("alerts.category_warning");
    expect(warning[0]?.messageParams.worstPartName).toBe("Brake Pads");

    const urgent = computeCategoryAlerts(
      [vehicle({ currentUsage: 65000 })],
      [part()],
      DEFAULT_SETTINGS,
      now,
    );
    expect(urgent[0]?.level).toBe(AlertLevel.URGENT);
    expect(urgent[0]?.messageKey).toBe("alerts.category_urgent");
  });

  it("uses the time message when the earliest time cycle dominates", () => {
    // time overdue (due 2026-07-15), usage info → time-driven urgent
    const alerts = computeCategoryAlerts(
      [vehicle()],
      [
        part({
          cycleValue: null,
          usageAtLastService: null,
          timeCycleMonths: 12,
          lastServiceDate: "2025-07-15",
        }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.level).toBe(AlertLevel.URGENT);
    expect(alerts[0]?.messageKey).toBe("alerts.category_time_urgent");
    expect(alerts[0]?.messageParams.daysLeft).toBeGreaterThan(0);
    expect(alerts[0]?.daysLeft).toBeLessThan(0);
  });

  it("upgrades the level when time is more severe than usage", () => {
    // usage avg 0.75 (info) + time within warning window (warning) → warning, time-driven
    const alerts = computeCategoryAlerts(
      [vehicle()],
      [
        part({
          timeCycleMonths: 12,
          lastServiceDate: "2025-07-25", // due 2026-07-25 → overdue
        }),
      ],
      DEFAULT_SETTINGS,
      now,
    );
    expect(alerts[0]?.level).toBe(AlertLevel.URGENT);
    expect(alerts[0]?.messageKey).toBe("alerts.category_time_urgent");
  });

  it("propagates manual overrides into alert level", () => {
    const alerts = computeCategoryAlerts(
      [vehicle()],
      [part({ status: PartStatus.URGENT, cycleValue: null, usageAtLastService: null })],
      DEFAULT_SETTINGS,
      now,
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.level).toBe(AlertLevel.URGENT);
    expect(alerts[0]?.messageKey).toBe("alerts.category_urgent");
  });

  it("emits nothing for categories without baselines, time cycles, or overrides", () => {
    const alerts = computeCategoryAlerts(
      [vehicle()],
      [part({ cycleValue: null, usageAtLastService: null })],
      DEFAULT_SETTINGS,
      now,
    );
    expect(alerts).toHaveLength(0);
  });

  it("does not emit per-part alerts itself (reminder alerts remain in computeAlerts)", () => {
    const categoryAlerts = computeCategoryAlerts([vehicle()], [part()], DEFAULT_SETTINGS, now);
    expect(categoryAlerts.every((a) => a.source === "category")).toBe(true);

    const mixed = computeAlerts([vehicle()], [part()], [], DEFAULT_SETTINGS, now);
    expect(mixed.some((a) => a.source === "part")).toBe(true);
  });

  it("predicts a due date from earliestDueUsage and odometer readings", () => {
    const alerts = computeCategoryAlerts(
      [vehicle()],
      [part()],
      DEFAULT_SETTINGS,
      now,
      [
        { vehicleId: V1, value: 49000, readingDate: "2026-07-01" },
        { vehicleId: V1, value: 50000, readingDate: "2026-07-31" }, // 1000 km / 30 days
      ],
    );
    const predicted = alerts[0]?.messageParams.predictedDueDate;
    expect(typeof predicted).toBe("string");
    // remaining 10000 km at ~33.3 km/day ≈ 300 days
    const expected = new Date(now);
    expected.setDate(expected.getDate() + Math.round(10000 / (1000 / 30)));
    expect(predicted).toBe(expected.toISOString().slice(0, 10));
  });
});

describe("category member helpers (single source for member payloads)", () => {
  it("isCategoryMember matches the aggregate's grouping, including the rv_systems rollup", () => {
    expect(isCategoryMember(part({ category: PartCategory.BRAKES }), PartCategory.BRAKES)).toBe(true);
    expect(isCategoryMember(part({ category: PartCategory.BRAKES }), PartCategory.COOLING)).toBe(false);
    // rv_systems folds into other, so it is a member of `other` and of nothing else
    expect(isCategoryMember(part({ category: PartCategory.RV_SYSTEMS }), PartCategory.OTHER)).toBe(true);
    expect(isCategoryMember(part({ category: PartCategory.RV_SYSTEMS }), PartCategory.RV_SYSTEMS)).toBe(false);
    // soft-deleted parts are excluded, exactly as the grouping excludes them
    expect(
      isCategoryMember(
        part({ category: PartCategory.BRAKES, deletedAt: "2026-08-01T00:00:00.000Z" }),
        PartCategory.BRAKES,
      ),
    ).toBe(false);
  });

  it("memberUsagePct returns exactly the value the aggregate averages", () => {
    const v = vehicle({ currentUsage: 50000 });
    const p = part({ category: PartCategory.BRAKES, cycleValue: 40000, usageAtLastService: 20000 });
    expect(memberUsagePct(v.currentUsage, p)).toBe(0.75);
    const agg = computeCategoryAggregates([v], [p], DEFAULT_SETTINGS, now)[0];
    expect(agg?.usagePct).toBe(memberUsagePct(v.currentUsage, p));
  });

  it("excludes negative diffs (odometer correction / unit switch / out-of-order backfill)", () => {
    const v = vehicle({ currentUsage: 10000 });
    const p = part({ category: PartCategory.BRAKES, cycleValue: 40000, usageAtLastService: 20000 });
    expect(memberUsagePct(v.currentUsage, p)).toBeNull();
    const agg = computeCategoryAggregates([v], [p], DEFAULT_SETTINGS, now)[0];
    expect(agg?.usagePct).toBeNull();
    // still baselined: the baseline counts, only the average skips it
    expect(agg?.baselinedCount).toBe(1);
  });

  it("is null without a positive cycle or without a baseline", () => {
    expect(memberUsagePct(50000, part({ cycleValue: null, usageAtLastService: 20000 }))).toBeNull();
    expect(memberUsagePct(50000, part({ cycleValue: 0, usageAtLastService: 20000 }))).toBeNull();
    expect(memberUsagePct(50000, part({ cycleValue: 40000, usageAtLastService: null }))).toBeNull();
  });

  it("treats a zero baseline as a REAL baseline (Prisma Decimal(0) is not null)", () => {
    // Regression guard for falsy-vs-null Decimal mapping: usageAtLastService 0
    // means "serviced at odometer 0" (a new fleet vehicle baselined at delivery),
    // so the part IS baselined and its usage is the whole current distance.
    // Engine and any per-member payload must agree on that.
    const v = vehicle({ currentUsage: 150000 });
    const p = part({ category: PartCategory.BRAKES, cycleValue: 5000, usageAtLastService: 0 });
    expect(memberUsagePct(v.currentUsage, p)).toBe(30);
    const agg = computeCategoryAggregates([v], [p], DEFAULT_SETTINGS, now)[0];
    expect(agg?.usagePct).toBe(30);
    expect(agg?.baselinedCount).toBe(1);
  });

  it("categoryBucketFor is the single derivation behind membership AND grouping", () => {
    expect(categoryBucketFor(part({ category: PartCategory.BRAKES }))).toBe(PartCategory.BRAKES);
    // rv_systems folds into other, so it buckets (and is a member) there
    expect(categoryBucketFor(part({ category: PartCategory.RV_SYSTEMS }))).toBe(PartCategory.OTHER);
    expect(categoryBucketFor(part({ deletedAt: "2026-08-01T00:00:00.000Z" }))).toBeNull();
    // …and a soft-deleted part therefore lands in no aggregate at all
    const aggs = computeCategoryAggregates(
      [vehicle()],
      [part({ category: PartCategory.BRAKES, deletedAt: "2026-08-01T00:00:00.000Z" })],
      DEFAULT_SETTINGS,
      now,
    );
    expect(aggs).toHaveLength(0);
  });
});
