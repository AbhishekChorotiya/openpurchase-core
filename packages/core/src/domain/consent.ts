// What the customer's consent to save a method looks like and when it is sent (doc 10 §4.3). The frame (what to show)
// and the confirm contributors (what to send) both read these two functions, so they cannot disagree.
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

/**
 * Whether the intent sets up a mandate: a `setup_mandate` or `new_mandate` payment, or a mandate payment. The one
 * rule the confirm contributors and the payment frame's view both read.
 */
export function hasMandateIntent(intent: {
  readonly paymentType: string | undefined;
  readonly hasMandatePayment: boolean;
}): boolean {
  return (
    intent.paymentType === "setup_mandate" ||
    intent.paymentType === "new_mandate" ||
    intent.hasMandatePayment
  );
}

/**
 * A mandate wins for every card, saved or not, and for a guest: its terms are shown as consent. Past that a saved
 * card and a guest have nothing to save, and so has a method the backend cannot save. A non-card method never
 * saves in M2, and never accepts a mandate (the mandate text is deferred with bank debit).
 */
export const consentFor: ConsentFor = ({ hasMandate, isGuest, saveSupport, method }) => {
  if (method === "method") return { kind: "none" };
  if (hasMandate) return { kind: "mandate" };
  if (method === "savedCard" || isGuest || saveSupport === "no") return { kind: "none" };
  return { kind: "save", support: saveSupport };
};

export const acceptanceToSend: AcceptanceToSend = (consent, { isChecked }) =>
  consent.kind === "mandate" || (consent.kind === "save" && isChecked);
