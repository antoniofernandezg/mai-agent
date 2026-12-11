import { describe, it, expect } from "vitest";
import { computeAlerts, computeVehicleStatus } from "../alerts.js";
import type {
  AlertVehicle,
  AlertPart,
  AlertReminder,
  AlertSettings,
  OdometerReadingForAlert,
} from "../alerts.js";
import { PartCategory, PartStatus, ReminderKind, Recurrence, AlertLevel } from "../enums.js";

const DEFAULT_SETTINGS: AlertSettings = {
  urgentThreshold: 1.1,
  warningThreshold: 0.85,
  reminderWarningDays: 14,
};

const baseVehicle: AlertVehicle = {
  id: "v1",
  orgId: "org1",
  currentUsage: 50000,
  unit: "km",
  deletedAt: null,
};

const basePart: AlertPart = {
  id: "p1",
  orgId: "org1",
  vehicleId: "v1",
  name: "Brake Pads",
  category: PartCategory.BRAKES,
  status: PartStatus.OK,
  cycleValue: 30000,
  usageAtLastService: 30000,
  timeCycleMonths: null,
  lastServiceDate: null,
  deletedAt: null,
};

const baseReminder: AlertReminder = {
  id: "r1",
  orgId: "org1",
  vehicleId: "v1",
  description: "Oil change",
  kind: ReminderKind.DATE,
  dueDate: "2026-08-15",
  recurrence: Recurrence.ANNUAL,
  dueUsageValue: null,
  recurEveryValue: null,
  active: true,
  completedAt: null,
};

const now = new Date("2026-08-01T12:00:00Z");

