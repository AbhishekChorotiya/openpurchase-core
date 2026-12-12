// Tests for expiry validation with an injected clock.
import { describe, expect, it } from "vitest";

import { isExpiryPast, validateExpiry } from "./card-expiry.js";

const NOW = Date.UTC(2026, 5, 15); // 15 June 2026

describe("validateExpiry", () => {
  it("accepts the current month and later", () => {
    expect(validateExpiry("06", "26", NOW)).toEqual({
      ok: true,
      value: { month: "06", year: "2026" },
    });
    expect(validateExpiry("12", "2030", NOW)).toEqual({
      ok: true,
      value: { month: "12", year: "2030" },
    });
    expect(validateExpiry("7", "26", NOW).ok).toBe(true);
  });

  it("accepts the last day of the current month", () => {
    expect(validateExpiry("06", "26", Date.UTC(2026, 5, 30, 23, 59)).ok).toBe(true);
    expect(validateExpiry("06", "26", Date.UTC(2026, 6, 1)).ok).toBe(false);
  });

  it("rejects last month and earlier years as in the past", () => {
    expect(validateExpiry("05", "26", NOW)).toEqual({ ok: false, error: "expiry_in_past" });
    expect(validateExpiry("12", "25", NOW)).toEqual({ ok: false, error: "expiry_in_past" });
  });

  it("rejects months outside 1-12", () => {
    expect(validateExpiry("00", "27", NOW)).toEqual({ ok: false, error: "expiry_invalid" });
    expect(validateExpiry("13", "27", NOW)).toEqual({ ok: false, error: "expiry_invalid" });
    expect(validateExpiry("ab", "27", NOW)).toEqual({ ok: false, error: "expiry_invalid" });
  });

  it("treats a 2-digit year as 20YY", () => {
    expect(validateExpiry("01", "99", NOW)).toEqual({ ok: false, error: "expiry_invalid" });
    expect(validateExpiry("01", "27", NOW).ok).toBe(true);
  });

  it("allows up to 50 years ahead", () => {
    expect(validateExpiry("06", "2076", NOW).ok).toBe(true);
    expect(validateExpiry("07", "2076", NOW)).toEqual({ ok: false, error: "expiry_invalid" });
  });

  it("reports missing parts as incomplete", () => {
    expect(validateExpiry("", "", NOW)).toEqual({ ok: false, error: "expiry_incomplete" });
    expect(validateExpiry("06", "", NOW)).toEqual({ ok: false, error: "expiry_incomplete" });
    expect(validateExpiry("06", "2", NOW)).toEqual({ ok: false, error: "expiry_incomplete" });
    expect(validateExpiry("06", "202", NOW)).toEqual({ ok: false, error: "expiry_incomplete" });
  });
});

describe("isExpiryPast", () => {
  const december = Date.UTC(2026, 11, 15);

  it("treats the current month as still valid, through its last day", () => {
    expect(isExpiryPast(12, 2026, december)).toBe(false);
    expect(isExpiryPast(12, 2026, Date.UTC(2026, 11, 31, 23, 59, 59))).toBe(false);
  });

  it("expires the card when its month is over", () => {
    expect(isExpiryPast(11, 2026, december)).toBe(true);
    expect(isExpiryPast(12, 2026, Date.UTC(2027, 0, 1))).toBe(true);
    expect(isExpiryPast(1, 2025, december)).toBe(true);
  });

  it("keeps later months and years valid", () => {
    expect(isExpiryPast(1, 2027, december)).toBe(false);
    expect(isExpiryPast(6, 2030, december)).toBe(false);
  });
});
