// What the payment engine and the tokenization engine share: how a listener's throw is logged, how the machine's states
// read to the merchant, what a failed first load resolves with, and a promise that an abort can cut short.
import { type ApiFailure, toOpError } from "../../api/failures/map-api-failure.js";
import type { OpError } from "../../errors/op-error.js";
import type { SessionState } from "../../public/payment-session.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";
import { failureToOpError } from "../../api/failures/failure-outcome.js";
import { messagesEn } from "../gateway/create-gateway.js";
import type { SessionMachineState } from "../state/session-machine.js";

// A listener that throws is a bug of ours: logged by class name, never allowed to stop the flow that triggered it.
export function listenerErrorReporter(logger: Logger): (error: unknown) => void {
  return (error) => {
    // SECURITY: only the error class name; the message may contain anything.
    logger.log(
      "exception",
      { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
      "ERROR",
    );
  };
}

// `loading`/`failed` never occur after `settled`; map both to `ready`. A refresh is internal: the
// merchant sees `ready` throughout, as before the machine tracked it.
export function publicState(state: SessionMachineState): SessionState {
  return state === "loading" || state === "failed" || state === "refreshing" ? "ready" : state;
}

// The error a failed first load resolves with. An integration failure throws.
export function failedLoadToError(
  { failure, bug }: { readonly failure: ApiFailure | undefined; readonly bug: unknown },
  logger: Logger,
): OpError {
  if (failure === undefined) {
    // SECURITY: only the error class name; the message may contain anything.
    const type = bug instanceof Error ? bug.name : typeof bug;
    logger.log("exception", { "exception.type": safe(type) }, "ERROR");
    // A thrown load is a retryable internal error.
    return toOpError("internal_error", messagesEn, { isRetryable: true });
  }
  // A `reconcile` failure (IR_14, which E1 never answers) is a retryable internal error too.
  return failureToOpError(failure, messagesEn);
}

// Rejects with the signal's reason when it aborts first; the request itself keeps running.
export function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => {
      reject(signal.reason);
    });
    promise.then(resolve, reject);
  });
}
