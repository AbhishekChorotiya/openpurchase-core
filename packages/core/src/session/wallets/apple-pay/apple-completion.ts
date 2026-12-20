// What the Apple Pay sheet is told when the confirm ends: the status of `completePayment`. The page maps `success` to
// `STATUS_SUCCESS` and `failure` to `STATUS_FAILURE` with one `ApplePayError`. `message` is the catalog text of the error
// code, never backend text or a value.
import type { OpErrorCode } from "../../../errors/codes.js";
import type { ConfirmResult } from "../../../public/payment-session.js";

export type ApplePayCompletion =
  | { readonly status: "success" }
  | {
      readonly status: "failure";
      readonly errors: readonly [{ readonly code: "unknown"; readonly message: string }];
    };

export function appleError(
  code: OpErrorCode,
  messages: (code: OpErrorCode) => string,
): ApplePayCompletion {
  return { status: "failure", errors: [{ code: "unknown", message: messages(code) }] };
}

// Apple has no neutral status for a payment that goes on elsewhere, and the sheet cannot stay open for it (the session ends
// within about 30 s). A payment that needs a next action (3DS) is a success here, as it is for Google: the sheet closes
// first and the flow goes on without it. The alternative, `failure`, would tell the customer "Payment Not Completed" about
// a payment that can still be charged, which is the worse lie. The merchant's `confirmresult` carries the real outcome.
export function toAppleCompletion(
  result: ConfirmResult,
  messages: (code: OpErrorCode) => string,
): ApplePayCompletion {
  return result.error === undefined
    ? { status: "success" }
    : appleError(result.error.code, messages);
}
