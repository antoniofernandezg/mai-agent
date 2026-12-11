import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encryptSecret, decryptSecret, maskSecret, MaiCryptoError } from "../lib/mai/crypto.js";

const ORIGINAL_KEY = process.env.MAI_ENCRYPTION_KEY;

describe("mai crypto", () => {
  beforeEach(() => {
    process.env.MAI_ENCRYPTION_KEY = "test-master-secret-0123456789abcdef";
  });

  afterEach(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.MAI_ENCRYPTION_KEY;
    else process.env.MAI_ENCRYPTION_KEY = ORIGINAL_KEY;
  });

  it("round-trips a secret", () => {
    const secret = "provider-key-abc123XYZ-9876543210";
    const stored = encryptSecret(secret);
    expect(decryptSecret(stored)).toBe(secret);
  });

  it("uses the documented v1:<iv>:<tag>:<cipher> format", () => {
    const stored = encryptSecret("sk-test");
    const parts = stored.split(":");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("v1");
    expect(Buffer.from(parts[1] as string, "base64")).toHaveLength(12); // GCM iv
    expect(Buffer.from(parts[2] as string, "base64")).toHaveLength(16); // GCM tag
  });

  it("produces different ciphertext per call (random IV)", () => {
    expect(encryptSecret("same-input")).not.toBe(encryptSecret("same-input"));
  });

  it("fails authentication when the ciphertext is tampered with", () => {
    const stored = encryptSecret("sk-test");
    const parts = stored.split(":");
    const data = Buffer.from(parts[3] as string, "base64");
    data[0] = data[0] ^ 0xff;
    parts[3] = data.toString("base64");
    expect(() => decryptSecret(parts.join(":"))).toThrowError(MaiCryptoError);
  });

  it("fails when decrypted with the wrong master key", () => {
    const stored = encryptSecret("sk-test");
    process.env.MAI_ENCRYPTION_KEY = "a-completely-different-secret";
    expect(() => decryptSecret(stored)).toThrowError(MaiCryptoError);
  });

  it("rejects unsupported formats", () => {
    expect(() => decryptSecret("plaintext")).toThrowError(MaiCryptoError);
    expect(() => decryptSecret("v2:aa:bb:cc")).toThrowError(MaiCryptoError);
    expect(() => decryptSecret("v1:notb64:!!:cc")).toThrowError(MaiCryptoError);
  });

  it("throws a typed error when MAI_ENCRYPTION_KEY is missing in production", () => {
    const originalEnv = process.env.NODE_ENV;
    delete process.env.MAI_ENCRYPTION_KEY;
    process.env.NODE_ENV = "production";
    try {
      expect(() => encryptSecret("sk-test")).toThrowError(MaiCryptoError);
      try {
        encryptSecret("sk-test");
      } catch (err) {
        expect((err as MaiCryptoError).code).toBe("mai.encryptionUnavailable");
      }
    } finally {
      if (originalEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalEnv;
      process.env.MAI_ENCRYPTION_KEY = "test-master-secret-0123456789abcdef";
    }
  });

  it("falls back to a dev secret outside production", () => {
    delete process.env.MAI_ENCRYPTION_KEY;
    try {
      const stored = encryptSecret("sk-dev");
      expect(decryptSecret(stored)).toBe("sk-dev");
    } finally {
      process.env.MAI_ENCRYPTION_KEY = "test-master-secret-0123456789abcdef";
    }
  });

  it("masks secrets showing only the last 4 chars", () => {
    expect(maskSecret("sk-proj-abcdefghijklmnop")).toBe("••••mnop");
    expect(maskSecret("short")).toBe("••••");
    expect(maskSecret("12345678")).toBe("••••");
  });
});
