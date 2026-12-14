// What the customer's consent to save a method looks like and when it is sent (doc 10 §4.3). Signatures only: the
// frame (what to show) and the confirm contributors (what to send) both read the one function that implements them.
import type { AvailablePaymentMethod } from "./payment.js";

/** What the customer is paying with; the same three cases as the confirm request's method kinds. */
export type ConsentMethod = "newCard" | "savedCard" | "method";

export interface ConsentInput {
  /** The intent sets up a mandate: a `setup_mandate` or `new_mandate` payment, or a mandate payment. */
  readonly hasMandate: boolean;
  readonly isGuest: boolean;
  /** What the method's payment-methods entry says about saving it. */
  readonly saveSupport: AvailablePaymentMethod["saveSupport"];
  readonly method: ConsentMethod;
}

/**
 * - `mandate`: the terms are shown and acceptance is sent without a tick.
 * - `save`: a checkbox is shown; acceptance is sent only when it is ticked.
 * - `none`: nothing is shown and nothing is sent.
 */
export type Consent =
  | { readonly kind: "mandate" }
  | {
      readonly kind: "save";
      readonly support: Exclude<AvailablePaymentMethod["saveSupport"], "no">;
    }
  | { readonly kind: "none" };

/** Decides the consent of a payment from the intent and the selected method. */
export type ConsentFor = (input: ConsentInput) => Consent;

/** True when the request carries `customer_acceptance`: a mandate always, a save only when ticked. */
export type AcceptanceToSend = (
  consent: Consent,
  input: { readonly isChecked: boolean },
) => boolean;
