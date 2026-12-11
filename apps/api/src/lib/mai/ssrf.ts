import { isIP } from "node:net";
import dns from "node:dns/promises";

/**
 * Why the guard rejected a URL: `policy` = the URL/address itself is forbidden
 * (scheme, internal hostname, private range), `dns` = the host could not be
 * resolved at all. Callers map these to different API error codes — a policy
 * violation means "fix your configured base URL", a DNS failure means "the
 * provider host is unreachable".
 */
export type SsrfFailureKind = "policy" | "dns";

/**
 * Thrown when a base URL fails the guard. Deliberately carries NO client-facing
 * error code: callers translate `kind` into a localized API code (see
 * `assertEndpointAllowed` in providers.ts — policy → `mai.baseUrlInvalid`,
 * dns → `mai.providerUnreachable`). A `code` property here used to name
 * `mai.baseUrlForbidden`, which exists in no locale bundle.
 */
export class SsrfError extends Error {
  kind: SsrfFailureKind;
  constructor(message?: string, kind: SsrfFailureKind = "policy") {
    super(message || "base URL is not allowed");
    this.kind = kind;
  }
}

/**
 * Fetch init for every request to a provider base URL: refuse redirects.
 *
 * undici follows up to 20 hops by default and the fetch spec only strips
 * `Authorization` on a cross-origin redirect — a custom `x-api-key` (Anthropic)
 * is forwarded to the redirect target. Without this, a base URL that passes
 * `validateBaseUrl` could 30x the request (and the decrypted BYOK key) to
 * `169.254.169.254` or another internal service, re-opening the exact egress
 * channel the per-turn guard closes. Provider APIs never legitimately redirect
 * a POST, so the refusal surfaces as `mai.providerError` ("fetch failed")
 * through the existing adapter/ping error handlers; the fix on the operator
 * side is to configure the final URL.
 *
 * Applied to EVERY outbound provider call that carries credentials: the chat
 * adapters, ping, the app-side search providers (Tavily/Brave/SerpAPI/
 * DuckDuckGo) and the vision attachment model — a redirect must never forward
 * an Authorization/x-api-key header to an unvalidated host.
 */
export const NO_REDIRECT_INIT: Pick<RequestInit, "redirect"> = { redirect: "error" };

function ipv4BlockedNumeric(n: bigint): boolean {
  const a = Number((n >> 24n) & 0xffn);
  const b = Number((n >> 16n) & 0xffn);
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  return false;
}

/** True for malformed / loopback / private / link-local / unspecified IPv4. */
export function ipv4Blocked(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const value = parts.reduce((acc, n) => (acc << 8n) | BigInt(n), 0n);
  return ipv4BlockedNumeric(value);
}

function parseIpv6(addr: string): bigint | null {
  if (!addr.includes(":")) return null;
  if (addr.includes(":::") || (addr.match(/::/g) ?? []).length > 1) return null;

  // Trailing IPv4 dotted-quad (e.g. ::ffff:93.184.216.34) → two hex groups.
  let work = addr;
  const v4 = work.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) {
    const octets = (v4[2] as string).split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((octets[0] as number) << 8) | (octets[1] as number);
    const lo = ((octets[2] as number) << 8) | (octets[3] as number);
    work = `${v4[1]}${hi.toString(16)}:${lo.toString(16)}`;
  }

  const [head, tail = ""] = work.split("::");
  const headGroups = head === "" ? [] : head.split(":");
  const tailGroups = tail === "" ? [] : tail.split(":");
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 0 || (!work.includes("::") && missing !== 0)) return null;
  const groups = [...headGroups, ...Array<number>(Math.max(0, missing)).fill(0), ...tailGroups];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(String(g))) return null;
    value = (value << 16n) | BigInt(parseInt(String(g), 16));
  }
  return value;
}

