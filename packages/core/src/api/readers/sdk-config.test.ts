// Tests for the E2 reader, over a trimmed copy of a recorded response with fake ids.
import { describe, expect, it } from "vitest";

import sample from "./sdk-config.fixtures.json" with { type: "json" };
import { readSdkConfig } from "./sdk-config.js";
import type { ContractIssue } from "../tolerant.js";

const base = { raw_configs: { contexts: [], overrides: {}, default_configs: {} } };

function read(body: unknown) {
  const issues: ContractIssue[] = [];
  return { config: readSdkConfig(body, (issue) => issues.push(issue)), issues };
}

function withProfile(profile: unknown) {
  return { ...base, account_config: { profile } };
}

describe("readSdkConfig", () => {
  it("reads the recorded sample", () => {
    const { config, issues } = read(sample);
    expect(issues).toEqual([]);
    expect(config).toMatchObject({
      vaultingAction: "skip",
      profile: {
        collectShippingFromWallet: false,
        collectBillingFromWallet: false,
        shouldAlwaysCollectBillingFromWallet: false,
        shouldAlwaysCollectShippingFromWallet: false,
      },
      connectors: sample.context_used.connector,
      counts: {
        contexts: sample.raw_configs.contexts.length,
        overrides: Object.keys(sample.raw_configs.overrides).length,
        defaultConfigs: Object.keys(sample.raw_configs.default_configs).length,
      },
    });
    expect(config?.paymentMethods.length).toBeGreaterThan(0);
    expect(config?.paymentMethods[0]?.paymentMethod).toBe("card");
    expect(config?.paymentMethods[0]?.rules.length).toBeGreaterThan(0);
    const raw = config?.raw.reveal();
    expect(raw?.contexts).toHaveLength(sample.raw_configs.contexts.length);
    expect(Object.keys(raw?.dimensions ?? {})).toHaveLength(
      Object.keys(sample.raw_configs.dimensions).length,
    );
  });

  it("keeps the context ids only inside the sensitive raw holder", () => {
    const { config } = read(sample);
    const ids = config?.raw.reveal().ids;
    expect(ids).toEqual({
      ...(sample.context_used.profile_id && { profileId: sample.context_used.profile_id }),
      ...(sample.context_used.processor_merchant_id && {
        processorMerchantId: sample.context_used.processor_merchant_id,
      }),
      ...(sample.context_used.organization_id && {
        organizationId: sample.context_used.organization_id,
      }),
      ...(sample.context_used.provider_merchant_id && {
        providerMerchantId: sample.context_used.provider_merchant_id,
      }),
    });
    expect(Object.keys(ids ?? {})).toHaveLength(4);
    expect(JSON.stringify(config)).not.toContain(sample.context_used.profile_id);
    expect(JSON.stringify(config)).not.toContain(sample.context_used.processor_merchant_id);
  });

  it("drops empty or non-string ids and reads none when context_used is absent", () => {
    const { config, issues } = read({
      ...base,
      context_used: { profile_id: "", organization_id: 7, provider_merchant_id: "org_x" },
    });
    expect(issues).toEqual([]);
    expect(config?.raw.reveal().ids).toEqual({ providerMerchantId: "org_x" });
    expect(read(base).config?.raw.reveal().ids).toEqual({});
  });

  it("does not expose context_used ids or resolved_configs", () => {
    const { config } = read(sample);
    expect(config).not.toHaveProperty("resolved");
    expect(Object.keys(config ?? {})).not.toContain("context_used");
  });

  it("keeps the raw config out of JSON, spreads and entries", () => {
    const { config } = read(sample);
    expect(JSON.stringify(config)).not.toContain("merchant_fake");
    expect(JSON.stringify(config)).not.toContain("condition");
    expect(Object.keys(config?.raw ?? {})).toEqual([]);
    expect(String(config?.raw)).toBe("[redacted]");
  });

  it("treats null payment_methods as empty", () => {
    expect(read({ ...base, payment_methods: null }).config?.paymentMethods).toEqual([]);
  });

  it("defaults a missing account_config and dimensions", () => {
    const { config, issues } = read(base);
    expect(issues).toEqual([]);
    expect(config?.vaultingAction).toBe("skip");
    expect(config?.profile.collectBillingFromWallet).toBe(false);
    expect(config?.raw.reveal().dimensions).toEqual({});
    expect(config?.connectors).toEqual([]);
  });

  it("reads the profile booleans and tokenize", () => {
    const { config } = read(
      withProfile({
        collect_shipping_details_from_wallet_connector: true,
        always_collect_billing_details_from_wallet_connector: true,
        collect_billing_details_from_wallet_connector: "yes",
        vaulting_action: "tokenize",
      }),
    );
    expect(config?.vaultingAction).toBe("tokenize");
    expect(config?.profile).toEqual({
      collectShippingFromWallet: true,
      collectBillingFromWallet: false,
      shouldAlwaysCollectBillingFromWallet: true,
      shouldAlwaysCollectShippingFromWallet: false,
    });
  });

  it("reports an unknown vaulting_action and falls back to skip", () => {
    const { config, issues } = read(withProfile({ vaulting_action: "vault_all" }));
    expect(config?.vaultingAction).toBe("skip");
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "account_config.profile.vaulting_action",
        value: "vault_all",
      },
    ]);
  });

  it("keeps unknown payment_method_type strings and drops an unknown criteria", () => {
    const { config, issues } = read({
      ...base,
      payment_methods: [
        {
          payment_method: "wallet",
          payment_method_types: [
            {
              payment_method_type: "brand_new_wallet",
              payment_method_criteria: "colour",
              criteria_rules: [{ criteria_value: "x", eligible_connectors: ["stripe"] }],
            },
            {
              payment_method_type: "apple_pay",
              payment_method_criteria: null,
              criteria_rules: null,
            },
          ],
        },
      ],
    });
    expect(config?.paymentMethods).toEqual([
      {
        paymentMethod: "wallet",
        paymentMethodType: "brand_new_wallet",
        criteria: undefined,
        rules: [{ value: "x", connectors: ["stripe"] }],
      },
      { paymentMethod: "wallet", paymentMethodType: "apple_pay", criteria: undefined, rules: [] },
    ]);
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "payment_methods.payment_method_criteria",
        value: "colour",
      },
    ]);
  });

  it("drops one bad payment_methods item and keeps the rest", () => {
    const { config, issues } = read({
      ...base,
      payment_methods: [
        { payment_method: 5 },
        {
          payment_method: "card",
          payment_method_types: [
            {
              payment_method_type: "credit",
              payment_method_criteria: "card_network",
              criteria_rules: [],
            },
          ],
        },
      ],
    });
    expect(config?.paymentMethods).toHaveLength(1);
    expect(config?.paymentMethods[0]?.criteria).toBe("card_network");
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sdkConfig", path: "payment_methods[].payment_method" },
    ]);
  });

  it("returns undefined with the path when raw_configs is missing", () => {
    const { config, issues } = read({ payment_methods: [] });
    expect(config).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sdkConfig", path: "raw_configs" },
    ]);
  });

  it("returns undefined for a body that is not an object", () => {
    expect(read(undefined).config).toBeUndefined();
    expect(read("text").config).toBeUndefined();
    expect(
      read({ raw_configs: { contexts: {}, overrides: {}, default_configs: {} } }).config,
    ).toBeUndefined();
  });

  it("reports paths and constants only, never ids or connectors", () => {
    const { issues } = read({
      ...withProfile({ vaulting_action: "x" }),
      raw_configs: { contexts: "merchant_fake_0001", overrides: {}, default_configs: {} },
    });
    expect(JSON.stringify(issues)).not.toContain("merchant_fake");
  });
});
