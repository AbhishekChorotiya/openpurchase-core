// Hand-written wire types for E4 confirm and E5 retrieve.
// Enum fields are `string`: readers map unknown values with `readEnum`.
export interface PaymentsResponseWire {
  readonly payment_id: string;
  readonly status: string;
  readonly amount: number;
  readonly currency: string;
  readonly unified_code?: string | null | undefined;
  // Translated with the request's Accept-Language.
  readonly unified_message?: string | null | undefined;
  // Read loosely: the payload shape depends on `type` and is parsed by the next-action resolvers.
  readonly next_action?: (NextActionPayloadWire & { readonly type: string }) | null | undefined;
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
  readonly payment_method: "card";
  // Saved cards only: the backend derives it from the card data for a new card.
  readonly payment_method_type?: string;
  readonly payment_method_data?:
    { readonly card: CardWire } | { readonly card_token: CardTokenWire };
  readonly payment_token?: string;
  readonly return_url?: string;
  readonly browser_info: BrowserInformationWire;
  readonly customer_acceptance?: CustomerAcceptanceWire;
  readonly mandate_data?: { readonly customer_acceptance: CustomerAcceptanceWire };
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
