import { describe, it, expect } from "vitest";
import { vehicleTypeSchema } from "../schemas.js";
import { VehicleType, VEHICLE_TYPE_LIST } from "../enums.js";

/**
 * `vehicleTypeSchema` is DERIVED from the enum, and `VEHICLE_TYPE_LIST` (what MAI
 * is told to propose) is derived from the same enum. These tests pin that
 * two-way agreement: a hand-listed schema once made the sync one-directional, so
 * a new enum member would have been advertised to the model while validation
 * still rejected it.
 */
describe("vehicleTypeSchema (derived from the VehicleType enum)", () => {
  it("accepts every enum value", () => {
    for (const type of Object.values(VehicleType)) {
      expect(vehicleTypeSchema.safeParse(type).success, `${type} was rejected`).toBe(true);
    }
  });

  it("rejects values outside the enum", () => {
    // `utv_offroad` was renamed to `offroad` (migration 20260906010000)
    expect(vehicleTypeSchema.safeParse("utv_offroad").success).toBe(false);
    expect(vehicleTypeSchema.safeParse("").success).toBe(false);
    expect(vehicleTypeSchema.safeParse(null).success).toBe(false);
  });

  it("lists exactly the values VEHICLE_TYPE_LIST advertises to MAI", () => {
    expect(vehicleTypeSchema.options).toEqual(Object.values(VehicleType));
    expect(VEHICLE_TYPE_LIST.split(", ")).toEqual([...vehicleTypeSchema.options]);
  });

  it("keeps mower — the value the hardcoded prompt list once omitted", () => {
    expect(vehicleTypeSchema.safeParse(VehicleType.MOWER).success).toBe(true);
    expect(VEHICLE_TYPE_LIST).toContain("mower");
  });
});
