import { describe, it, expect } from "vitest";
import { VehicleType, VEHICLE_TYPE_LIST } from "@mai/shared";
import { buildSystemPrompt, UNTRUSTED_DATA_GUARDRAIL } from "../lib/mai/prompt.js";
import { MAI_TOOL_DEFS } from "../lib/mai/tools.js";

/**
 * The vehicle-type list the model is told to use must come from the shared
 * enum, so it cannot drift from the schema that validates the model's answer.
 */
describe("MAI vehicle-type list (single source of truth)", () => {
  it("VEHICLE_TYPE_LIST is derived from the enum, not a second hardcoded list", () => {
    expect(VEHICLE_TYPE_LIST).toBe(Object.values(VehicleType).join(", "));
    for (const type of Object.values(VehicleType)) {
      expect(VEHICLE_TYPE_LIST.split(", ")).toContain(type);
    }
  });

  it("quotes that list in the system prompt", () => {
    expect(buildSystemPrompt("en")).toContain(`this exact list — ${VEHICLE_TYPE_LIST}`);
  });

  it("mentions every enum value in both locales", () => {
    for (const locale of ["en", "es"] as const) {
      const prompt = buildSystemPrompt(locale);
      for (const type of Object.values(VehicleType)) {
        expect(prompt, `${locale} prompt is missing vehicle type "${type}"`).toContain(type);
      }
    }
  });

  it("quotes the same list in the propose_actions tool description", () => {
    const def = MAI_TOOL_DEFS.find((d) => d.name === "propose_actions");
    expect(def).toBeDefined();
    const serialized = JSON.stringify(def?.parameters ?? {});
    expect(serialized).toContain(VEHICLE_TYPE_LIST);
  });

  it("keeps the UTV/hours guidance that stops the 'car' default", () => {
    const prompt = buildSystemPrompt("en");
    expect(prompt).toContain("typically tracked in HOURS");
    expect(prompt).toContain("Never leave 'type' to default");
  });
});

describe("system prompt guardrails", () => {
  it("marks web results and tool output as untrusted data when search is available", () => {
    for (const locale of ["en", "es"] as const) {
      expect(buildSystemPrompt(locale, { webSearch: true })).toContain(UNTRUSTED_DATA_GUARDRAIL);
    }
  });

  it("tells the model it has no search when none is available", () => {
    const prompt = buildSystemPrompt("en", { webSearch: false });
    expect(prompt).toContain("do not have web search");
    expect(prompt).not.toContain("search_maintenance_specs");
  });

  it("states that the model can never write directly", () => {
    expect(buildSystemPrompt("en")).toContain("you can NEVER write data directly");
    expect(buildSystemPrompt("es", { webSearch: true })).toContain("you can NEVER write data directly");
  });
});
