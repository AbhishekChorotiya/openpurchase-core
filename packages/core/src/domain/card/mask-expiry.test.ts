// Tests for expiry masking, including caret placement.
import { describe, expect, it } from "vitest";

import { maskExpiry } from "./mask-expiry.js";

describe("maskExpiry", () => {
  it("formats as MM / YY", () => {
    expect(maskExpiry("1226", 4)).toEqual({ value: "12 / 26", caret: 7 });
    expect(maskExpiry("12/26", 5).value).toBe("12 / 26");
  });

  it("adds the separator when the month is complete", () => {
    expect(maskExpiry("1", 1)).toEqual({ value: "1", caret: 1 });
    expect(maskExpiry("12", 2)).toEqual({ value: "12 / ", caret: 5 });
  });

  it("prefixes 0 for months 2-9", () => {
    expect(maskExpiry("2", 1)).toEqual({ value: "02 / ", caret: 5 });
    expect(maskExpiry("9", 1).value).toBe("09 / ");
    expect(maskExpiry("1", 1).value).toBe("1");
  });

  it("deletes across the separator", () => {
    // "12 / 2" -> backspace the 2.
    expect(maskExpiry("12 / ", 5)).toEqual({ value: "12", caret: 2 });
    // "12 / " -> backspace the trailing space.
    expect(maskExpiry("12 /", 4)).toEqual({ value: "12", caret: 2 });
    // Backspace over the separator when a year digit follows.
    expect(maskExpiry("12 /2", 4)).toEqual({ value: "12 / 2", caret: 2 });
  });

  it("keeps the caret on the edited digit for a mid-string insert", () => {
    expect(maskExpiry("12 / 326", 7)).toEqual({ value: "12 / 32", caret: 7 });
    expect(maskExpiry("132 / 26", 2)).toEqual({ value: "13 / 22", caret: 2 });
  });

  it("limits to four digits", () => {
    expect(maskExpiry("122612", 6).value).toBe("12 / 26");
  });
});
