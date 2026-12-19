// Hand-written wire types for E4 confirm and E5 retrieve.
// Enum fields are `string`: readers map unknown values with `readEnum`.
export interface PaymentsResponseWire {
  readonly payment_id: string;
  readonly status: string;
  readonly amount: number;
  // The charge total: amount + shipping_cost + order_tax_amount + surcharge (minor units).
  readonly net_amount?: number | undefined;
  readonly shipping_cost?: number | null | undefined;
  readonly order_tax_amount?: number | null | undefined;
  readonly surcharge_details?: SurchargeDetailsWire | null | undefined;
  readonly currency: string;
  readonly unified_code?: string | null | undefined;
  // Translated with the request's Accept-Language.
  readonly unified_message?: string | null | undefined;
  // Read loosely: the payload shape depends on `type` and is parsed by the next-action resolvers.
  readonly next_action?: (NextActionPayloadWire & { readonly type: string }) | null | undefined;
  // Set by the merchant's server: a redirect page may load in a frame instead of replacing the page.
  readonly is_iframe_redirection_enabled?: boolean | null | undefined;
}

export interface SurchargeDetailsWire {
  readonly surcharge_amount: number;
  readonly tax_amount?: number | null | undefined;
}

export type NextActionPayloadWire = Readonly<Record<string, unknown>>;

// Every `type` of the spec's NextActionData; the resolver registry must cover all of them.
export type NextActionTypeWire =
  | "redirect_to_url"
  | "redirect_inside_popup"
  | "display_bank_transfer_information"
  | "third_party_sdk_session_token"
  | "qr_code_information"
  | "fetch_qr_code_information"
  | "invoke_upi_intent_sdk"
  | "invoke_upi_qr_flow"
  | "display_voucher_information"
  | "wait_screen_information"
  | "three_ds_invoke"
  | "invoke_sdk_client"
  | "collect_otp"
  | "invoke_hidden_iframe"
  | "invoke_ddc";

// The spec types next_action as NextActionData without `type` (and a union of payloads); the SDK keeps it loose and reads it in the resolvers.
export type PaymentsResponseNotInSpec = `next_action.${string}`;

// Not checked against the spec yet: the spec marks server-filled fields (e.g. card_holder_name) as required.
// No index signature: the request has `deny_unknown_fields`, so a new key must be added here first.
export interface PaymentsConfirmRequestWire {
  readonly payment_method: PaymentMethodWire;
  // A saved card's wire type, or the type of a non-card method; the backend derives it from the card data for a new card.
  readonly payment_method_type?: string;
  // Only for the methods the registry marks `sendExperience`.
  readonly payment_experience?: PaymentExperienceWire;
  // `billing` is the form engine's collected billing (stored as the payment method's billing, doc 10).
  readonly payment_method_data?: PaymentMethodDataWire;
  readonly payment_token?: string;
  // The connector the wallet token was created for (the backend's `connector` list); only wallet confirms send it.
  readonly connector?: readonly string[];
  readonly return_url?: string;
  readonly browser_info: BrowserInformationWire;
  readonly customer_acceptance?: CustomerAcceptanceWire;
  readonly mandate_data?: { readonly customer_acceptance: CustomerAcceptanceWire };
  // Form engine targets (allowlisted in the form-patch contributor).
  readonly shipping?: AddressWire;
  // Written only when the intent has no email (never overwrites a merchant-set value).
  readonly email?: string;
  readonly customer?: {
    readonly document_details?: DocumentDetailsWire;
    readonly date_of_birth?: string;
  };
}

// The `payment_method` values of the methods the SDK confirms: the card and the four redirect families.
export type PaymentMethodWire = "card" | "bank_redirect" | "pay_later" | "wallet" | "card_redirect";

// The `payment_experience` values the SDK runs for a non-card method: a redirect, or a wallet sheet (never sent).
export type PaymentExperienceWire = "redirect_to_url" | "invoke_sdk_client";

// `card` / `card_token` are optional: a saved card without a security code may still carry `billing`.
// A request carries the data of one family only: the key of `payment_method`.
export interface PaymentMethodDataWire {
  readonly card?: CardWire;
  readonly card_token?: CardTokenWire;
  readonly billing?: AddressWire;
  readonly bank_redirect?: BankRedirectDataWire;
  readonly pay_later?: PayLaterDataWire;
  readonly wallet?: WalletDataWire;
  readonly card_redirect?: CardRedirectDataWire;
}

// The spec's variant unions hold one key each; the form engine writes the fields into the chosen variant.
type BankRedirectDataWire =
  | { readonly ideal: BankRedirectBankWire }
  | { readonly eps: BankRedirectBankWire }
  | { readonly przelewy24: BankRedirectBankWire };

interface BankRedirectBankWire {
  readonly bank_name?: string;
  readonly country?: string;
  readonly billing_details?: { readonly billing_name?: string; readonly email?: string };
}

type PayLaterDataWire =
  | {
      readonly klarna_redirect: {
        readonly billing_email?: string;
        readonly billing_country?: string;
      };
    }
  | {
      readonly afterpay_clearpay_redirect: {
        readonly billing_email?: string;
        readonly billing_name?: string;
      };
    };

type WalletDataWire =
  | { readonly paypal_redirect: { readonly email?: string } }
  | { readonly ali_pay_redirect: NoFieldsWire }
  | WalletTokenWire;

/** What a wallet sheet's token becomes in `payment_method_data.wallet`: one variant, written by the wallet's adapter. */
export type WalletTokenWire =
  | { readonly google_pay: GooglePayWalletDataWire }
  | { readonly apple_pay: ApplePayWalletDataWire }
  | { readonly paypal_sdk: PaypalSdkWalletDataWire };

