// Hand-written wire types for the payment-method session routes of the backend's v2 API: retrieve and confirm
// (tokenize). Only what the SDK reads or writes; each type is checked against the pinned v2 spec in packages/wire.
import type { AddressWire, CardWire, CustomerAcceptanceWire } from "./payments.js";

// The `PaymentMethodSessionResponse` of retrieve and confirm. `client_secret` is not read: the backend redacts it on both.
// Enum fields are `string`, so a new backend value never fails the reader.
export interface PaymentMethodSessionWire {
  readonly id: string;
  readonly expires_at: string;
  readonly storage_type: string;
  // Confirm appends one entry per call; the tokenize reader takes the entry that is new.
  readonly associated_payment_methods?:
    | readonly { readonly payment_method_token: { readonly type: string; readonly data: string } }[]
    | null
    | undefined;
  // The stored method's summary. The reader copies only the card fields the merchant receives (doc 07 §3).
  readonly payment_method_data?: { readonly card?: CardSummaryWire | undefined } | null | undefined;
  // Never set by this backend today; its presence is `next_action_unsupported`, so the payload is not read.
  readonly next_action?: unknown;
  // Also never set today; an `authentication_details.status` other than `succeeded` is `next_action_unsupported` too.
  readonly authentication_details?: { readonly status: string } | null | undefined;
}

export interface CardSummaryWire {
  readonly last4_digits?: string | null | undefined;
  readonly expiry_month?: string | null | undefined;
  readonly expiry_year?: string | null | undefined;
  readonly card_network?: string | null | undefined;
}

// The `PaymentMethodSessionConfirmRequest`. `customer_acceptance` is written only when the merchant passes one, and has
// no `ip_address` although the spec lists it as required: the backend types it optional (backend ask: fix the spec).
export interface PaymentMethodSessionConfirmRequestWire {
  readonly payment_method_type: "card";
  readonly payment_method_subtype?: "credit" | "debit";
  readonly payment_method_data: { readonly card: CardWire; readonly billing?: AddressWire };
  readonly customer_acceptance?: CustomerAcceptanceWire;
}
