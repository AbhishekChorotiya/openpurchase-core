// Whether a failed payment call leaves the payment's outcome open, so only a later retrieve can tell.
import type { ApiFailure } from "../api/map-api-failure.js";

// A lost response, a 5xx, or IR_14: the payment may have moved on, so only the server knows.
export const isOutcomeOpen = (failure: ApiFailure): boolean =>
  failure.kind === "reconcile" || (failure.kind === "error" && failure.error.isRetryable);
