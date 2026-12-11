import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import dns from "node:dns/promises";
import {
  ipv4Blocked,
  ipv6Blocked,
  isBlockedHostname,
  isBlockedIp,
  validateBaseUrl,
  validateBaseUrlSync,
  SsrfError,
} from "../lib/mai/ssrf.js";

vi.mock("node:dns/promises", () => ({
  default: {
    lookup: vi.fn(),
  },
}));

const lookupMock = dns.lookup as unknown as Mock;

describe("validateBaseUrlSync (scheme + hostname)", () => {
  it("rejects non-http(s) schemes", () => {
    expect(() => validateBaseUrlSync("ftp://example.com/v1")).toThrowError(SsrfError);
    expect(() => validateBaseUrlSync("file:///etc/passwd")).toThrowError(SsrfError);
    expect(() => validateBaseUrlSync("gopher://example.com")).toThrowError(SsrfError);
  });

  it("rejects invalid URLs", () => {
    expect(() => validateBaseUrlSync("not a url")).toThrowError(SsrfError);
    expect(() => validateBaseUrlSync("")).toThrowError(SsrfError);
  });

  it("rejects localhost and internal-looking hostnames", () => {
    expect(() => validateBaseUrlSync("http://localhost:3001/api/v1")).toThrowError(SsrfError);
    expect(() => validateBaseUrlSync("http://api.localhost/v1")).toThrowError(SsrfError);
    expect(() => validateBaseUrlSync("http://printer.local/v1")).toThrowError(SsrfError);
    expect(() => validateBaseUrlSync("http://db.internal/v1")).toThrowError(SsrfError);
  });

  it("accepts normal public https URLs", () => {
    expect(() => validateBaseUrlSync("https://api.openai.com/v1")).not.toThrow();
    expect(() => validateBaseUrlSync("https://llm.example.com/v1")).not.toThrow();
  });

  it("judges IP literals in the sync guard too", () => {
    // The sync half is self-sufficient: public literals pass, loopback/private/
    // link-local literals are rejected by address (isBlockedIp).
    expect(() => validateBaseUrlSync("http://203.0.113.10:11434/v1")).not.toThrow();
    expect(() => validateBaseUrlSync("http://127.0.0.1:11434/v1")).toThrow(SsrfError);
    expect(() => validateBaseUrlSync("http://169.254.169.254/latest/meta-data")).toThrow(SsrfError);
    expect(() => validateBaseUrlSync("http://[::1]:11434/v1")).toThrow(SsrfError);
  });
});

describe("ipv4Blocked", () => {
  it("blocks loopback, private, link-local, and unspecified ranges", () => {
    expect(ipv4Blocked("127.0.0.1")).toBe(true);
    expect(ipv4Blocked("10.0.0.1")).toBe(true);
    expect(ipv4Blocked("10.255.255.255")).toBe(true);
    expect(ipv4Blocked("172.16.0.1")).toBe(true);
    expect(ipv4Blocked("172.31.255.255")).toBe(true);
    expect(ipv4Blocked("192.168.1.1")).toBe(true);
    expect(ipv4Blocked("169.254.169.254")).toBe(true); // cloud metadata
    expect(ipv4Blocked("0.0.0.0")).toBe(true);
    expect(ipv4Blocked("100.64.0.1")).toBe(true); // CGNAT
  });

  it("allows public addresses and rejects malformed input", () => {
    expect(ipv4Blocked("93.184.216.34")).toBe(false);
    expect(ipv4Blocked("172.32.0.1")).toBe(false); // just outside 172.16/12
    expect(ipv4Blocked("100.128.0.1")).toBe(false); // just outside 100.64/10
    expect(ipv4Blocked("not-an-ip")).toBe(true);
    expect(ipv4Blocked("1.2.3")).toBe(true);
  });
});

describe("ipv6Blocked", () => {
  it("blocks loopback, unspecified, link-local, and unique-local", () => {
    expect(ipv6Blocked("::1")).toBe(true);
    expect(ipv6Blocked("::")).toBe(true);
    expect(ipv6Blocked("fe80::1")).toBe(true);
    expect(ipv6Blocked("fc00::1")).toBe(true);
    expect(ipv6Blocked("fd12:3456:789a::1")).toBe(true);
    expect(ipv6Blocked("::ffff:192.168.0.1")).toBe(true); // IPv4-mapped private
    expect(ipv6Blocked("::ffff:127.0.0.1")).toBe(true);
    expect(ipv6Blocked("not-an-ip")).toBe(true);
  });

  it("allows public addresses", () => {
    expect(ipv6Blocked("2606:4700:4700::1111")).toBe(false);
    expect(ipv6Blocked("::ffff:93.184.216.34")).toBe(false);
  });
});

