// Evaluation of the trimmed recorded config (fake ids): per-pair sets, union vs a Stripe-only connector set.
import { describe, expect, it } from "vitest";

import fixture from "../sdk-config-card.fixtures.json" with { type: "json" };
import { selectCardPairs } from "../connectors.js";
import { buildEvaluationContext, mandateType, normalizeCountry } from "../dimensions.js";
import { markSensitive } from "../../../lib/brand.js";
import type { ConnectorPair, ConnectorRules, RawCacConfig } from "../provider-inputs.js";
import { type CompiledCac, compileCac } from "./compile.js";
import { evaluateCac } from "./evaluate.js";

const raw: RawCacConfig = {
  contexts: fixture.raw_configs.contexts,
  overrides: fixture.raw_configs.overrides,
  default_configs: fixture.raw_configs.default_configs,
  dimensionEnums: { country: fixture.raw_configs.dimensions.country.schema.enum },
};
const compiled: CompiledCac = compileCac(raw);

// Recorded E1 card networks per wire type (cards/payment-methods.json).
const NETWORKS = {
  credit: [
    "CartesBancaires",
    "JCB",
    "UnionPay",
    "Discover",
    "Mastercard",
    "DinersClub",
    "Visa",
    "AmericanExpress",
    "Interac",
  ],
  debit: [
    "Star",
    "AmericanExpress",
    "UnionPay",
    "Accel",
    "CartesBancaires",
    "Visa",
    "Interac",
    "DinersClub",
    "Nyce",
    "Discover",
    "JCB",
    "Mastercard",
    "Pulse",
  ],
};

const rules: ConnectorRules = {
  raw,
  ids: {
    profile_id: fixture.context_used.profile_id,
    processor_merchant_id: fixture.context_used.processor_merchant_id,
    organization_id: fixture.context_used.organization_id,
    provider_merchant_id: fixture.context_used.provider_merchant_id,
  },
  profile: {
    shouldAlwaysCollectBillingFromWallet: false,
    shouldAlwaysCollectShippingFromWallet: false,
  },
  pairs: [],
};

/** Required non-card field bases, unioned over pairs. */
function requiredUnion(pairs: readonly ConnectorPair[], country: string | undefined): string[] {
  const out = new Set<string>();
  for (const pair of pairs) {
    const context = buildEvaluationContext({ rules, pair, country, mandate: "non_mandate" });
    const fields = evaluateCac(compiled, context);
    for (const base of fields.bases()) {
      if (!base.startsWith("card.") && fields.get(base, "_is_required") === true) out.add(base);
    }
  }
  return [...out].sort();
}

const pairsAll = selectCardPairs(fixture.payment_methods, NETWORKS);
const pairsStripe = pairsAll.filter((pair) => pair.connector === "stripe");

describe("recorded card config", () => {
  it("compiles without diagnostics", () => {
    expect(compiled.diagnostics).toEqual({
      skippedContexts: 0,
      unsupportedConditions: 0,
      nonRegularDimensions: 0,
      ignoredKeys: 0,
      unknownOverrideKeys: 0,
      missingOverrides: 0,
    });
    expect(compiled.countryEnum).toHaveLength(252);
  });

  it("builds Credit and Debit pairs per connector, each connector once per type", () => {
    expect(pairsAll.length).toBe(80);
    expect(new Set(pairsAll.map((p) => `${p.paymentMethodType}/${p.connector}`)).size).toBe(
      pairsAll.length,
    );
    expect(pairsStripe).toEqual([
      { paymentMethodType: "Credit", connector: "stripe" },
      { paymentMethodType: "Debit", connector: "stripe" },
    ]);
  });

  it("Stripe alone requires first and last name (merchant context)", () => {
    expect(requiredUnion(pairsStripe, "US")).toEqual([
      "billing.address.first_name",
      "billing.address.last_name",
    ]);
  });

  it("the union for US has 10 non-card fields including root email", () => {
    expect(requiredUnion(pairsAll, "US")).toEqual([
      "billing.address.city",
      "billing.address.country",
      "billing.address.first_name",
      "billing.address.last_name",
      "billing.address.line1",
      "billing.address.line2",
      "billing.address.state",
      "billing.address.zip",
      "billing.email",
      "email",
    ]);
  });

  it("the union for DE has 9 fields (no state) and equals the no-country result minus state", () => {
    const de = requiredUnion(pairsAll, "DE");
    expect(de).toHaveLength(9);
    expect(de).not.toContain("billing.address.state");
    expect(requiredUnion(pairsAll, undefined)).toHaveLength(10);
  });

  it("evaluates per pair: cybersource requires billing.email, stripe does not", () => {
    const at = (connector: string) => {
      const context = buildEvaluationContext({
        rules,
        pair: { paymentMethodType: "Credit", connector },
        country: "US",
        mandate: "non_mandate",
      });
      return evaluateCac(compiled, context);
    };
    expect(at("cybersource").get("billing.email", "_is_required")).toBe(true);
    expect(at("stripe").get("billing.email", "_is_required")).toBe(false);
    expect(at("bankofamerica").get("email", "_is_required")).toBe(true);
    expect(at("cybersource").get("email", "_is_required")).toBe(false);
  });

  it("a country context can switch a field off (state not required for DE)", () => {
    const state = (country: string) =>
      evaluateCac(
        compiled,
        buildEvaluationContext({
          rules,
          pair: { paymentMethodType: "Credit", connector: "cybersource" },
          country,
          mandate: "non_mandate",
        }),
      ).get("billing.address.state", "_is_required");
    expect(state("US")).toBe(true);
    expect(state("DE")).toBe(false);
  });

  it("normalises the country against the recorded enum", () => {
    expect(normalizeCountry(markSensitive(" us "), compiled.countryEnum)).toBe("US");
    expect(normalizeCountry(markSensitive("XX"), compiled.countryEnum)).toBeUndefined();
    expect(mandateType("setup")).toBe("mandate");
  });

  it("is deterministic", () => {
    const context = buildEvaluationContext({
      rules,
      pair: pairsStripe[0] ?? { paymentMethodType: "Credit", connector: "stripe" },
      country: "US",
      mandate: "non_mandate",
    });
    expect(evaluateCac(compiled, context).get("billing.email", "_is_required")).toBe(
      evaluateCac(compiled, context).get("billing.email", "_is_required"),
    );
  });
});