// The backend's `PayPalWalletData` (api_models payments.rs): `token` is the PayPal order id the connector captures or authorizes.
interface PaypalSdkWalletDataWire {
  readonly token: string;
}

// The backend's `ApplePayWalletData` (api_models payments.rs). `payment_data` is the encrypted variant of
// `ApplePayPaymentData`: the base64 of the JSON text of the token's `paymentData`, which the connector decodes. The
// decrypted-only fields of `payment_method` (`card_exp_*`, `device_pan_bin`, `card_bin`, `card_type`) are the backend's to fill.
interface ApplePayWalletDataWire {
  readonly payment_data: string;
  readonly payment_method: {
    readonly display_name: string;
    readonly network: string;
    readonly type: string;
  };
  readonly transaction_identifier: string;
}

// The backend's `GooglePayWalletData` (api_models payments.rs) with the encrypted-token variant of `tokenization_data`.
interface GooglePayWalletDataWire {
  readonly type: string;
  readonly description: string;
  readonly info: {
    readonly card_network: string;
    readonly card_details: string;
    readonly assurance_details?: {
      readonly card_holder_authenticated: boolean;
      readonly account_verified: boolean;
    };
    readonly card_funding_source?: "CREDIT" | "DEBIT" | "PREPAID" | "UNKNOWN";
  };
  readonly tokenization_data: { readonly type: string; readonly token: string };
}

type CardRedirectDataWire = { readonly knet: NoFieldsWire } | { readonly benefit: NoFieldsWire };

type NoFieldsWire = Readonly<Record<string, never>>;

// The backend `Address`; `deny_unknown_fields`, so a new key must be added here first.
interface AddressWire {
  readonly address?: {
    readonly first_name?: string;
    readonly last_name?: string;
    readonly line1?: string;
    readonly line2?: string;
    readonly line3?: string;
    readonly city?: string;
    readonly state?: string;
    readonly zip?: string;
    readonly country?: string;
  };
  readonly phone?: { readonly country_code?: string; readonly number?: string };
  readonly email?: string;
}

interface DocumentDetailsWire {
  readonly document_type?: string;
  readonly document_number?: string;
}

interface CardWire {
  readonly card_number: string;
  readonly card_exp_month: string;
  readonly card_exp_year: string;
  readonly card_cvc: string;
  readonly card_holder_name?: string;
}

// The spec's CardToken lists card_holder_name as required; doc 10 sends card_cvc only. Add the field here if the backend rejects that.
interface CardTokenWire {
  readonly card_cvc?: string;
}

// `deny_unknown_fields` on the backend. No ip_address although the spec lists it: the server fills it from the connection.
export interface CustomerAcceptanceWire {
  readonly acceptance_type: "online";
  readonly accepted_at: string;
  readonly online: { readonly user_agent: string };
}

interface BrowserInformationWire {
  readonly user_agent: string;
  readonly accept_header: string;
  readonly language: string;
  readonly color_depth: number;
  readonly screen_height: number;
  readonly screen_width: number;
  readonly time_zone: number;
  readonly java_enabled: boolean;
  readonly java_script_enabled: boolean;
  readonly accept_language: string;
}

// The 3DS method layout of `three_ds_invoke`: nested in `three_ds_method_details`, or (older backends) flat on `three_ds_data`.
interface ThreeDsMethodDetailsWire {
  readonly three_ds_method_data_submission?: boolean | null | undefined;
  readonly three_ds_method_data?: string | null | undefined;
  readonly three_ds_method_url?: string | null | undefined;
  readonly three_ds_method_key?: string | null | undefined;
  readonly consume_post_message_for_three_ds_method_completion?: boolean | null | undefined;
}

// `three_ds_invoke.three_ds_data`. The spec's own type drifts from what the backend sends (doc 11 §5), so this is hand-written and read loosely.
export interface ThreeDsDataWire extends ThreeDsMethodDetailsWire {
  readonly three_ds_authentication_url?: string | null | undefined;
  readonly three_ds_authorize_url?: string | null | undefined;
  readonly three_ds_method_details?: ThreeDsMethodDetailsWire | null | undefined;
  readonly message_version?: string | null | undefined;
  readonly directory_server_id?: string | null | undefined;
}

// `invoke_hidden_iframe.iframe_data`.
export interface IframeDataWire {
  readonly three_ds_method_url?: string | null | undefined;
  readonly three_ds_method_data_submission?: boolean | null | undefined;
  readonly three_ds_method_data?: string | null | undefined;
  readonly method_key?: string | null | undefined;
  readonly directory_server_id?: string | null | undefined;
  readonly message_version?: string | null | undefined;
}

// The flat 3DS method fields are not in the pinned spec's type.
export type ThreeDsDataNotInSpec = `three_ds_data.${string}` | `iframe_data.${string}`;

// E6 body. `client_secret` is added by the API client; `sdk_information` is for React Native only.
export interface ExternalAuthenticationRequestWire {
  readonly device_channel: "BRW";
  readonly threeds_method_comp_ind: "Y" | "N" | "U";
}

// E6 response. `trans_status` and the challenge fields drive the flow; the rest is never read.
// SECURITY: challenge_request is the creq; it must never be logged.
export interface ExternalAuthenticationResponseWire {
  readonly trans_status: string;
  readonly acs_url?: string | null | undefined;
  readonly challenge_request?: string | null | undefined;
  readonly challenge_request_key?: string | null | undefined;
}

// E7 body. `client_secret` is added by the API client.
export interface CompleteAuthorizeRequestWire {
  readonly threeds_method_comp_ind: "Y" | "N" | "U";
}

// E8 response.
export interface PollStatusResponseWire {
  readonly poll_id?: string | null | undefined;
  readonly status: string;
}
