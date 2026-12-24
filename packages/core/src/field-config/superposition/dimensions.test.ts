import { describe, expect, it } from "vitest";

import { markSensitive } from "../../lib/brand.js";
import {
  buildEvaluationContext,
  cardWireType,
  mandateType,
  normalizeCountry,
} from "./dimensions.js";
import type { ConnectorRules } from "./provider-inputs.js";

const rules: ConnectorRules = {
  raw: { contexts: [], overrides: {}, default_configs: {}, dimensionEnums: {} },
  ids: { profile_id: "pro_x", processor_merchant_id: "m_x" },
  profile: {
    shouldAlwaysCollectBillingFromWallet: false,
    shouldAlwaysCollectShippingFromWallet: true,
  },
  pairs: [],
};

describe("mandateType", () => {
  it.each([
    ["payment", "non_mandate"],
    ["recurring", "non_mandate"],
    ["setup", "mandate"],
    ["payment-and-save", "mandate"],
  ] as const)("%s -> %s", (kind, expected) => {
    expect(mandateType(kind)).toBe(expected);
  });
});

describe("normalizeCountry", () => {
  const allowed = ["US", "DE", "AC"];
  const country = (value: string) => normalizeCountry(markSensitive(value), allowed);

  it("trims and uppercases", () => {
    expect(country(" de ")).toBe("DE");
    expect(country("us")).toBe("US");
  });
  it("drops unknown values and a missing enum", () => {
    expect(country("ZZ")).toBeUndefined();
    expect(country("")).toBeUndefined();
    expect(country("USA")).toBeUndefined();
    expect(normalizeCountry(markSensitive("US"), undefined)).toBeUndefined();
    expect(normalizeCountry(undefined, allowed)).toBeUndefined();
  });
});

describe("cardWireType", () => {
  it("maps credit and debit only", () => {
    expect(cardWireType("credit")).toBe("Credit");
    expect(cardWireType(" Debit ")).toBe("Debit");
    expect(cardWireType("ideal")).toBeUndefined();
  });
});

describe("buildEvaluationContext", () => {
  it("builds the per-pair context", () => {
    const context = buildEvaluationContext({
      rules: { ...rules, currency: "usd" },
      pair: { paymentMethodType: "Credit", connector: "Stripe" },
      country: "US",
      mandate: "mandate",
    });
    expect(context).toEqual({
      payment_method: "Card",
      payment_method_type: "Credit",
      connector: "stripe",
      mandate_type: "mandate",
      always_collect_billing_details_from_wallet_connector: false,
      always_collect_shipping_details_from_wallet_connector: true,
      country: "US",
      currency: "USD",
      profile_id: "pro_x",
      processor_merchant_id: "m_x",
    });
  });

  it("omits country, currency and ids that are absent", () => {
    const context = buildEvaluationContext({
      rules: { ...rules, ids: {} },
      pair: { paymentMethodType: "Debit", connector: "a" },
      mandate: "non_mandate",
    });
    expect(Object.keys(context)).not.toContain("country");
    expect(Object.keys(context)).not.toContain("currency");
    expect(Object.keys(context)).not.toContain("profile_id");
  });

  it("uses the method's own payment_method and type, and omits a type the config lacks", () => {
    const method = buildEvaluationContext({
      rules,
      pair: { paymentMethodType: "Ideal", connector: "stripe" },
      mandate: "non_mandate",
      paymentMethod: "BankRedirect",
    });
    expect(method).toMatchObject({ payment_method: "BankRedirect", payment_method_type: "Ideal" });
    const typeless = buildEvaluationContext({
      rules,
      pair: { paymentMethodType: undefined, connector: "adyen" },
      mandate: "non_mandate",
      paymentMethod: "Wallet",
    });
    expect(typeless).toMatchObject({ payment_method: "Wallet", connector: "adyen" });
    expect(Object.keys(typeless)).not.toContain("payment_method_type");
  });
});
