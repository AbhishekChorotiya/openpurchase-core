// What the Google sheet is told when the confirm ends: `onPaymentAuthorized`'s `PaymentAuthorizationResult`.
// `message` is the catalog text of the error code, never backend text or a value.
import type { OpErrorCode } from "../../../errors/codes.js";
import type { ConfirmResult } from "../../../public/payment-session.js";

export type GooglePayCompletion =
  | { readonly transactionState: "SUCCESS" }
  | {
      readonly transactionState: "ERROR";
      readonly error: {
        readonly intent: "PAYMENT_AUTHORIZATION";
        // PAYMENT_DATA_INVALID keeps the sheet open so the customer can pick another card; OTHER_ERROR closes it.
        readonly reason: "PAYMENT_DATA_INVALID" | "OTHER_ERROR";
        readonly message: string;
      };
    };

export function googleError(
  code: OpErrorCode,
  messages: (code: OpErrorCode) => string,
  reason: "PAYMENT_DATA_INVALID" | "OTHER_ERROR" = "OTHER_ERROR",
): GooglePayCompletion {
  return {
    transactionState: "ERROR",
    error: { intent: "PAYMENT_AUTHORIZATION", reason, message: messages(code) },
  };
}

// A payment that needs a next action (3DS) is a success for the sheet: it closes first and the flow goes on without it.
export function toGoogleCompletion(
  result: ConfirmResult,
  messages: (code: OpErrorCode) => string,
): GooglePayCompletion {
  if (result.error === undefined) return { transactionState: "SUCCESS" };
  const { code } = result.error;
  // Only a decline is the customer's to fix in the sheet (the sheet's card is a wallet payment, so `payment_failed`); the rest closes it.
  const isDecline =
    result.status === "requires_payment_method" &&
    (code === "card_declined" || code === "payment_failed");
  return googleError(code, messages, isDecline ? "PAYMENT_DATA_INVALID" : "OTHER_ERROR");
}
