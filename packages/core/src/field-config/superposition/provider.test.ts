import { describe, expect, it } from "vitest";

import { createSuperpositionFieldConfig, type SuperpositionConfigSource } from "./provider.js";

const REQUIRED = "dynamic_fields.billing.address.city._is_required";

function source(conditions: Record<string, unknown>[]): SuperpositionConfigSource {
  return {
    profile: {
      shouldAlwaysCollectBillingFromWallet: false,
      shouldAlwaysCollectShippingFromWallet: false,
    },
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
  kind: "card",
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
    expect(withCountry.fieldsFor(request).isCountrySensitive).toBe(true);
    expect(without.fieldsFor(request).isCountrySensitive).toBe(false);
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

describe("createSuperpositionFieldConfig for a registry method", () => {
  const bankPath = "dynamic_fields.bank_redirect.eps.bank_name";
  const eps = {
    paymentMethod: "eps",
    category: "bank_redirect",
    kind: "redirect",
    experience: "redirect_to_url",
    banks: ["bank_austria", "erste_bank_und_sparkassen"],
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Eps" },
    cardNetworks: {},
    mandateType: "non_mandate",
    intentHasEmail: false,
  } as const;

  function epsSource(): SuperpositionConfigSource {
    return {
      profile: {
        shouldAlwaysCollectBillingFromWallet: false,
        shouldAlwaysCollectShippingFromWallet: false,
      },
      paymentMethods: [
        {
          paymentMethod: "bank_redirect",
          paymentMethodType: "eps",
          criteria: "bank_name",
          rules: [
            { value: "bank_austria", connectors: ["stripe"] },
            { value: "other_bank", connectors: ["elsewhere"] },
          ],
        },
      ],
      raw: {
        reveal: () => ({
          // Matches the method's own dimensions only: a card or another method gets nothing.
          contexts: [
            {
              id: "c",
              condition: { payment_method: "BankRedirect", payment_method_type: "Eps" },
              override_with_keys: ["o"],
              priority: 1,
            },
          ],
          overrides: { o: { [`${bankPath}._is_required`]: true } },
          defaultConfigs: {
            [`${bankPath}._is_required`]: false,
            [`${bankPath}._confirm_request_write_path`]:
              "payment_method_data.bank_redirect.eps.bank_name",
            [`${bankPath}._field_render_type`]: "BankNamesSelect",
            // The recorded config lists the iDEAL banks here, in PascalCase.
            [`${bankPath}._dropdown_options`]: ["AbnAmro", "Ing"],
          },
          dimensions: {},
          ids: {},
        }),
      },
    };
  }

  it("offers the banks the payment lists instead of the config's dropdown", () => {
    const { specs } = createSuperpositionFieldConfig(epsSource()).fieldsFor(eps);
    expect(specs).toHaveLength(1);
    expect(specs[0]).toMatchObject({
      id: "bank_redirect.eps.bank_name",
      kind: "bank",
      options: ["bank_austria", "erste_bank_und_sparkassen"],
    });
  });

  it("leaves the choice open when the payment lists no banks, never the config's other casing", () => {
    const { specs } = createSuperpositionFieldConfig(epsSource()).fieldsFor({ ...eps, banks: [] });
    expect(specs[0]).toMatchObject({ kind: "bank" });
    expect(specs[0]).not.toHaveProperty("options");
  });

  it("does not answer a card from the method's context, nor mix two methods in the memo", () => {
    const provider = createSuperpositionFieldConfig(epsSource());
    expect(provider.fieldsFor(request).specs).toEqual([]);
    expect(provider.fieldsFor(eps).specs).toHaveLength(1);
    expect(provider.fieldsFor({ ...eps, paymentMethod: "ideal" }).specs).toEqual([]);
    expect(provider.fieldsFor({ ...eps, banks: ["bank_austria"] }).isCached).toBe(false);
  });

  it("has no form for a method the config does not make eligible", () => {
    const { specs } = createSuperpositionFieldConfig(epsSource()).fieldsFor({
      ...eps,
      paymentMethod: "przelewy24",
      dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Przelewy24" },
    });
    expect(specs).toEqual([]);
  });
});
