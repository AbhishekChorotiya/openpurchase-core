// Tests for the reverse network lookup of the brand table.
import { describe, expect, it } from "vitest";

import { brandFromNetworkName, CARD_BRAND_SPECS } from "./brands.js";

describe("brandFromNetworkName", () => {
  it.each([
    ["Visa", "visa"],
    ["Mastercard", "mastercard"],
    ["AmericanExpress", "amex"],
    ["DinersClub", "diners"],
    ["CartesBancaires", "cartes_bancaires"],
    ["EftposAustralia", "eftpos_au"],
    ["UnionPay", "unionpay"],
  ])("maps the backend network %s to %s", (network, brand) => {
    expect(brandFromNetworkName(network)).toBe(brand);
  });

  it.each([
    ["VISA", "visa"],
    ["master card", "mastercard"],
    ["american-express", "amex"],
    ["Cartes Bancaires", "cartes_bancaires"],
    ["elo", "elo"],
  ])("reads the scheme %s in any case and spacing", (scheme, brand) => {
    expect(brandFromNetworkName(scheme)).toBe(brand);
  });

  it.each(["Star", "Pulse", "", "nonsense"])("returns undefined for %j", (name) => {
    expect(brandFromNetworkName(name)).toBeUndefined();
  });

  it("covers every brand of the table by its own name", () => {
    for (const brand of Object.keys(CARD_BRAND_SPECS)) {
      expect(brandFromNetworkName(brand)).toBe(brand);
    }
  });
});
