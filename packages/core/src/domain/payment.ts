// Payment and payment-method types read from the server.
import type { PaymentStatus } from "./payment-status.js";

/** What the customer is doing: paying, saving a method, or both. */
export type PaymentKind = "payment" | "setup" | "payment-and-save" | "recurring";

/** Read-only payment data from the server. */
export interface PaymentSummary {
  /** Payment id. */
  readonly id: string;
  /** A status newer than this SDK reads as `processing`. */
  readonly status: PaymentStatus;
  /** Minor units. */
  readonly amount: number;
  /** ISO 4217. */
  readonly currency?: string;
  /** For display. */
  readonly merchantName?: string;
  /** What the customer is doing: paying, saving a method, or both. */
  readonly kind: PaymentKind;
  /** Server default return URL. */
  readonly returnUrl?: string;
  /** ISO 8601. */
  readonly expiresAt?: string;
}

/** How a payment method completes. */
export type PaymentExperience =
  "redirect" | "sdk" | "qr" | "one-click" | "wait-screen" | "payment-app";

/** A payment method the merchant enabled for this payment. */
export interface AvailablePaymentMethod {
  /** Backend `payment_method_type`; `card` for both credit and debit. */
  readonly type: string;
  /** Backend `payment_method`. */
  readonly category: string;
  /** Backend card network names. */
  readonly cardNetworks?: readonly string[];
  /** Backend bank codes. */
  readonly banks?: readonly string[];
  /** Whether the method can be saved for later. */
  readonly saveSupport: "yes" | "some-connectors" | "no";
  /** How the method completes. */
  readonly experience: readonly PaymentExperience[];
}

// The next_action `type` values the session resolves; the api reader checks this list against the wire union.
export type NextActionType =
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
