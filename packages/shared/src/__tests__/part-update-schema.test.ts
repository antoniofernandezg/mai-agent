import { describe, it, expect } from "vitest";
import { updatePartSchema } from "../schemas.js";

describe("updatePartSchema (edit-part dialog payloads)", () => {
  it("accepts the clearable-fields payload the edit dialog sends (nulls)", () => {
    const r = updatePartSchema.safeParse({
      name: "Wiring Harness Loom",
      category: "electrical_wiring",
      status: "ok",
      partNumber: null,
      lastServiceDate: null,
      cycleValue: 250000,
      usageAtLastService: 71420,
      timeCycleMonths: 120,
      notes: null,
    });
    // Regression: notes was non-nullable while every other clearable field
    // was — saving the dialog with an empty notes box always 400'd.
    expect(r.success).toBe(true);
  });

  it("accepts a string notes value", () => {
    const r = updatePartSchema.safeParse({ notes: "Replace at 300k" });
    expect(r.success).toBe(true);
  });

  it("still rejects non-numeric field values", () => {
    expect(updatePartSchema.safeParse({ cycleValue: "lots" }).success).toBe(false);
    expect(updatePartSchema.safeParse({ notes: 42 }).success).toBe(false);
  });

  it("is a valid partial update (all fields optional)", () => {
    const r = updatePartSchema.safeParse({ status: "review_soon" });
    expect(r.success).toBe(true);
  });
});
