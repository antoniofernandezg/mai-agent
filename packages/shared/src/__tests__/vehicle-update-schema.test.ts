import { describe, it, expect } from "vitest";
import { updateVehicleSchema } from "../schemas.js";

describe("updateVehicleSchema", () => {
  it("no longer carries currentUsage: odometer changes go through add_odometer_reading", () => {
    // Regression: update_vehicle wrote currentUsage directly, bypassing the
    // rollback guard and the reading row that add_odometer_reading enforces.
    expect("currentUsage" in updateVehicleSchema.shape).toBe(false);
    // A payload that tries to set it is stripped, never written.
    const parsed = updateVehicleSchema.parse({ name: "F-150", currentUsage: 5 });
    expect(parsed).toEqual({ name: "F-150" });
  });

  it("still accepts the profile fields", () => {
    const r = updateVehicleSchema.safeParse({
      name: "Ranger",
      year: 2020,
      unit: "hours",
      color: "#ff0000",
      notes: "Serviced",
    });
    expect(r.success).toBe(true);
  });
});
