import { describe, it, expect } from "vitest";
import { maiConfigSchema } from "../schemas.js";

const CUSTOM = { provider: "custom", baseUrl: "http://192.168.1.10:11434/v1" } as const;

describe("maiConfigSchema (PUT /mai/config)", () => {
  it("leaves `enabled` ABSENT when omitted, so the route can keep the stored value", () => {
    const r = maiConfigSchema.safeParse({ ...CUSTOM });
    expect(r.success).toBe(true);
    if (!r.success) return;
    // Regression: `.optional().default(false)` made `enabled` always boolean
    // after parsing, so every config save that did not resend the toggle
    // silently switched the org's MAI off (the route writes data.enabled).
    expect(r.data.enabled).toBeUndefined();
    expect("enabled" in r.data).toBe(false);
  });

  it("treats an explicit enabled: undefined the same as omitted", () => {
    const r = maiConfigSchema.safeParse({ ...CUSTOM, enabled: undefined });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.enabled).toBeUndefined();
  });

  it("honors an explicit enabled: false (disabling still works)", () => {
    const r = maiConfigSchema.safeParse({ ...CUSTOM, enabled: false });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.enabled).toBe(false);
  });

  it("honors an explicit enabled: true", () => {
    const r = maiConfigSchema.safeParse({ ...CUSTOM, enabled: true });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.enabled).toBe(true);
  });

  it("keeps the apiKey partial-update contract next to it (string / null / absent)", () => {
    const replace = maiConfigSchema.safeParse({ ...CUSTOM, apiKey: "sk-new" });
    expect(replace.success && replace.data.apiKey).toBe("sk-new");

    const clear = maiConfigSchema.safeParse({ ...CUSTOM, apiKey: null });
    expect(clear.success && clear.data.apiKey).toBeNull();

    const keep = maiConfigSchema.safeParse({ ...CUSTOM });
    expect(keep.success && keep.data.apiKey).toBeUndefined();
  });

  it("still requires baseUrl for the custom provider only", () => {
    expect(maiConfigSchema.safeParse({ provider: "custom" }).success).toBe(false);
    expect(maiConfigSchema.safeParse({ provider: "openai" }).success).toBe(true);
  });
});
