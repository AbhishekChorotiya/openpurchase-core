// Tests for card number and expiry masking, including caret placement.
import { describe, expect, it } from "vitest";

import { maskCardNumber } from "./mask-card-number.js";
import { maskExpiry } from "./mask-expiry.js";

describe("maskCardNumber", () => {
  it("groups by brand", () => {
    expect(maskCardNumber("4111000000000008", 16, "visa").value).toBe("4111 0000 0000 0008"); // gitleaks:allow
    expect(maskCardNumber("378200000000000", 15, "amex").value).toBe("3782 000000 00000"); // gitleaks:allow
    expect(maskCardNumber("30560000000007", 14, "diners").value).toBe("3056 000000 0007"); // gitleaks:allow
    expect(maskCardNumber("6212000000000000005", 19, "unionpay").value).toBe(
      "6212 0000 0000 0000 005",
    ); // gitleaks:allow
  });

  it("uses 4-4-4-4 for an unknown brand and caps at 19 digits", () => {
    expect(maskCardNumber("99999999999", 11).value).toBe("9999 9999 999");
    expect(maskCardNumber("1".repeat(25), 25).value.replace(/ /g, "")).toHaveLength(19);
  });

  it("caps at the brand's longest length", () => {
    expect(maskCardNumber("378200000000000999", 18, "amex").value).toBe("3782 000000 00000");
  });

  it("keeps the caret at the end while typing", () => {
    expect(maskCardNumber("4", 1, "visa")).toEqual({ value: "4", caret: 1 });
    expect(maskCardNumber("4242", 4, "visa")).toEqual({ value: "4242", caret: 4 });
    expect(maskCardNumber("42425", 5, "visa")).toEqual({ value: "4242 5", caret: 6 });
  });

  it("puts the caret before the space after backspacing over it", () => {
    // "4242 5" with the caret after the space, backspace removes the space.
    expect(maskCardNumber("42425", 4, "visa")).toEqual({ value: "4242 5", caret: 4 });
  });

  it("keeps the caret on the edited digit for a mid-string insert", () => {
    // Typed a 9 after "4242 " in "4242 4242".
    expect(maskCardNumber("4242 94242", 6, "visa")).toEqual({ value: "4242 9424 2", caret: 6 });
    // Typed a 9 in the middle of the first group.
    expect(maskCardNumber("42942 4242", 3, "visa")).toEqual({ value: "4294 2424 2", caret: 3 });
  });

  it("cleans pasted spaces and dashes", () => {
    const result = maskCardNumber("4111-0000 0000-0008", 19, "visa"); // gitleaks:allow
    expect(result).toEqual({ value: "4111 0000 0000 0008", caret: 19 }); // gitleaks:allow
  });

  it("clamps an out-of-range caret and handles empty input", () => {
    expect(maskCardNumber("", 0)).toEqual({ value: "", caret: 0 });
    expect(maskCardNumber("4242", 99, "visa").caret).toBe(4);
    expect(maskCardNumber("4242", -3, "visa").caret).toBe(0);
  });
});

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
