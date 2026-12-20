// What an API failure means for a session flow: the OpError it stands for, and whether it leaves the payment's outcome open.
import { type ApiFailure, toOpError } from "../../api/map-api-failure.js";
import type { OpError } from "../../errors/op-error.js";
import type { OpErrorCode } from "../../errors/codes.js";

// An integration failure is the merchant's mistake, so it throws. A reconcile failure is a retryable
// internal error here: this caller has nothing to reconcile.
export function failureToOpError(
  failure: ApiFailure,
  messages: (code: OpErrorCode) => string,
): OpError {
  if (failure.kind === "integration") throw failure.error;
  if (failure.kind === "reconcile") {
    return toOpError("internal_error", messages, { isRetryable: true });
  }
  return failure.error;
}

// Whether a failed payment call leaves the payment's outcome open, so only a later retrieve can tell: a lost response,
// a 5xx, or IR_14 (the payment may have moved on, so only the server knows).
export const isOutcomeOpen = (failure: ApiFailure): boolean =>
  failure.kind === "reconcile" || (failure.kind === "error" && failure.error.isRetryable);
