import { describe, it, expect } from "vitest";
import { formatDistance, parseDistanceInput, unitLabelFor } from "../unit-format.js";
import { UnitSystem, UsageUnit } from "../enums.js";

describe("formatDistance", () => {
  it("passes hours through unchanged regardless of system", () => {
    expect(formatDistance(123, UsageUnit.HOURS, UnitSystem.METRIC)).toEqual({ value: 123, label: "hours" });
    expect(formatDistance(123, UsageUnit.HOURS, UnitSystem.IMPERIAL)).toEqual({ value: 123, label: "hours" });
  });

  it("formats km + metric as km", () => {
    expect(formatDistance(50000, UsageUnit.KM, UnitSystem.METRIC)).toEqual({ value: 50000, label: "km" });
  });

  it("converts km to miles when system is imperial", () => {
    expect(formatDistance(16093.4, UsageUnit.KM, UnitSystem.IMPERIAL)).toEqual({ value: 10000, label: "mi" });
  });

  it("formats mi + imperial as mi", () => {
    expect(formatDistance(10000, UsageUnit.MI, UnitSystem.IMPERIAL)).toEqual({ value: 10000, label: "mi" });
  });

  it("converts mi to km when system is metric", () => {
    expect(formatDistance(10000, UsageUnit.MI, UnitSystem.METRIC)).toEqual({ value: 16093.4, label: "km" });
  });

  it("rounds imperial conversions to 1 decimal", () => {
    const result = formatDistance(50000, UsageUnit.KM, UnitSystem.IMPERIAL);
    expect(result.label).toBe("mi");
    expect(result.value).toBe(Math.round((50000 / 1.609344) * 10) / 10);
  });
});

describe("parseDistanceInput", () => {
  it("passes hours through unchanged", () => {
    expect(parseDistanceInput(123, UsageUnit.HOURS, UnitSystem.METRIC)).toBe(123);
    expect(parseDistanceInput(123, UsageUnit.HOURS, UnitSystem.IMPERIAL)).toBe(123);
  });

  it("parses km input as-is when system is metric", () => {
    expect(parseDistanceInput(50000, UsageUnit.KM, UnitSystem.METRIC)).toBe(50000);
  });

  it("converts mi input back to km when system is imperial and vehicle is km", () => {
    expect(parseDistanceInput(10000, UsageUnit.KM, UnitSystem.IMPERIAL)).toBeCloseTo(16093.4, 1);
  });

  it("parses mi input as-is when system is imperial and vehicle is mi", () => {
    expect(parseDistanceInput(10000, UsageUnit.MI, UnitSystem.IMPERIAL)).toBe(10000);
  });

  it("converts km input back to mi when system is metric and vehicle is mi", () => {
    expect(parseDistanceInput(16093.4, UsageUnit.MI, UnitSystem.METRIC)).toBeCloseTo(10000, 1);
  });
});

describe("unitLabelFor", () => {
  it("returns hours for engine hours", () => {
    expect(unitLabelFor(UsageUnit.HOURS, UnitSystem.METRIC)).toBe("hours");
    expect(unitLabelFor(UsageUnit.HOURS, UnitSystem.IMPERIAL)).toBe("hours");
  });

  it("returns the system's preferred distance label for km vehicles", () => {
    expect(unitLabelFor(UsageUnit.KM, UnitSystem.METRIC)).toBe("km");
    expect(unitLabelFor(UsageUnit.KM, UnitSystem.IMPERIAL)).toBe("mi");
  });

  it("returns the system's preferred distance label for mi vehicles", () => {
    expect(unitLabelFor(UsageUnit.MI, UnitSystem.METRIC)).toBe("km");
    expect(unitLabelFor(UsageUnit.MI, UnitSystem.IMPERIAL)).toBe("mi");
  });
});

describe("display/input round-trips (regression: imperial org, km vehicle)", () => {
  it("accepts a miles entry for a km vehicle above the km current usage", () => {
    // Reported case: vehicle stores 96,420 km, org is imperial (shows 59,912.6 mi);
    // the user enters 91,300 (mi) which must convert to ~146,933 km.
    const entered = parseDistanceInput(91300, UsageUnit.KM, UnitSystem.IMPERIAL);
    expect(entered).toBeCloseTo(146933.1, 1);
    expect(entered).toBeGreaterThan(96420);
  });

  it("round-trips formatDistance → parseDistanceInput back to the stored value", () => {
    const stored = 96420;
    const shown = formatDistance(stored, UsageUnit.KM, UnitSystem.IMPERIAL);
    expect(shown.label).toBe("mi");
    expect(shown.value).toBeCloseTo(59912.6, 1);
    expect(parseDistanceInput(shown.value, UsageUnit.KM, UnitSystem.IMPERIAL)).toBeCloseTo(stored, 0);
  });
});
