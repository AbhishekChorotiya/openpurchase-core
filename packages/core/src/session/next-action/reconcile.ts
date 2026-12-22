// Asking the backend what became of the payment when the customer's flow or a call ended without a clear answer.
import type { ApiFailure } from "../../api/failures/map-api-failure.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import { ABORTED, type Runtime } from "./abort.js";
import { apiFailureOutcome, failure, stillRequiresAction, unknownOutcome } from "./outcome.js";
import type { NextActionOutcome } from "./run-next-actions.js";

type SyncedRetrieve =
  | { readonly isSynced: true; readonly update: PaymentUpdate }
  | { readonly isSynced: false; readonly outcome: NextActionOutcome };

// One force-synced retrieve: the payment, or the outcome when it could not be had.
export async function retrieveSynced(runtime: Runtime): Promise<SyncedRetrieve> {
  const response = await runtime.abortable(
    runtime.context.gateway.retrievePayment({ forceSync: true }, { signal: runtime.signal }),
  );
  if (response === ABORTED) return { isSynced: false, outcome: runtime.abortFailure() };
  if (!response.ok) {
    return {
      isSynced: false,
      outcome:
        response.error.kind === "integration"
          ? apiFailureOutcome(response.error)
          : unknownOutcome(),
    };
  }
  return { isSynced: true, update: response.value };
}

// Retrieves, then settles on the payment unless it still waits for the customer: then `stuckCode` fails it.
async function reconcileWith(
  runtime: Runtime,
  stuckCode: "authentication_cancelled" | "authentication_failed",
): Promise<NextActionOutcome> {
  const retrieved = await retrieveSynced(runtime);
  if (!retrieved.isSynced) return retrieved.outcome;
  return stillRequiresAction(retrieved.update)
    ? failure("failed", stuckCode)
    : { kind: "update", update: retrieved.update };
}

// Customer closed the view: the payment may have moved on anyway, so ask first (doc 11 §5).
export function reconcileAfterDismissal(runtime: Runtime): Promise<NextActionOutcome> {
  return reconcileWith(runtime, "authentication_cancelled");
}

// A non-idempotent call (E6, E7) whose answer was lost or refused: never resend, retrieve instead.
export function reconcileAfterFailedCall(
  runtime: Runtime,
  callFailure: ApiFailure,
): Promise<NextActionOutcome> {
  if (callFailure.kind === "integration") return Promise.resolve(apiFailureOutcome(callFailure));
  return reconcileWith(runtime, "authentication_failed");
}