describe("computeAlerts", () => {
  describe("part usage alerts", () => {
    it("should return URGENT when usage_pct >= urgentThreshold", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 11000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.URGENT);
      expect(alerts[0].source).toBe("part");
      expect(alerts[0].usagePct).toBe(1.1);
    });

    it("should return WARNING when usage_pct >= warningThreshold but < urgentThreshold", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 9000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.WARNING);
      expect(alerts[0].usagePct).toBeCloseTo(0.9);
    });

    it("should return INFO when usage_pct < warningThreshold", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 5000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.INFO);
    });

    it("should return no usage alert when cycleValue is null (condition-only part)", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: null,
        usageAtLastService: null,
      };
      const alerts = computeAlerts([baseVehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts.filter((a) => a.source === "part" && a.usagePct !== undefined)).toHaveLength(0);
    });

    it("should return INFO for a healthy tracked part", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 1000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.INFO);
      expect(alerts[0].messageKey).toBe("alerts.part_info");
      expect(alerts[0].usagePct).toBe(0.1);
    });

    it("should return no usage alert when cycleValue is 0", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 0,
        usageAtLastService: 0,
      };
      const alerts = computeAlerts([baseVehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });

    it("should handle exactly-at-threshold values", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 8500 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.WARNING);
      expect(alerts[0].usagePct).toBe(0.85);
    });

    it("should handle negative usage delta after unit correction gracefully", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 50000,
      };
      const vehicle = { ...baseVehicle, currentUsage: 40000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });
  });

  describe("part manual status override", () => {
    it("should return URGENT when status is urgent (manual override)", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
        status: PartStatus.URGENT,
      };
      const vehicle = { ...baseVehicle, currentUsage: 1000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.URGENT);
    });

    it("should return WARNING when status is review_soon (manual override)", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
        status: PartStatus.REVIEW_SOON,
      };
      const vehicle = { ...baseVehicle, currentUsage: 1000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.WARNING);
    });

    it("should pick the highest level between usage and manual override", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
        status: PartStatus.REVIEW_SOON,
      };
      const vehicle = { ...baseVehicle, currentUsage: 11000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.URGENT);
    });

    it("should not raise alert for status=ok or status=replaced", () => {
      const okPart: AlertPart = { ...basePart, cycleValue: null, usageAtLastService: null, status: PartStatus.OK };
      const replacedPart: AlertPart = { ...basePart, cycleValue: null, usageAtLastService: null, status: PartStatus.REPLACED };
      const alerts = computeAlerts([baseVehicle], [okPart, replacedPart], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });
  });

  describe("part time-cycle alerts", () => {
    it("should return URGENT when time cycle is overdue", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: null,
        usageAtLastService: null,
        timeCycleMonths: 12,
        lastServiceDate: "2024-07-01",
      };
      const alerts = computeAlerts([baseVehicle], [part], [], DEFAULT_SETTINGS, now);
      const timeAlert = alerts.find((a) => a.messageKey.includes("time"));
      expect(timeAlert).toBeDefined();
      expect(timeAlert!.level).toBe(AlertLevel.URGENT);
    });

    it("should return WARNING when time cycle is within warning window", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: null,
        usageAtLastService: null,
        timeCycleMonths: 12,
        lastServiceDate: "2025-08-10",
      };
      const alerts = computeAlerts([baseVehicle], [part], [], DEFAULT_SETTINGS, now);
      const timeAlert = alerts.find((a) => a.messageKey.includes("time"));
      expect(timeAlert).toBeDefined();
      expect(timeAlert!.level).toBe(AlertLevel.WARNING);
    });

    it("merges time-cycle info into an existing usage alert", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
        timeCycleMonths: 12,
        lastServiceDate: "2025-08-10",
      };
      const vehicle = { ...baseVehicle, currentUsage: 1000 };
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.WARNING);
      expect(alerts[0].messageKey).toBe("alerts.part_warning");
      expect(alerts[0].daysLeft).toBeDefined();
      expect(alerts[0].messageParams.daysLeft).toBeDefined();
    });
  });

  describe("predicted due dates", () => {
    it("should include predictedDueDate when there are enough odometer readings", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 9000 };
      const readings: OdometerReadingForAlert[] = [
        { vehicleId: "v1", value: 0, readingDate: "2026-05-15" },
        { vehicleId: "v1", value: 9000, readingDate: "2026-07-31" },
      ];
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now, readings);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].messageParams.predictedDueDate).toBeDefined();
    });

    it("should not include predictedDueDate when there are <2 odometer readings", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 9000 };
      const readings: OdometerReadingForAlert[] = [
        { vehicleId: "v1", value: 9000, readingDate: "2026-07-31" },
      ];
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now, readings);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].messageParams.predictedDueDate).toBeUndefined();
    });

    it("should not include predictedDueDate when usage already exceeds target", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 11000 };
      const readings: OdometerReadingForAlert[] = [
        { vehicleId: "v1", value: 0, readingDate: "2026-05-15" },
        { vehicleId: "v1", value: 9000, readingDate: "2026-07-31" },
      ];
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now, readings);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].messageParams.predictedDueDate).toBeUndefined();
    });

    it("should ignore odometer readings for other vehicles", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 9000 };
      const readings: OdometerReadingForAlert[] = [
        { vehicleId: "v2", value: 0, readingDate: "2026-05-15" },
        { vehicleId: "v2", value: 50000, readingDate: "2026-07-31" },
      ];
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now, readings);
      expect(alerts[0].messageParams.predictedDueDate).toBeUndefined();
    });
  });

  describe("odometer reading avg daily usage", () => {
    it("returns null with same-day readings", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 9000 };
      const readings: OdometerReadingForAlert[] = [
        { vehicleId: "v1", value: 0, readingDate: "2026-07-31" },
        { vehicleId: "v1", value: 9000, readingDate: "2026-07-31" },
      ];
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now, readings);
      expect(alerts[0].messageParams.predictedDueDate).toBeUndefined();
    });

    it("returns null with negative value diff (rollback)", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 9000 };
      const readings: OdometerReadingForAlert[] = [
        { vehicleId: "v1", value: 9000, readingDate: "2026-05-15" },
        { vehicleId: "v1", value: 5000, readingDate: "2026-07-31" },
      ];
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now, readings);
      expect(alerts[0].messageParams.predictedDueDate).toBeUndefined();
    });

    it("excludes readings older than 90 days", () => {
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 9000 };
      const readings: OdometerReadingForAlert[] = [
        { vehicleId: "v1", value: 0, readingDate: "2026-01-01" },
        { vehicleId: "v1", value: 9000, readingDate: "2026-07-31" },
      ];
      const alerts = computeAlerts([vehicle], [part], [], DEFAULT_SETTINGS, now, readings);
      expect(alerts[0].messageParams.predictedDueDate).toBeUndefined();
    });
  });

  describe("reminder date alerts", () => {
    it("should return URGENT for overdue date reminders", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        dueDate: "2026-07-15",
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.URGENT);
      expect(alerts[0].daysLeft).toBeLessThan(0);
    });

    it("should return WARNING for date reminders within warning window", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        dueDate: "2026-08-10",
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.WARNING);
    });

    it("should return INFO for date reminders beyond warning window", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        dueDate: "2026-12-01",
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.INFO);
    });

    it("should skip date reminders with null dueDate", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        dueDate: null,
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });
  });

  describe("reminder usage alerts", () => {
    it("should return URGENT when current usage exceeds due_usage_value", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: 45000,
        recurEveryValue: 10000,
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.URGENT);
    });

    it("should return WARNING when within 10% of due_usage_value", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: 52000,
        recurEveryValue: 10000,
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.WARNING);
    });

    it("should return INFO when well below due_usage_value", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: 80000,
        recurEveryValue: 10000,
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.INFO);
    });

    it("should skip usage reminders with null dueUsageValue", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        kind: ReminderKind.USAGE,
        dueDate: null,
        dueUsageValue: null,
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });
  });

  describe("inactive reminders", () => {
    it("should skip inactive reminders", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        active: false,
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });

    it("should skip completed reminders", () => {
      const reminder: AlertReminder = {
        ...baseReminder,
        completedAt: "2026-07-01T00:00:00Z",
      };
      const alerts = computeAlerts([baseVehicle], [], [reminder], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });
  });

  describe("deleted parts and vehicles", () => {
    it("should skip deleted parts", () => {
      const part: AlertPart = { ...basePart, deletedAt: "2026-01-01T00:00:00Z" };
      const alerts = computeAlerts([baseVehicle], [part], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });

    it("should skip parts of deleted vehicles", () => {
      const vehicle: AlertVehicle = { ...baseVehicle, deletedAt: "2026-01-01T00:00:00Z" };
      const alerts = computeAlerts([vehicle], [basePart], [], DEFAULT_SETTINGS, now);
      expect(alerts).toHaveLength(0);
    });
  });

  describe("custom thresholds", () => {
    it("should respect custom org thresholds", () => {
      const settings: AlertSettings = {
        urgentThreshold: 1.0,
        warningThreshold: 0.7,
        reminderWarningDays: 14,
      };
      const part: AlertPart = {
        ...basePart,
        cycleValue: 10000,
        usageAtLastService: 0,
      };
      const vehicle = { ...baseVehicle, currentUsage: 10000 };
      const alerts = computeAlerts([vehicle], [part], [], settings, now);
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe(AlertLevel.URGENT);
    });
  });
});

describe("computeVehicleStatus", () => {
  it("should return red when any part has URGENT alert", () => {
    const alerts = [{ level: AlertLevel.URGENT, source: "part" as const, vehicleId: "v1", entityId: "p1", messageKey: "", messageParams: {} }];
    expect(computeVehicleStatus("v1", alerts)).toBe("red");
  });

  it("should return yellow when any part has WARNING alert", () => {
    const alerts = [{ level: AlertLevel.WARNING, source: "part" as const, vehicleId: "v1", entityId: "p1", messageKey: "", messageParams: {} }];
    expect(computeVehicleStatus("v1", alerts)).toBe("yellow");
  });

  it("should return green when no alerts", () => {
    expect(computeVehicleStatus("v1", [])).toBe("green");
  });

  it("should prioritize red over yellow", () => {
    const alerts = [
      { level: AlertLevel.WARNING, source: "part" as const, vehicleId: "v1", entityId: "p1", messageKey: "", messageParams: {} },
      { level: AlertLevel.URGENT, source: "part" as const, vehicleId: "v1", entityId: "p2", messageKey: "", messageParams: {} },
    ];
    expect(computeVehicleStatus("v1", alerts)).toBe("red");
  });
});
