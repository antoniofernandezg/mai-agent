import { describe, it, expect } from "vitest";
import { parseFlexibleDate, isIsoDate } from "../date-parse.js";

describe("parseFlexibleDate", () => {
  it("passes through strict ISO dates (and strips trailing time)", () => {
    expect(parseFlexibleDate("2026-06-17")).toBe("2026-06-17");
    expect(parseFlexibleDate("2026-06-17T10:00:00Z")).toBe("2026-06-17");
  });

  it("parses day-month-name forms in Spanish and English", () => {
    expect(parseFlexibleDate("17-jun-2026")).toBe("2026-06-17");
    expect(parseFlexibleDate("17 junio 2026")).toBe("2026-06-17");
    expect(parseFlexibleDate("17-junio-2026")).toBe("2026-06-17");
    expect(parseFlexibleDate("Jun 17, 2026")).toBe("2026-06-17");
    expect(parseFlexibleDate("junio 17 2026")).toBe("2026-06-17");
    // Spanish-only month abbreviations
    expect(parseFlexibleDate("3-ene-2027")).toBe("2027-01-03");
    expect(parseFlexibleDate("1-ago-2026")).toBe("2026-08-01");
    expect(parseFlexibleDate("15-dic-2026")).toBe("2026-12-15");
    expect(parseFlexibleDate("1-sept-2026")).toBe("2026-09-01");
  });

  it("rejects impossible dates", () => {
    expect(parseFlexibleDate("31-feb-2026")).toBeNull();
    expect(parseFlexibleDate("2026-13-45")).toBeNull();
  });

  it("only accepts numeric dates when day/month order is unambiguous", () => {
    expect(parseFlexibleDate("17/06/2026")).toBe("2026-06-17"); // 17 must be the day
    expect(parseFlexibleDate("17-06-2026")).toBe("2026-06-17");
    expect(parseFlexibleDate("06/25/2026")).toBe("2026-06-25"); // 25 must be the day (US order)
    expect(parseFlexibleDate("06/07/2026")).toBeNull(); // ambiguous — no guessing
  });

  it("returns null for garbage and non-strings", () => {
    expect(parseFlexibleDate("garbage")).toBeNull();
    expect(parseFlexibleDate("")).toBeNull();
    expect(parseFlexibleDate(null)).toBeNull();
    expect(parseFlexibleDate(12345)).toBeNull();
    expect(parseFlexibleDate(undefined)).toBeNull();
  });

  it("rejects trailing text that is not a time-of-day suffix", () => {
    expect(parseFlexibleDate("2026-06-17 banana")).toBeNull();
    expect(parseFlexibleDate("2026-06-17Tgarbage")).toBeNull();
    // …but real time components (with or without seconds/tz) still strip cleanly
    expect(parseFlexibleDate("2026-06-17T10:00")).toBe("2026-06-17");
    expect(parseFlexibleDate("2026-06-17 10:00:00.123+02:00")).toBe("2026-06-17");
  });
});

describe("isIsoDate", () => {
  it("accepts only bare valid YYYY-MM-DD calendar dates", () => {
    expect(isIsoDate("2026-06-17")).toBe(true);
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("17-jun-2026")).toBe(false);
    // Datetime-suffixed values must stay coercible (coerceDateFields uses
    // !isIsoDate to route them through parseFlexibleDate), so this is FALSE.
    expect(isIsoDate("2026-06-17T00:00:00Z")).toBe(false);
    expect(isIsoDate("2026-06-17 10:00")).toBe(false);
  });
});
