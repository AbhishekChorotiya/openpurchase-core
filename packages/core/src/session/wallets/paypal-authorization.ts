// What the PayPal page hands back when the customer approves: the id of the order the controller created for its click.
// PayPal's `payerId` is not part of it (nothing reads it).
import type { ConfirmResult } from "../../public/payment-session.js";

// SECURITY: wallet-returned data; the whole value travels as `Sensitive` and never reaches the merchant page.
export interface PaypalAuthorization {
  readonly orderId: string;
}

// The PayPal page has no sheet to complete: its popup is gone at the approval. This only tells the page whether to
// re-enable its button; a failure is the merchant's to show (`session.error`), the closed popup cannot.
export interface PaypalCompletion {
  readonly isOk: boolean;
}

export const toPaypalCompletion = (result: ConfirmResult): PaypalCompletion => ({
  isOk: result.error === undefined,
});
