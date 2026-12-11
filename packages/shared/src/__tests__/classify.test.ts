import { describe, it, expect } from "vitest";
import { classifyPart, CORE_CATEGORIES, DEFAULT_CYCLES } from "../classify.js";
import { PartCategory } from "../enums.js";

describe("classifyPart", () => {
  describe("core categories", () => {
    it("classifies a wiring harness as electrical_wiring", () => {
      const result = classifyPart({
        name: "WIRING HARNESS, ENGINE",
        category: "electrical/wiring_harness.html",
      });
      expect(result.core).toBe(true);
      expect(result.category).toBe(PartCategory.ELECTRICAL_WIRING);
    });

    it("classifies a battery cable as electrical_wiring", () => {
      const result = classifyPart({ name: "BATTERY CABLE, POSITIVE", category: null });
      expect(result.category).toBe(PartCategory.ELECTRICAL_WIRING);
    });

    it("classifies a radiator hose as hoses", () => {
      const result = classifyPart({ name: "RADIATOR HOSE, UPPER", category: "cooling/hoses.html" });
      expect(result.core).toBe(true);
      expect(result.category).toBe(PartCategory.HOSES);
    });

    it("classifies a plastic connector as plastic_rubber", () => {
      const result = classifyPart({ name: "PLASTIC CONNECTOR, ELECTRICAL", category: null });
      expect(result.category).toBe(PartCategory.PLASTIC_RUBBER);
    });

    it("classifies a battery as battery", () => {
      const result = classifyPart({ name: "BATTERY, 12V", category: "electrical/battery.html" });
      expect(result.category).toBe(PartCategory.BATTERY);
    });

    it("classifies a serpentine belt as belts", () => {
      const result = classifyPart({ name: "SERPENTINE BELT", category: null });
      expect(result.category).toBe(PartCategory.BELTS);
    });

    it("classifies a fuse as electrical", () => {
      const result = classifyPart({ name: "FUSE, 15 AMP", category: "electrical/fuses.html" });
      expect(result.category).toBe(PartCategory.ELECTRICAL);
    });

    it("classifies a water pump as cooling (not rv_systems)", () => {
      const result = classifyPart({ name: "WATER PUMP", category: "cooling/water_pump.html" });
      expect(result.category).toBe(PartCategory.COOLING);
    });

    it("classifies a fuel line as fuel_system (not hoses)", () => {
      const result = classifyPart({ name: "FUEL LINE", category: "fuel_system/fuel_lines.html" });
      expect(result.category).toBe(PartCategory.FUEL_SYSTEM);
    });

    it("classifies a brake line as brakes (not hoses)", () => {
      const result = classifyPart({ name: "BRAKE LINE, FRONT", category: "brakes/brake_lines_front.html" });
      expect(result.category).toBe(PartCategory.BRAKES);
    });

    it("classifies a shock absorber as suspension", () => {
      const result = classifyPart({ name: "SHOCK ABSORBER, REAR", category: "suspension/shocks.html" });
      expect(result.category).toBe(PartCategory.SUSPENSION);
    });

    it("classifies a propane regulator as rv_systems", () => {
      const result = classifyPart({ name: "PROPANE REGULATOR", category: "rv/propane.html" });
      expect(result.core).toBe(true);
      expect(result.category).toBe(PartCategory.RV_SYSTEMS);
    });

    it("classifies a roof seal as rv_systems", () => {
      const result = classifyPart({ name: "ROOF SEAL, RV", category: null });
      expect(result.category).toBe(PartCategory.RV_SYSTEMS);
    });
  });

  describe("non-core parts", () => {
    it("excludes a body mount cushion", () => {
      const result = classifyPart({
        name: "CUSHION, BODY MOUNT LOWER LOCATING",
        category: "body_mounting/body_mounting.html",
      });
      expect(result.core).toBe(false);
      expect(result.category).toBeNull();
    });

    it("excludes a seat", () => {
      const result = classifyPart({ name: "SEAT, DRIVER BUCKET", category: "seats/driver_seat.html" });
      expect(result.core).toBe(false);
    });

    it("excludes a wheel", () => {
      const result = classifyPart({ name: "WHEEL, 18 INCH", category: "wheels/wheels_18_inch.html" });
      expect(result.core).toBe(false);
    });

    it("excludes a tire", () => {
      const result = classifyPart({ name: "TIRE, ALL SEASON", category: "wheels/tire.html" });
      expect(result.core).toBe(false);
    });

    it("excludes a body panel", () => {
      const result = classifyPart({ name: "FENDER, FRONT", category: "body/fender.html" });
      expect(result.core).toBe(false);
    });

    it("excludes an exhaust part", () => {
      const result = classifyPart({ name: "MUFFLER", category: "exhaust/muffler.html" });
      expect(result.core).toBe(false);
    });

    it("excludes a headlight", () => {
      const result = classifyPart({ name: "HEADLIGHT ASSEMBLY", category: "lighting/headlight.html" });
      expect(result.core).toBe(false);
    });
  });

  describe("edge cases", () => {
    it("returns non-core for empty input", () => {
      const result = classifyPart({ name: null, category: null });
      expect(result.core).toBe(false);
      expect(result.category).toBeNull();
    });

    it("returns non-core for empty string name", () => {
      const result = classifyPart({ name: "", category: "" });
      expect(result.core).toBe(false);
    });

    it("handles undefined fields", () => {
      const result = classifyPart({ name: undefined, category: undefined });
      expect(result.core).toBe(false);
    });

    it("matches keywords case-insensitively", () => {
      const result = classifyPart({ name: "wiring harness", category: null });
      expect(result.category).toBe(PartCategory.ELECTRICAL_WIRING);
    });

    it("matches keywords in the category path when name is empty", () => {
      const result = classifyPart({ name: "", category: "brakes/brake_lines_front.html" });
      expect(result.category).toBe(PartCategory.BRAKES);
    });
  });

  describe("CORE_CATEGORIES", () => {
    it("contains the 11 core categories", () => {
      expect(CORE_CATEGORIES).toHaveLength(11);
      expect(CORE_CATEGORIES).toContain(PartCategory.RV_SYSTEMS);
      expect(CORE_CATEGORIES).toContain(PartCategory.ELECTRICAL_WIRING);
      expect(CORE_CATEGORIES).toContain(PartCategory.HOSES);
      expect(CORE_CATEGORIES).toContain(PartCategory.PLASTIC_RUBBER);
      expect(CORE_CATEGORIES).toContain(PartCategory.BATTERY);
      expect(CORE_CATEGORIES).toContain(PartCategory.BELTS);
      expect(CORE_CATEGORIES).toContain(PartCategory.ELECTRICAL);
      expect(CORE_CATEGORIES).toContain(PartCategory.COOLING);
      expect(CORE_CATEGORIES).toContain(PartCategory.FUEL_SYSTEM);
      expect(CORE_CATEGORIES).toContain(PartCategory.BRAKES);
      expect(CORE_CATEGORIES).toContain(PartCategory.SUSPENSION);
    });
  });

  describe("DEFAULT_CYCLES", () => {
    it("covers every PartCategory value", () => {
      const enumValues = Object.values(PartCategory);
      for (const value of enumValues) {
        expect(DEFAULT_CYCLES[value]).toBeDefined();
      }
    });

    it("provides a time cycle for battery (time-only)", () => {
      expect(DEFAULT_CYCLES[PartCategory.BATTERY].timeCycleMonths).toBe(36);
      expect(DEFAULT_CYCLES[PartCategory.BATTERY].cycleKm).toBeNull();
    });

    it("provides a usage cycle for hoses", () => {
      expect(DEFAULT_CYCLES[PartCategory.HOSES].cycleKm).toBe(80000);
      expect(DEFAULT_CYCLES[PartCategory.HOSES].timeCycleMonths).toBe(48);
    });
  });
});