describe("isBlockedIp / isBlockedHostname", () => {
  it("routes by family", () => {
    expect(isBlockedIp("127.0.0.1")).toBe(true);
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIp("garbage")).toBe(true);
  });

  it("blocks localhost, internal suffixes, and private IP literals (public literals pass)", () => {
    expect(isBlockedHostname("localhost")).toBe(true);
    expect(isBlockedHostname("LOCALHOST")).toBe(true);
    expect(isBlockedHostname("api.localhost")).toBe(true);
    expect(isBlockedHostname("printer.local")).toBe(true);
    expect(isBlockedHostname("db.internal")).toBe(true);
    expect(isBlockedHostname("example.com")).toBe(false);
    // IP literals are judged by address here too (isBlockedIp): private and
    // loopback rejected, public still allowed.
    expect(isBlockedHostname("127.0.0.1")).toBe(true);
    expect(isBlockedHostname("169.254.169.254")).toBe(true);
    expect(isBlockedHostname("203.0.113.10")).toBe(false);
    expect(isBlockedHostname("::1")).toBe(true);
    expect(isBlockedHostname("[::1]")).toBe(true);
    expect(isBlockedIp("127.0.0.1")).toBe(true);
    expect(isBlockedIp("203.0.113.10")).toBe(false);
  });
});

