// Wire-to-domain reader for E2, the SDK config: connector rules per payment method plus the raw config M2's form builder decodes.
import * as z from "zod/mini";

import type {
  SdkConfigWire,
  SdkContextUsedWire,
  SdkPaymentMethodWire,
} from "../wire/sdk-config.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "../tolerant.js";

// Shallow on purpose: the body is about 640 KB, and the form builder validates the keys it uses (M2).
const rawConfigsSchema = z.object({
  contexts: z.array(z.unknown()),
  overrides: z.record(z.string(), z.unknown()),
  default_configs: z.record(z.string(), z.unknown()),
  dimensions: z.nullish(z.record(z.string(), z.unknown())),
});

const lenientString = z.catch(z.nullish(z.string()), undefined);
const lenientBoolean = z.catch(z.nullish(z.boolean()), undefined);

const profileSchema = z.object({
  // A non-boolean flag reads as false instead of failing the config.
  collect_shipping_details_from_wallet_connector: lenientBoolean,
  collect_billing_details_from_wallet_connector: lenientBoolean,
  always_collect_billing_details_from_wallet_connector: lenientBoolean,
  always_collect_shipping_details_from_wallet_connector: lenientBoolean,
  vaulting_action: lenientString,
});

// Also exported into contract-manifest.json. `payment_methods` items are read one by one.
export const sdkConfigSchema: z.ZodMiniType<SdkConfigWire> = z.object({
  raw_configs: rawConfigsSchema,
  // Tolerant: an unexpected shape here must not cost the whole config.
  context_used: z.catch(
    z.nullish(
      z.object({
        connector: z.catch(z.nullish(z.array(z.string())), undefined),
        profile_id: lenientString,
        processor_merchant_id: lenientString,
        organization_id: lenientString,
        provider_merchant_id: lenientString,
      }),
    ),
    undefined,
  ),
  payment_methods: z.nullish(z.array(z.unknown())),
  account_config: z.nullish(z.object({ profile: z.nullish(profileSchema) })),
});

const paymentMethodSchema: z.ZodMiniType<SdkPaymentMethodWire> = z.object({
  payment_method: z.string(),
  payment_method_types: z.array(
    z.object({
      payment_method_type: z.string(),
      payment_method_criteria: z.nullish(z.string()),
      criteria_rules: z.nullish(
        z.array(
          z.object({
            criteria_value: z.string(),
            eligible_connectors: z.array(z.string()),
          }),
        ),
      ),
    }),
  ),
});

const VAULTING_ACTIONS = ["tokenize", "skip"] as const;
const CRITERIA = ["card_network", "bank_name", "payment_experience"] as const;

type VaultingAction = (typeof VAULTING_ACTIONS)[number];
type SdkConfigCriteria = (typeof CRITERIA)[number];

export interface SdkConfigRaw {
  readonly contexts: readonly unknown[];
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly defaultConfigs: Readonly<Record<string, unknown>>;
  readonly dimensions: Readonly<Record<string, unknown>>;
  // Context ids from `context_used`; only present when the backend sent a non-empty string.
  readonly ids: SdkConfigIds;
}

export interface SdkConfigIds {
  readonly profileId?: string;
  readonly processorMerchantId?: string;
  readonly organizationId?: string;
  readonly providerMerchantId?: string;
}

// SECURITY: the raw config holds merchant and profile ids, in context conditions and in `ids`. A private field keeps it out of
// JSON.stringify, spreads, Object.entries and console dumps (`markSensitive` is compile-time only, so it cannot do this).
// Only the form builder calls `reveal()`; never log it, put it in a snapshot, protocol message or error.
export class SensitiveSdkConfigRaw {
  readonly #value: SdkConfigRaw;

  constructor(value: SdkConfigRaw) {
    this.#value = value;
  }

  reveal(): SdkConfigRaw {
    return this.#value;
  }

  toJSON(): string {
    return "[redacted]";
  }

  toString(): string {
    return "[redacted]";
  }
}

