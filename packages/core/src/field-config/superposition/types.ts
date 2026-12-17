// Structural inputs of the Superposition provider (docs 24 and 28). The provider must not import `api`; the session passes
// the SdkConfig reader's object, which is assignable to `SuperpositionConfigSource`.
export type ConditionScalar = string | boolean | number;

export interface RawCacContext {
  readonly id: string;
  readonly condition: Readonly<Record<string, unknown>>;
  readonly priority: number;
  readonly override_with_keys: readonly string[];
}

/** Superposition `raw_configs` as the engine reads it. SECURITY: sensitive, stays in the controller. */
export interface RawCacConfig {
  readonly contexts: readonly RawCacContext[];
  readonly overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly default_configs: Readonly<Record<string, unknown>>;
  /** Dimension name -> allowed values (only `country` is read). */
  readonly dimensionEnums: Readonly<Record<string, readonly string[]>>;
}

/** Identifiers from `context_used`, used as context dimensions. SECURITY: never logged. */
export interface RawCacIds {
  readonly profile_id?: string;
  readonly processor_merchant_id?: string;
  readonly organization_id?: string;
  readonly provider_merchant_id?: string;
}

/** One eligible (payment method type, connector) pair from E2, filtered by what E1 lists for the method. */
export interface ConnectorPair {
  /** Backend casing: `Credit` or `Debit` for a card, the registry row's dimension value otherwise; none when the config has no value for the method. */
  readonly paymentMethodType: string | undefined;
  /** Lowercase connector name. */
  readonly connector: string;
}

export interface ConnectorRules {
  readonly raw: RawCacConfig;
  readonly ids: RawCacIds;
  readonly profile: {
    readonly shouldAlwaysCollectBillingFromWallet: boolean;
    readonly shouldAlwaysCollectShippingFromWallet: boolean;
  };
  readonly currency?: string | undefined;
  readonly pairs: readonly ConnectorPair[];
}