describe("validateBaseUrl (DNS resolution)", () => {
  beforeEach(() => {
    lookupMock.mockReset();
  });

  it("allows LAN/loopback targets outside production (local models)", async () => {
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      await expect(validateBaseUrl("http://192.168.1.10:11434/v1")).resolves.toBeUndefined();
      await expect(validateBaseUrl("http://localhost:11434/v1")).resolves.toBeUndefined();
      expect(lookupMock).not.toHaveBeenCalled();
    } finally {
      if (originalEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalEnv;
    }
  });

  it("still rejects non-http(s) schemes outside production", async () => {
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      await expect(validateBaseUrl("ftp://example.com/v1")).rejects.toThrowError(SsrfError);
    } finally {
      if (originalEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalEnv;
    }
  });

  it("rejects a public hostname that resolves into a private range (DNS rebinding)", async () => {
    process.env.NODE_ENV = "production";
    lookupMock.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "192.168.0.10", family: 4 },
    ]);
    await expect(validateBaseUrl("https://rebind.example.com/v1")).rejects.toThrowError(SsrfError);
    expect(lookupMock).toHaveBeenCalledWith("rebind.example.com", { all: true, verbatim: true });
  });

  it("accepts a public hostname resolving to public addresses only", async () => {
    process.env.NODE_ENV = "production";
    lookupMock.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
    await expect(validateBaseUrl("https://api.example.com/v1")).resolves.toBeUndefined();
  });

  it("rejects unresolvable hostnames", async () => {
    process.env.NODE_ENV = "production";
    lookupMock.mockRejectedValue(new Error("ENOTFOUND"));
    await expect(validateBaseUrl("https://nope.example.com/v1")).rejects.toThrowError(SsrfError);
  });

  it("does not resolve literal IPs (judged directly by isBlockedIp)", async () => {
    process.env.NODE_ENV = "production";
    await expect(validateBaseUrl("http://127.0.0.1:11434/v1")).rejects.toThrowError(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  describe("MAI_ALLOW_PRIVATE_URLS opt-in", () => {
    const saved: Record<string, string | undefined> = {};

    const setEnv = (key: string, value: string | undefined) => {
      if (!(key in saved)) saved[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    const restoreEnv = () => {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
        delete saved[key];
      }
    };

    afterEach(restoreEnv);

    it("lifts the private-range blocklist in production when truthy (self-hosted LAN models)", async () => {
      setEnv("NODE_ENV", "production");
      setEnv("MAI_ALLOW_PRIVATE_URLS", "true");
      await expect(validateBaseUrl("http://192.168.1.10:11434/v1")).resolves.toBeUndefined();
      await expect(validateBaseUrl("http://127.0.0.1:11434/v1")).resolves.toBeUndefined();
      expect(lookupMock).not.toHaveBeenCalled();
    });

    it("accepts 1 and yes as truthy values", async () => {
      setEnv("NODE_ENV", "production");
      setEnv("MAI_ALLOW_PRIVATE_URLS", "1");
      await expect(validateBaseUrl("http://10.0.0.5:8080/v1")).resolves.toBeUndefined();
      setEnv("MAI_ALLOW_PRIVATE_URLS", "yes");
      await expect(validateBaseUrl("http://172.16.0.9:3000/v1")).resolves.toBeUndefined();
    });

    it("is case-insensitive and ignores whitespace", async () => {
      setEnv("NODE_ENV", "production");
      setEnv("MAI_ALLOW_PRIVATE_URLS", " TRUE ");
      await expect(validateBaseUrl("http://192.168.1.10:11434/v1")).resolves.toBeUndefined();
    });

    it("keeps the blocklist when unset or falsy in production", async () => {
      setEnv("NODE_ENV", "production");
      setEnv("MAI_ALLOW_PRIVATE_URLS", undefined);
      await expect(validateBaseUrl("http://192.168.1.10:11434/v1")).rejects.toThrowError(SsrfError);
      setEnv("MAI_ALLOW_PRIVATE_URLS", "0");
      await expect(validateBaseUrl("http://192.168.1.10:11434/v1")).rejects.toThrowError(SsrfError);
      setEnv("MAI_ALLOW_PRIVATE_URLS", "false");
      await expect(validateBaseUrl("http://192.168.1.10:11434/v1")).rejects.toThrowError(SsrfError);
    });

    it("still validates the scheme when opted in", async () => {
      setEnv("NODE_ENV", "production");
      setEnv("MAI_ALLOW_PRIVATE_URLS", "true");
      await expect(validateBaseUrl("ftp://192.168.1.10:11434/v1")).rejects.toThrowError(SsrfError);
    });
  });
});

describe("validateBaseUrl (IP literals judged directly, in production mode)", () => {
  const saved: Record<string, string | undefined> = {};

  const setEnv = (key: string, value: string | undefined) => {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  const restoreEnv = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
      delete saved[key];
    }
  };

  beforeEach(() => {
    lookupMock.mockReset();
    setEnv("NODE_ENV", "production");
    setEnv("MAI_ALLOW_PRIVATE_URLS", undefined);
  });
  afterEach(restoreEnv);

  it("allows a public IPv4 literal (self-hosted model on a public address)", async () => {
    await expect(validateBaseUrl("http://203.0.113.10:11434/v1")).resolves.toBeUndefined();
    await expect(validateBaseUrl("https://93.184.216.34/v1")).resolves.toBeUndefined();
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("still blocks loopback, private, link-local and CGNAT literals", async () => {
    for (const url of [
      "http://127.0.0.1:11434/v1",
      "http://192.168.1.10:11434/v1",
      "http://10.0.0.5:8080/v1",
      "http://172.16.0.9:3000/v1",
      "http://169.254.169.254/latest/meta-data",
      "http://100.64.0.1/v1",
      "http://0.0.0.0/v1",
    ]) {
      await expect(validateBaseUrl(url)).rejects.toThrowError(SsrfError);
    }
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("judges bracketed IPv6 literals by address", async () => {
    await expect(validateBaseUrl("http://[2606:4700:4700::1111]:11434/v1")).resolves.toBeUndefined();
    await expect(validateBaseUrl("http://[::1]:11434/v1")).rejects.toThrowError(SsrfError);
    await expect(validateBaseUrl("http://[fe80::1]/v1")).rejects.toThrowError(SsrfError);
    await expect(validateBaseUrl("http://[fc00::1]/v1")).rejects.toThrowError(SsrfError);
    await expect(validateBaseUrl("http://[::ffff:192.168.0.1]/v1")).rejects.toThrowError(SsrfError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("keeps the scheme check for literals", async () => {
    await expect(validateBaseUrl("ftp://203.0.113.10/v1")).rejects.toThrowError(SsrfError);
    await expect(validateBaseUrl("file:///etc/passwd")).rejects.toThrowError(SsrfError);
  });

  it("tags the failure kind so callers can pick an API error code", async () => {
    const policy = await validateBaseUrl("http://10.0.0.5/v1").catch((err: unknown) => err);
    expect(policy).toBeInstanceOf(SsrfError);
    expect((policy as SsrfError).kind).toBe("policy");

    lookupMock.mockRejectedValue(new Error("ENOTFOUND"));
    const dnsFailure = await validateBaseUrl("https://nope.example.com/v1").catch((err: unknown) => err);
    expect(dnsFailure).toBeInstanceOf(SsrfError);
    expect((dnsFailure as SsrfError).kind).toBe("dns");

    lookupMock.mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    const rebind = await validateBaseUrl("https://rebind.example.com/v1").catch((err: unknown) => err);
    expect((rebind as SsrfError).kind).toBe("policy");
  });
});
