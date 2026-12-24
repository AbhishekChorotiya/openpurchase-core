// End-to-end golden schemas over the trimmed recorded config: CAC evaluate -> decode -> merge -> plan.
import { describe, expect, it } from "vitest";
import fixture from "./sdk-config-card.fixtures.json" with { type: "json" };
import { compileCac } from "./cac/compile.js";
import { evaluateCac } from "./cac/evaluate.js";
import { selectCardPairs } from "./connectors.js";
import { decodeFields } from "./decode/decode.js";
import { buildEvaluationContext } from "./dimensions.js";
import { mergeFieldSpecs } from "./merge.js";
import { planForm } from "../../forms/plan.js";
import { toFormWrites } from "../../forms/patch.js";
import { prefillOf, sensitiveRecord, ZERO_DIAGNOSTICS } from "../../forms/forms.fixtures.js";
import type { ConnectorPair, ConnectorRules, RawCacConfig } from "./provider-inputs.js";

const raw: RawCacConfig = {
  contexts: fixture.raw_configs.contexts,
  overrides: fixture.raw_configs.overrides,
  default_configs: fixture.raw_configs.default_configs,
  dimensionEnums: { country: fixture.raw_configs.dimensions.country.schema.enum },
};
const compiled = compileCac(raw);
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
const NETWORKS = {
  credit: [
    "Visa",
    "Mastercard",
    "AmericanExpress",
    "Discover",
    "JCB",
    "DinersClub",
    "UnionPay",
    "Interac",
    "CartesBancaires",
  ],
  debit: [
    "Visa",
    "Mastercard",
    "AmericanExpress",
    "Discover",
    "JCB",
    "DinersClub",
    "UnionPay",
    "Interac",
    "CartesBancaires",
    "Star",
    "Accel",
    "Nyce",
    "Pulse",
  ],
};
const all = selectCardPairs(fixture.payment_methods, NETWORKS);
const only = (...names: string[]): readonly ConnectorPair[] =>
  all.filter((p) => names.includes(p.connector));

function compile(
  pairs: readonly ConnectorPair[],
  country: string | undefined,
  prefill: Record<string, string> = {},
  values?: Record<string, string>,
) {
  const sets = pairs.map((pair) => {
    const flat = evaluateCac(
      compiled,
      buildEvaluationContext({ rules, pair, country, mandate: "non_mandate" }),
    );
    return decodeFields(flat).fields;
  });
  const merged = mergeFieldSpecs(sets);
  return planForm({
    specs: merged.specs,
    paymentMethodType: "card",
    requiresCardFields: true,
    prefill: prefillOf(prefill),
    intentHasEmail: Object.hasOwn(prefill, "email"),
    values: values === undefined ? undefined : sensitiveRecord(values),
    diagnostics: ZERO_DIAGNOSTICS,
    optionsConflicts: merged.optionsConflicts,
    dependsOnCountry: "billing.address.country",
  });
}
const ids = (c: ReturnType<typeof compile>) => c.schema.fields.map((f) => f.id);

// What a shopper would type into a field that has no options.
function textFor({ kind, id }: { readonly kind: string; readonly id: string }): string {
  if (kind === "email") return "a@b.co";
  return id.endsWith("zip") ? "94105" : "Value";
}

describe("golden schemas (recorded config)", () => {
  it("stripe only asks for the two name fields", () => {
    const form = compile(only("stripe"), "US");
    expect(ids(form)).toEqual(["billing.address.first_name", "billing.address.last_name"]);
    expect(form.schema).toMatchSnapshot();
  });

  it("cybersource in the US", () => {
    const form = compile(only("cybersource"), "US");
    expect(form.schema).toMatchSnapshot();
    expect(ids(form)).toContain("email");
    expect(form.schema.dependsOnCountry).toBe("billing.address.country");
  });

  it("bankofamerica collects the root email", () => {
    const form = compile(only("bankofamerica"), "US");
    expect(form.schema).toMatchSnapshot();
  });

  it("the full union in the US has the email fan-out as one input", () => {
    const form = compile(all, "US");
    expect(form.schema).toMatchSnapshot();
    expect(ids(form).filter((id) => id.includes("email"))).toEqual(["email"]);
    expect(form.schema.fields.find((f) => f.id === "email")?.composes).toEqual(["billing.email"]);
    expect(form.diagnostics.optionsConflicts).toBeGreaterThanOrEqual(0);
  });

  it("scopes every field of the recorded config as billing and gives each a layout row", () => {
    const form = compile(all, "US");
    expect(form.schema.fields.map((f) => f.scope)).toEqual(form.schema.fields.map(() => "billing"));
    expect(form.schema.fields.every((f) => f.layout !== undefined)).toBe(true);
  });

  it("the union in DE has no state field", () => {
    const form = compile(all, "DE");
    expect(ids(form)).not.toContain("billing.address.state");
    // The country field is visible, so the form re-asks the provider when the country changes.
    expect(form.schema.dependsOnCountry).toBe("billing.address.country");
    expect(ids(form)).toHaveLength(8);
  });

  it("an intent email hides the email input and writes only billing.email", () => {
    const form = compile(all, "US", { email: "buyer@example.com" });
    expect(ids(form)).not.toContain("email");
    expect(form.implicit.reveal("email")).toBe("buyer@example.com");
    const paths = toFormWrites(form).writes.map((w) => w.path.join("."));
    expect(paths).toEqual(["payment_method_data.billing.email"]);
  });

  it("writes a complete cybersource body from typed values", () => {
    const form = compile(only("cybersource"), "US");
    const typed: Record<string, string> = {};
    for (const f of form.schema.fields) typed[f.id] = f.options?.[0]?.value ?? textFor(f);
    const filled = compile(only("cybersource"), "US", {}, typed);
    expect(filled.missing).toEqual([]);
    const writes = toFormWrites(filled, sensitiveRecord(typed)).writes;
    expect(writes.length).toBeGreaterThanOrEqual(form.schema.fields.length);
    expect(writes.every((w) => w.path.length >= 1)).toBe(true);
  });
});
