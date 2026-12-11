/**
 * Flexible date parsing for free-form model/user input (MAI proposals, e.g.
 * `date: "17-jun-2026"`). Returns a canonical `YYYY-MM-DD` string, or null
 * when the input cannot be parsed unambiguously — callers let the strict Zod
 * schema reject the original value with a hint instead of ever writing a
 * misparsed date (LogEntry.date is NOT NULL, and a wrong-but-parseable date
 * is worse than a rejected call).
 */

const MONTHS: Record<string, number> = {
  jan: 0, ene: 0,
  feb: 1,
  mar: 2,
  apr: 3, abr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7, ago: 7,
  sep: 8, set: 8, sept: 8,
  oct: 9,
  nov: 10,
  dec: 11, dic: 11,
};

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const BARE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_RE = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;
const MONTH_NAME_RE = new RegExp(
  `^(\\d{1,2})(?:º|°|\\.)?[\\s-]+([a-záéíóú]+)[\\s,.-]+(\\d{4})$` +
  `|^([a-záéíóú]+)[\\s.-]+(\\d{1,2})(?:º|°)?,?[\\s-]+(\\d{4})$`,
  "i",
);

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** Canonical `YYYY-MM-DD` for a triple, or null for impossible dates. */
function isoOf(year: number, month: number, day: number): string | null {
  if (year < 1000 || year > 9999 || month < 0 || month > 11 || day < 1) return null;
  if (day > daysInMonth(year, month)) return null;
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthFromName(raw: string): number | null {
  const key = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .slice(0, 4);
  if (key in MONTHS) return MONTHS[key]!;
  return MONTHS[raw.toLowerCase().slice(0, 3)] ?? null;
}

/**
 * Parse a human-written date into `YYYY-MM-DD`. Accepted: ISO-8601
 * (`2026-06-17`, with an optional time-of-day suffix), day+month-name
 * (`17-jun-2026`, "17 junio 2026", "Jun 17, 2026" — English and Spanish month
 * names), and fully-unambiguous numeric dates only (one side must exceed 12 to
 * settle day/month order; ambiguous ones return null rather than guess).
 * Trailing text that is not a time component is rejected, never stripped.
 */
export function parseFlexibleDate(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (!s) return null;

  const iso = s.match(ISO_RE);
  if (iso) {
    const [, y, m, d] = iso as unknown as [string, string, string, string];
    return isoOf(Number(y), Number(m) - 1, Number(d));
  }

  const monthName = s.match(MONTH_NAME_RE);
  if (monthName) {
    if (monthName[1] !== undefined) {
      // "17-jun-2026" / "17 junio 2026"
      const m = monthFromName(monthName[2]!);
      return m === null ? null : isoOf(Number(monthName[3]!), m, Number(monthName[1]));
    }
    // "jun 17, 2026" / "Junio 17 2026"
    const m = monthFromName(monthName[4]!);
    return m === null ? null : isoOf(Number(monthName[6]!), m, Number(monthName[5]!));
  }

  const numeric = s.match(NUMERIC_RE);
  if (numeric) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const year = Number(numeric[3]);
    // Only settle day/month order when one side must be the day (> 12).
    // Ambiguous "06/07/2026" is rejected — a silently flipped date on a
    // maintenance record is worse than a rejected call.
    if (a > 12 && b <= 12) return isoOf(year, b - 1, a);
    if (b > 12 && a <= 12) return isoOf(year, a - 1, b);
    return null;
  }

  return null;
}

/**
 * True when the string is already a bare `YYYY-MM-DD` calendar date — the exact
 * shape Zod's `z.string().date()` accepts. Datetime-suffixed strings return
 * false on purpose: `coerceDateFields` then routes them through
 * `parseFlexibleDate`, which strips the time, instead of rejecting them.
 */
export function isIsoDate(input: unknown): boolean {
  if (typeof input !== "string") return false;
  const s = input.trim();
  if (!BARE_ISO_RE.test(s)) return false;
  return parseFlexibleDate(s) !== null;
}
