import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const FORMAT_VERSION = "v1";
// MAI_ENCRYPTION_KEY is mandatory in production; outside production a fixed
// dev fallback keeps local runs working. Never deploy with the fallback key.
const DEV_FALLBACK_SECRET = "dev-mai-encryption-key-change-me";

export class MaiCryptoError extends Error {
  code: string;
  constructor(code: string, message?: string) {
    super(message || code);
    this.code = code;
  }
}

function masterKey(): Buffer {
  let secret = process.env.MAI_ENCRYPTION_KEY;
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new MaiCryptoError("mai.encryptionUnavailable", "MAI_ENCRYPTION_KEY is not set");
    }
    secret = DEV_FALLBACK_SECRET;
  }
  return createHash("sha256").update(secret, "utf8").digest();
}

/** Encrypt a provider API key into the "v1:<iv>:<tag>:<cipher>" storage format (AES-256-GCM). */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT_VERSION, iv.toString("base64"), tag.toString("base64"), encrypted.toString("base64")].join(":");
}

/** Decrypt a stored secret; throws MaiCryptoError on format mismatch, tampering, or wrong master key. */
export function decryptSecret(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new MaiCryptoError("mai.decryptFailed", "unsupported secret format");
  }
  const [, ivB64, tagB64, dataB64] = parts;
  let iv: Buffer;
  let tag: Buffer;
  let data: Buffer;
  try {
    iv = Buffer.from(ivB64, "base64");
    tag = Buffer.from(tagB64, "base64");
    data = Buffer.from(dataB64, "base64");
  } catch {
    throw new MaiCryptoError("mai.decryptFailed", "malformed secret payload");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", masterKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    throw new MaiCryptoError("mai.decryptFailed", "secret failed authentication");
  }
}

/** Masked form safe to return to the browser, e.g. "••••abcd". */
export function maskSecret(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 8) return "••••";
  return `••••${trimmed.slice(-4)}`;
}
