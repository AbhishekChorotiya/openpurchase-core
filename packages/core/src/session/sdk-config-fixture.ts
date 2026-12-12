// A small E2 body with fake ids, shared by the session tests (the full recorded fixtures are tested in the reader).
export const FAKE_CONNECTORS = ["fakeconnectora", "fakeconnectorb"] as const;
export const FAKE_IDS = {
  profile: "pro_fakeProfile0001",
  merchant: "merchant_fake_0001",
  organization: "org_fakeOrganization01",
  context: "ctx_fake_0001",
} as const;

export const SDK_CONFIG_BODY = {
  raw_configs: {
    contexts: [
      {
        id: FAKE_IDS.context,
        condition: { payment_method: "Card", processor_merchant_id: FAKE_IDS.merchant },
        override_with_keys: ["override_fake_0001"],
        priority: 1,
        weight: 1,
      },
    ],
    overrides: { override_fake_0001: { fakeconnectora: { required: true } } },
    default_configs: { "checkout_sdk.fake": true },
    dimensions: {},
  },
  context_used: {
    connector: [...FAKE_CONNECTORS],
    profile_id: FAKE_IDS.profile,
    processor_merchant_id: FAKE_IDS.merchant,
    organization_id: FAKE_IDS.organization,
  },
  payment_methods: [
    {
      payment_method: "card",
      payment_method_types: [
        {
          payment_method_type: "credit",
          payment_method_criteria: "card_network",
          criteria_rules: [{ criteria_value: "Visa", eligible_connectors: [...FAKE_CONNECTORS] }],
        },
      ],
    },
  ],
  account_config: { profile: { vaulting_action: "skip" } },
};
