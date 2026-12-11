import { describe, it, expect } from "vitest";
import { maiSendMessageSchema } from "../schemas.js";

describe("maiSendMessageSchema", () => {
  it("accepts a message with content only", () => {
    const r = maiSendMessageSchema.safeParse({ content: "My F-150 needs an oil change" });
    expect(r.success).toBe(true);
  });

  it("accepts an explicit answer language", () => {
    expect(maiSendMessageSchema.safeParse({ content: "hola", locale: "es" }).success).toBe(true);
    expect(maiSendMessageSchema.safeParse({ content: "hello", locale: "en" }).success).toBe(true);
  });

  it("rejects a language the prompt builder does not support", () => {
    const r = maiSendMessageSchema.safeParse({ content: "bonjour", locale: "fr" });
    expect(r.success).toBe(false);
  });

  it("rejects blank content", () => {
    expect(maiSendMessageSchema.safeParse({ content: "   " }).success).toBe(false);
    expect(maiSendMessageSchema.safeParse({ content: "x".repeat(8001) }).success).toBe(false);
  });
});