export interface SdkConfigPaymentMethod {
  readonly paymentMethod: string;
  // Unknown values are kept as the backend sent them.
  readonly paymentMethodType: string;
  readonly criteria: SdkConfigCriteria | undefined;
  readonly rules: readonly { readonly value: string; readonly connectors: readonly string[] }[];
}

export interface SdkConfig {
  readonly vaultingAction: VaultingAction;
  readonly profile: {
    readonly collectShippingFromWallet: boolean;
    readonly collectBillingFromWallet: boolean;
    readonly shouldAlwaysCollectBillingFromWallet: boolean;
    readonly shouldAlwaysCollectShippingFromWallet: boolean;
  };
  readonly connectors: readonly string[];
  readonly paymentMethods: readonly SdkConfigPaymentMethod[];
  // Opaque until M2's decoder.
  readonly raw: SensitiveSdkConfigRaw;
  readonly counts: {
    readonly contexts: number;
    readonly overrides: number;
    readonly defaultConfigs: number;
  };
}

// Returns undefined (and reports) when the response has no usable `raw_configs`.
// SECURITY: reports carry paths and constants only, never a connector, id or condition value.
export function readSdkConfig(body: unknown, report: ContractReporter): SdkConfig | undefined {
  const parsed = sdkConfigSchema.safeParse(body);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sdkConfig", parsed.error);
    return undefined;
  }
  const { raw_configs: raw, context_used: used, account_config: account } = parsed.data;
  const profile = account?.profile;
  return {
    vaultingAction: readEnum(profile?.vaulting_action ?? "skip", VAULTING_ACTIONS, {
      location: "account_config.profile.vaulting_action",
      fallback: "skip",
      report,
    }),
    profile: {
      collectShippingFromWallet: profile?.collect_shipping_details_from_wallet_connector === true,
      collectBillingFromWallet: profile?.collect_billing_details_from_wallet_connector === true,
      shouldAlwaysCollectBillingFromWallet:
        profile?.always_collect_billing_details_from_wallet_connector === true,
      shouldAlwaysCollectShippingFromWallet:
        profile?.always_collect_shipping_details_from_wallet_connector === true,
    },
    connectors: used?.connector ?? [],
    paymentMethods: readPaymentMethods(parsed.data.payment_methods ?? [], report),
    raw: new SensitiveSdkConfigRaw({
      contexts: raw.contexts,
      overrides: raw.overrides,
      defaultConfigs: raw.default_configs,
      dimensions: raw.dimensions ?? {},
      ids: readIds(used),
    }),
    counts: {
      contexts: raw.contexts.length,
      overrides: Object.keys(raw.overrides).length,
      defaultConfigs: Object.keys(raw.default_configs).length,
    },
  };
}

function readIds(used: SdkContextUsedWire | null | undefined): SdkConfigIds {
  const ids: { -readonly [K in keyof SdkConfigIds]: SdkConfigIds[K] } = {};
  if (used?.profile_id) ids.profileId = used.profile_id;
  if (used?.processor_merchant_id) ids.processorMerchantId = used.processor_merchant_id;
  if (used?.organization_id) ids.organizationId = used.organization_id;
  if (used?.provider_merchant_id) ids.providerMerchantId = used.provider_merchant_id;
  return ids;
}

function readPaymentMethods(
  items: readonly unknown[],
  report: ContractReporter,
): SdkConfigPaymentMethod[] {
  return items.flatMap((item) => {
    const parsed = paymentMethodSchema.safeParse(item);
    if (!parsed.success) {
      reportSchemaMismatch(report, "sdkConfig", parsed.error, "payment_methods[].");
      return [];
    }
    return parsed.data.payment_method_types.map((type) => ({
      paymentMethod: parsed.data.payment_method,
      paymentMethodType: type.payment_method_type,
      criteria: type.payment_method_criteria
        ? readEnum(type.payment_method_criteria, CRITERIA, {
            location: "payment_methods.payment_method_criteria",
            fallback: undefined,
            report,
          })
        : undefined,
      rules: (type.criteria_rules ?? []).map((rule) => ({
        value: rule.criteria_value,
        connectors: rule.eligible_connectors,
      })),
    }));
  });
}
