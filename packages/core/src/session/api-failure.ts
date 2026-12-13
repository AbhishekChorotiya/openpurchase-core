// The OpError an API failure stands for, shared by the flows that read a payment without a session.
import { type ApiFailure, toOpError } from "../api/map-api-failure.js";
import type { OpError } from "../errors/op-error.js";
import type { OpErrorCode } from "../errors/codes.js";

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
