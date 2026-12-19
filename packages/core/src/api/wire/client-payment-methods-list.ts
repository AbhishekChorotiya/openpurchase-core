// Hand-written wire types for E1: GET /payments/{payment_id}/client.
// Enum fields are `string`: readers map unknown values with `readEnum`.
export interface ClientPaymentMethodsListWire {
  readonly payment_methods_enabled: readonly ResponsePaymentMethodsEnabledForClientWire[];
  // Optional: older backends omit it. Items stay `unknown` here: `readSavedMethods` parses each against `CustomerPaymentMethodForClientWire`, so a bad one never fails E1.
  readonly customer_payment_methods?: readonly unknown[] | undefined;
  readonly intent_data: PaymentMethodListIntentDataWire;
}

export interface ResponsePaymentMethodsEnabledForClientWire {
  readonly payment_method: string;
  readonly payment_method_type: string;
  readonly card_networks?: readonly string[] | null | undefined;
  readonly bank_names?: readonly string[] | null | undefined;
  readonly payment_experience?: readonly string[] | null | undefined;
  readonly customer_acceptance_support: string;
}

export interface CustomerPaymentMethodForClientWire {
  // The id the SDK passes back as `payment_token` when confirming.
  readonly payment_token: string;
  readonly payment_method: string;
  readonly payment_method_type?: string | null | undefined;
  readonly default_payment_method_set: boolean;
  readonly requires_cvv: boolean;
  readonly last_used_at?: string | null | undefined;
  readonly payment_method_data?:
    { readonly card?: CardDetailFromLockerWire | undefined } | null | undefined;
}

// Only the fields the SDK shows; BIN, issuer and fingerprint are not read.
export interface CardDetailFromLockerWire {
  readonly scheme?: string | null | undefined;
  readonly last4_digits?: string | null | undefined;
  readonly expiry_month?: string | null | undefined;
  readonly expiry_year?: string | null | undefined;
  readonly card_holder_name?: string | null | undefined;
  readonly nick_name?: string | null | undefined;
  readonly card_network?: string | null | undefined;
}

export interface PaymentMethodListIntentDataWire {
  readonly payment_id: string;
  readonly status: string;
  readonly amount: number;
  readonly currency?: string | null | undefined;
  readonly merchant_name?: string | null | undefined;
  readonly return_url?: string | null | undefined;
  // `YYYY-MM-DD HH:MM:SS.f`, UTC without a zone.
  readonly expires_on?: string | null | undefined;
  readonly setup_future_usage?: string | null | undefined;
  readonly payment_type?: string | null | undefined;
  readonly mandate_payment?: unknown;
  readonly is_guest_customer?: boolean | null | undefined;
  // Prefill sources for the form engine (E2 `_intent_data_read_path`). Read as unknown and flattened by the
  // prefill reader: only string leaves under the allowlisted roots are kept. SECURITY: customer data.
  readonly billing?: unknown;
  readonly shipping?: unknown;
  readonly email?: unknown;
  readonly phone?: unknown;
  readonly name?: unknown;
}

// Fields above the pinned spec doesn't list yet (doc 28 §3.1); must stay optional.
export type ClientPaymentMethodsListNotInSpec = "intent_data.phone" | "intent_data.name";
