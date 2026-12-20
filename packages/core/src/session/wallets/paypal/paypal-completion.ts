import type { ConfirmResult } from "../../../public/payment-session.js";

// The PayPal page has no sheet to complete: its popup is gone at the approval. This only tells the page whether to
// re-enable its button; a failure is the merchant's to show (`session.error`), the closed popup cannot.
export interface PaypalCompletion {
  readonly isOk: boolean;
}

export const toPaypalCompletion = (result: ConfirmResult): PaypalCompletion => ({
  isOk: result.error === undefined,
});