/** True for malformed / loopback / private / link-local / unspecified IPv6. */
export function ipv6Blocked(ip: string): boolean {
  const value = parseIpv6(ip);
  if (value === null) return true;
  if (value === 0n) return true; // :: unspecified
  if (value === 1n) return true; // ::1 loopback
  if (value >> 118n === 0x3fan) return true; // fe80::/10 link-local
  if (value >> 121n === 0x7en) return true; // fc00::/7 unique local
  if (value >> 32n === 0xffffn) {
    // ::ffff:x — IPv4-mapped; judge the embedded IPv4 address.
    return ipv4BlockedNumeric(value & 0xffffffffn);
  }
  return false;
}

/** True for IPs that must never be fetchable: loopback, private, link-local, unspecified, CGNAT. */
export function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return ipv4Blocked(ip);
  if (family === 6) return ipv6Blocked(ip);
  return true;
}

const BLOCKED_HOSTNAME_SUFFIXES = [".localhost", ".local", ".internal"];

/** Lowercase + strip the trailing dot — the ONE normalization both guard paths share. */
function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "");
}

/**
 * The IP literal a hostname represents, or null when it is a DNS name.
 * `URL.hostname` keeps the brackets around IPv6 literals ("[::1]") and `isIP()`
 * rejects bracketed input, so they must be stripped before judging.
 */
function literalIp(hostname: string): string | null {
  const host = normalizeHost(hostname);
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return isIP(bare) ? bare : null;
}

/**
 * True for hostnames that must never be fetchable (judged without resolving
 * DNS). IP literals are judged here too, with `isBlockedIp`: loopback/private/
 * link-local literals are rejected while public ones (e.g. a self-hosted model
 * at `http://203.0.113.10:11434/v1`) still pass. Keeping the literal check in
 * this function makes `validateBaseUrlSync` self-sufficient — a future caller
 * reaching for the sync guard cannot silently re-open private-literal egress.
 */
export function isBlockedHostname(hostname: string): boolean {
  const host = normalizeHost(hostname);
  const literal = literalIp(host);
  if (literal) return isBlockedIp(literal);
  if (host === "localhost") return true;
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Sync portion of the guard: scheme + hostname AND IP-literal range checks. */
export function validateBaseUrlSync(rawUrl: string): void {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError("base URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError(`scheme not allowed: ${url.protocol}`);
  }
  if (isBlockedHostname(url.hostname)) {
    throw new SsrfError(`host not allowed: ${url.hostname}`);
  }
}

/**
 * Whether the private-range blocklist is lifted: always outside production
 * (local models), or in production when the operator explicitly opts in via
 * MAI_ALLOW_PRIVATE_URLS — for self-hosted/LAN deployments where Ollama &
 * friends legitimately live on private addresses.
 */
function privateRangesAllowed(): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  const flag = (process.env.MAI_ALLOW_PRIVATE_URLS ?? "").trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

/**
 * Full guard for user-supplied base URLs (custom provider). Default in
 * production: sync checks + DNS resolution, rejecting any resolved address in
 * a blocked range. The blocklist is lifted (scheme/URL validation still
 * applies) outside production, or when MAI_ALLOW_PRIVATE_URLS is truthy.
 *
 * Called at config-save time AND once per outbound MAI turn
 * (`resolveValidatedEndpoint` / `pingProvider` in providers.ts) — a URL that
 * was safe when saved can later resolve to an internal address (DNS
 * rebinding), which would proxy internal services and leak the BYOK key.
 */
export async function validateBaseUrl(rawUrl: string): Promise<void> {
  if (privateRangesAllowed()) {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new SsrfError("base URL is not a valid URL");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new SsrfError(`scheme not allowed: ${url.protocol}`);
    }
    return;
  }

  validateBaseUrlSync(rawUrl);
  const url = new URL(rawUrl);

  // IP literals were already judged by the sync guard above; only DNS names
  // need resolution. (Re-checking the literal here would be redundant.)
  if (literalIp(url.hostname)) return;

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(url.hostname, { all: true, verbatim: true });
  } catch {
    throw new SsrfError(`could not resolve host: ${url.hostname}`, "dns");
  }
  for (const { address } of addresses) {
    if (isBlockedIp(address)) {
      throw new SsrfError(`host resolves to a forbidden address: ${address}`);
    }
  }
}
