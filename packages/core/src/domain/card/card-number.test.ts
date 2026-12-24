// Tests for brand detection and card number validation.
import { describe, expect, it } from "vitest";

import type { CardBrand } from "./card-brand.js";
import { CARD_BRAND_SPECS } from "./brands.js";
import { validateCardNumber } from "./card-number.js";
import { detectBrand } from "./detect-brand.js";

// Test PANs that pass Luhn. Cartes Bancaires, Interac and eftpos AU have no prefix of their own.
const PANS: readonly (readonly [CardBrand, string])[] = [
  ["visa", "4111000000000008"],
  ["visa", "4111000000000000001"],
  ["mastercard", "5555000000000008"],
  ["mastercard", "2221000000000009"],
  ["amex", "378200000000000"],
  ["discover", "6011000000000004"],
  ["discover", "6011000000000000001"],
  ["diners", "30560000000007"],
  ["diners", "3600000000000008"],
  ["jcb", "3530000000000003"],
  ["unionpay", "6212000000000001"],
  ["unionpay", "6212000000000000005"],
  ["maestro", "5018000000000009"],
  ["maestro", "6759000000000000005"],
  ["maestro", "501800000009"],
  ["rupay", "6522000000000006"],
  ["elo", "4011780000000006"],
  ["elo", "6363680000000007"],
  ["mir", "2200000000000004"],
];

describe("brand table", () => {
  it("has a spec for every brand with sane rules", () => {
    expect(Object.keys(CARD_BRAND_SPECS).sort()).toEqual(
      [
        "visa",
        "mastercard",
        "amex",
        "discover",
        "diners",
        "jcb",
        "unionpay",
        "maestro",
        "rupay",
        "cartes_bancaires",
        "interac",
        "elo",
        "mir",
        "eftpos_au",
      ].sort(),
    );
    expect(CARD_BRAND_SPECS.amex).toMatchObject({
      cvcLength: 4,
      panLengths: [15],
      wireNetwork: "AmericanExpress",
    });
    expect(CARD_BRAND_SPECS.visa.cvcLength).toBe(3);
  });
});

describe("validateCardNumber", () => {
  it.each(PANS)("accepts a %s number: %s", (brand, pan) => {
    const result = validateCardNumber(pan);
    expect(result.ok && result.value.brand).toBe(brand);
    expect(result.ok && result.value.digits).toBe(pan);
  });

  it("accepts spaces and dashes", () => {
    const result = validateCardNumber("4111 0000-0000 0008");
    expect(result.ok && result.value.digits).toBe("4111000000000008");
  });

  it("accepts 19-digit UnionPay and Maestro, 15-digit Amex", () => {
    expect(validateCardNumber("6212000000000000005").ok).toBe(true);
    expect(validateCardNumber("6759000000000000005").ok).toBe(true);
    expect(validateCardNumber("378200000000000").ok).toBe(true);
  });

  it("separates incomplete from invalid", () => {
    expect(validateCardNumber("")).toEqual({ ok: false, error: "card_number_incomplete" });
    expect(validateCardNumber("4111")).toEqual({ ok: false, error: "card_number_incomplete" });
    expect(validateCardNumber("37820000000")).toEqual({
      ok: false,
      error: "card_number_incomplete",
    });
    expect(validateCardNumber("4111abcd")).toEqual({ ok: false, error: "card_number_invalid" });
    expect(validateCardNumber("9999999999999999")).toEqual({
      ok: false,
      error: "card_number_invalid",
    });
    // Longer than any Amex number.
    expect(validateCardNumber("3782000000000000000")).toEqual({
      ok: false,
      error: "card_number_invalid",
    });
  });

  it("rejects a Luhn failure", () => {
    expect(validateCardNumber("4111000000000009")).toEqual({
      ok: false,
      error: "card_number_invalid",
    });
    expect(validateCardNumber("378200000000001")).toEqual({
      ok: false,
      error: "card_number_invalid",
    });
  });

  it("rejects brands that are not allowed", () => {
    const options = { allowedBrands: ["visa", "mastercard"] as const };
    expect(validateCardNumber("4111000000000008", options).ok).toBe(true);
    expect(validateCardNumber("378200000000000", options)).toEqual({
      ok: false,
      error: "card_brand_unsupported",
    });
  });

  it("reports an unambiguous number as certain", () => {
    const result = validateCardNumber("4111000000000008");
    expect(result.ok && result.value.certainty).toBe("certain");
  });
});

describe("detectBrand", () => {
  it("returns nothing for empty or unknown prefixes", () => {
    expect(detectBrand("")).toEqual([]);
    expect(detectBrand("9")).toEqual([]);
  });

  it("is certain once a prefix identifies one brand", () => {
    expect(detectBrand("4111")).toEqual([{ brand: "visa", certainty: "certain" }]);
    expect(detectBrand("34")).toEqual([{ brand: "amex", certainty: "certain" }]);
  });

  it("is possible for ambiguous prefixes, strongest first", () => {
    const matches = detectBrand("4");
    expect(matches[0]).toEqual({ brand: "visa", certainty: "possible" });
    expect(matches.length).toBeGreaterThan(1);
    expect(matches.every((match) => match.certainty === "possible")).toBe(true);
  });

  it("ignores spaces", () => {
    expect(detectBrand("4111 11")[0]?.brand).toBe("visa");
  });
});
