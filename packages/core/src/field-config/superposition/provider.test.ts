import { describe, expect, it } from "vitest";

import { createSuperpositionFieldConfig, type SuperpositionConfigSource } from "./provider.js";

const REQUIRED = "dynamic_fields.billing.address.city._is_required";

function source(conditions: Record<string, unknown>[]): SuperpositionConfigSource {
  return {
    profile: { alwaysCollectBillingFromWallet: false, alwaysCollectShippingFromWallet: false },
    paymentMethods: [
      {
        paymentMethod: "card",
        paymentMethodType: "credit",
        criteria: undefined,
        rules: [{ value: "x", connectors: ["stripe"] }],
      },
    ],
    raw: {
      reveal: () => ({
        contexts: conditions.map((condition, index) => ({
          condition,
          override_with_keys: ["o"],
          priority: index,
        })),
        overrides: { o: { [REQUIRED]: true } },
        defaultConfigs: { [REQUIRED]: false },
        dimensions: {},
        ids: {},
      }),
    },
  };
}

const request = {
  paymentMethod: "card",
  category: "card",
  experience: undefined,
  banks: [],
  dimensions: undefined,
  cardNetworks: { credit: ["Visa"] },
  mandateType: "non_mandate",
  intentHasEmail: false,
} as const;

describe("createSuperpositionFieldConfig", () => {
  it("reports that country changes the result only when a context conditions on it", () => {
    const withCountry = createSuperpositionFieldConfig(
      source([{ payment_method: "card", country: "US" }]),
    );
    const without = createSuperpositionFieldConfig(source([{ payment_method: "card" }]));
    expect(withCountry.fieldsFor(request).dependsOnCountry).toBe(true);
    expect(without.fieldsFor(request).dependsOnCountry).toBe(false);
  });

  it("reports its own counts through the neutral providerCounts record", () => {
    const provider = createSuperpositionFieldConfig(source([{ payment_method: "card" }]));
    const { diagnostics } = provider.fieldsFor(request);
    expect(Object.keys(diagnostics.providerCounts).sort()).toEqual([
      "droppedCountries",
      "nonRegularDimensions",
      "unknownKinds",
      "unknownRules",
      "unsupportedConditions",
    ]);
    expect(Object.keys(diagnostics).sort()).toEqual([
      "droppedRegexes",
      "optionsConflicts",
      "providerCounts",
      "rejectedTargets",
    ]);
  });

  it("memoises results per request", () => {
    const provider = createSuperpositionFieldConfig(source([{ payment_method: "card" }]));
    const first = provider.fieldsFor(request);
    expect(first.specs.map((spec) => spec.id)).toEqual([]);
    expect(first.isCached).toBe(false);
    expect(provider.fieldsFor(request).isCached).toBe(true);
  });
});
