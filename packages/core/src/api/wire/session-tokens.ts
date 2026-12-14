// Hand-written wire types for E3 (session tokens) and E9 (post session tokens). Keys stay snake_case, as the backend sends them.
// Enum fields are `string`: readers map unknown values with `readEnum`.
import type { NextActionPayloadWire } from "./payments.js";

// E3 body. `client_secret` is added by the API client, and the backend ignores any other key.
export interface PaymentsSessionRequestWire {
  readonly payment_id: string;
  // Empty asks for every wallet the profile has.
  readonly wallets: readonly string[];
}

// E3 response. The entries are read one by one (a bad one never fails the call); `client_secret` and `vault_details` are never read.
export interface PaymentsSessionResponseWire {
  readonly payment_id: string;
  readonly session_token: readonly unknown[];
}

// A unit variant is a string; `deny` is the one object variant.
export type SdkNextActionCallWire =
  | string
  | {
      readonly deny: {
        readonly message: string;
        readonly code?: string | null | undefined;
      };
    };

export interface SdkNextActionWire {
  readonly next_action: SdkNextActionCallWire;
  readonly should_block_confirm?: boolean | null | undefined;
}

// `ApplePaySessionResponse` is untagged: Apple's merchant session passed through, `{ secrets }` for a third-party SDK, or empty.
export interface ApplePaySessionTokenWire {
  readonly session_token_data?: unknown;
  readonly payment_request_data?: ApplePayPaymentRequestWire | null | undefined;
  readonly connector: string;
  readonly delayed_session_token: boolean;
  readonly sdk_next_action: SdkNextActionWire;
}

export interface ApplePayPaymentRequestWire {
  readonly country_code: string;
  readonly currency_code: string;
  readonly total: {
    readonly label: string;
    readonly type?: string | null | undefined;
    // Major-unit string, e.g. "65.40".
    readonly amount: string;
  };
  readonly merchant_capabilities?: readonly string[] | null | undefined;
  readonly supported_networks?: readonly string[] | null | undefined;
  readonly merchant_identifier?: string | null | undefined;
  readonly required_billing_contact_fields?: readonly string[] | null | undefined;
  readonly required_shipping_contact_fields?: readonly string[] | null | undefined;
  readonly recurring_payment_request?: unknown;
}

// `GpaySessionTokenResponse` is untagged: the full sheet configuration, or only the delayed marker of a third-party connector.
export interface GooglePaySessionTokenWire {
  readonly merchant_info: {
    readonly merchant_id?: string | null | undefined;
    readonly merchant_name: string;
  };
  readonly shipping_address_required: boolean;
  readonly email_required: boolean;
  readonly shipping_address_parameters: { readonly phone_number_required: boolean };
  readonly allowed_payment_methods: readonly GooglePayAllowedPaymentMethodWire[];
  readonly transaction_info: {
    readonly country_code: string;
    readonly currency_code: string;
    readonly total_price_status: string;
    // Major-unit string, e.g. "65.40".
    readonly total_price: string;
  };
  readonly delayed_session_token: boolean;
  readonly connector: string;
  readonly sdk_next_action: SdkNextActionWire;
}

export interface GooglePayThirdPartyTokenWire {
  readonly delayed_session_token: boolean;
  readonly connector: string;
  readonly sdk_next_action: SdkNextActionWire;
}

export interface GooglePayAllowedPaymentMethodWire {
  readonly type: string;
  readonly parameters: {
    readonly allowed_auth_methods: readonly string[];
    readonly allowed_card_networks: readonly string[];
    readonly billing_address_required?: boolean | null | undefined;
    readonly billing_address_parameters?:
      | {
          readonly phone_number_required: boolean;
          readonly format: string;
        }
      | null
      | undefined;
    readonly assurance_details_required?: boolean | null | undefined;
    readonly allow_credit_cards?: boolean | null | undefined;
  };
  readonly tokenization_specification: {
    readonly type: string;
    readonly parameters: {
      readonly gateway?: string | null | undefined;
      readonly gateway_merchant_id?: string | null | undefined;
      readonly "stripe:version"?: string | null | undefined;
      readonly "stripe:publishableKey"?: string | null | undefined;
      readonly protocol_version?: string | null | undefined;
    };
  };
}

// `session_token` is the PayPal client id, not a token. `client_token` and `data_user_id_token` are never read.
export interface PaypalSessionTokenWire {
  readonly connector: string;
  readonly session_token: string;
  readonly sdk_next_action: SdkNextActionWire;
  readonly currency?: string | null | undefined;
  readonly intent?: string | null | undefined;
}

// E9 body. `client_secret` is added by the API client; `payment_id` is in the path.
export interface PaymentsPostSessionTokensRequestWire {
  readonly payment_method_type: string;
  readonly payment_method: "wallet";
}

// E9 response. For PayPal `next_action` is `{ type: "invoke_sdk_client", next_action_data: { next_action, order_id } }`;
// the payload stays loose and the reader reads that one shape.
export interface PaymentsPostSessionTokensResponseWire {
  readonly payment_id: string;
  readonly status: string;
  readonly next_action?: (NextActionPayloadWire & { readonly type: string }) | null | undefined;
}

// The spec types E9's `next_action` without `type`, like E5's.
export type PaymentsPostSessionTokensResponseNotInSpec = `next_action.${string}`;
