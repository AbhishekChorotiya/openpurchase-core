// Confirm flow: collect the card, confirm, classify the outcome.
import {
  type ApiFailure,
  type PaymentsGateway,
  type PaymentUpdate,
  toOpError,
} from "../api/index.js";
import {
  type CardDetails,
  classifyPaymentStatus,
  isTerminalPaymentStatus,
  type PaymentSummary,
} from "../domain/index.js";
import { type OpError, type OpErrorCode, IntegrationError } from "../errors/index.js";
import {
  type Backoff,
  checkReturnUrl,
  err,
  type Result,
  retry,
  type Sensitive,
  timeoutSignal,
} from "../lib/index.js";
import type { ClockPort, DevicePort, NextActionHost } from "../ports/index.js";
import { type Logger, safe } from "../telemetry/index.js";
import type { ConfirmParams, ConfirmResult } from "../public/index.js";
import { runNextActions } from "./next-action/run-next-actions.js";
import { isOutcomeOpen } from "./outcome-open.js";
import type { SessionFlowEvent } from "./session-machine.js";
import type { ReadableStore } from "./snapshot-store.js";
import type { SessionSnapshot } from "./snapshot.js";

export interface SecureInputProvider {
  collect(): Promise<Result<Sensitive<CardDetails>>>;
}

export type ConfirmOptions = Pick<ConfirmParams, "returnUrl">;
export type { ConfirmResult };

export interface ConfirmDeps {
  readonly snapshot: ReadableStore<SessionSnapshot>;
  readonly send: (event: SessionFlowEvent) => void;
  readonly gateway: PaymentsGateway;
  readonly secureInput: SecureInputProvider | undefined;
  readonly device: DevicePort;
  readonly clock: ClockPort;
  readonly messages: (code: OpErrorCode) => string;
  readonly logger: Logger;
  readonly host: NextActionHost;
  // Aborted by destroy(): ends every wait the confirm is in.
  readonly signal: AbortSignal;
  // Dev builds only: backend URLs on http://localhost.
  readonly allowLocalHttp?: boolean | undefined;
  // Backend URLs on the SDK's own origin are rejected.
  readonly sdkOrigin?: string | undefined;
}

const RECONCILE_BACKOFF: Backoff = { initialMs: 1000, factor: 2, maxAttempts: 5 };

// Sentinel thrown inside `retry` while the payment's outcome is still open.
const OUTCOME_OPEN = new Error("Payment outcome is still open");

// Below the loader's 120 s confirm timer, so the engine answers before the loader gives up.
const CONFIRM_DEADLINE_MS = 100_000;

export async function runConfirm(
  deps: ConfirmDeps,
  options: ConfirmOptions = {},
): Promise<ConfirmResult> {
  const { snapshot, send, gateway, secureInput, device, clock, messages, logger, host } = deps;
  const { state, payment } = snapshot.getState();
  if (state === "busy") {
    throw new IntegrationError(
      "flow_in_progress",
      "confirm(): the previous confirm has not ended.",
    );
  }
  if (state === "destroyed") {
    throw new IntegrationError("session_destroyed", "confirm(): the session was destroyed.");
  }
  if (state === "expired") {
    return { status: "expired", payment, error: toOpError("session_expired", messages) };
  }
  // A completed payment returns its result again without an API call, so a double click is safe.
  if (state === "completed") return toResult(payment, undefined, messages);
  if (secureInput === undefined) {
    throw new IntegrationError("unknown_payment_method", "confirm(): mount the card fields first.");
  }

  const startedAt = clock.now();
  send({ type: "flow.start" });
  logger.log("payment.confirm.started", {
    "openpurchase.payment_method.type": safe("card"),
    trigger: "headless",
  });
  const handledTypes: ReturnType<typeof safe>[] = [];
  const deadline = timeoutSignal(CONFIRM_DEADLINE_MS, { clock, signal: deps.signal });
  let result: ConfirmResult;
  try {
    result = await confirmCard(secureInput);
  } catch (error) {
    send({ type: "flow.end", payment });
    throw error;
  } finally {
    deadline.clear();
  }
  // The backend's `session_expired` ends the session; a closed payment completes it instead.
  const hasSessionExpired =
    result.status === "expired" && !isTerminalPaymentStatus(result.payment.status);
  send(
    hasSessionExpired ? { type: "flow.expired" } : { type: "flow.end", payment: result.payment },
  );

  const durationMs = clock.now() - startedAt;
  if (result.error === undefined) {
    logger.log("payment.confirm.completed", {
      "openpurchase.payment.status": safe(result.status),
      duration_ms: durationMs,
      "openpurchase.next_actions": handledTypes,
    });
  } else {
    logger.log(
      "payment.confirm.failed",
      { "error.type": safe(result.error.code), duration_ms: durationMs },
      "WARN",
    );
  }
  return result;

  async function confirmCard(provider: SecureInputProvider): Promise<ConfirmResult> {
    const card = await provider.collect();
    if (!card.ok) return { status: "requires_payment_method", payment, error: card.error };

    const returnUrl = options.returnUrl ?? payment.returnUrl;
    if (returnUrl !== undefined) {
      const checked = checkReturnUrl(returnUrl);
      if (!checked.ok) {
        logger.log("security.url_rejected", {
          context: safe("return_url"),
          reason: safe(checked.reason),
        });
        // Only `OpErrorCode`s are results; an unusable returnUrl is the merchant's integration mistake.
        throw new IntegrationError(
          "return_url_invalid",
          "confirm(): returnUrl must be an https URL (http only for localhost) without credentials, at most 2048 characters.",
        );
      }
    }

    let response = await gateway.confirmCard({
      card: card.value,
      returnUrl,
      browserInfo: device.browserInfo(),
    });
    if (!response.ok && isOutcomeOpen(response.error)) response = await reconcile();
    if (response.ok) {
      let update = response.value;
      if (classifyPaymentStatus(update.status) === "action_required") {
        const outcome = await runNextActions(
          {
            gateway,
            host,
            clock,
            logger,
            signal: deadline.signal,
            engineSignal: deps.signal,
            urlPolicy: { allowLocalHttp: deps.allowLocalHttp, sdkOrigin: deps.sdkOrigin },
            returnUrl,
            handledTypes,
          },
          update,
        );
        if (outcome.kind === "failure") {
          return {
            status: outcome.status,
            payment,
            error: toOpError(outcome.code, messages),
          };
        }
        if (outcome.kind === "api_failure") return failureResult(outcome.failure);
        update = outcome.update;
      }
      const { status, amount, currency } = update;
      return toResult({ ...payment, status, amount, currency }, update, messages);
    }
    return failureResult(response.error);
  }

  function failureResult(failure: ApiFailure): ConfirmResult {
    if (failure.kind === "integration") throw failure.error;
    if (failure.kind === "reconcile" || failure.error.code === "payment_outcome_unknown") {
      return {
        status: "unknown",
        payment,
        error: toOpError("payment_outcome_unknown", messages),
      };
    }
    const isExpired = failure.error.code === "session_expired";
    return { status: isExpired ? "expired" : "failed", payment, error: failure.error };
  }

  // Only the payment itself settles an open outcome; any other answer leaves it unknown.
  async function reconcile(): Promise<Result<PaymentUpdate, ApiFailure>> {
    const unknown = err({
      kind: "error" as const,
      error: toOpError("payment_outcome_unknown", messages),
    });
    try {
      const retrieved = await retry(
        async () => {
          // Without force_sync a `processing` payment returns the stored status, not the connector's.
          const attempt = await gateway.retrievePayment({ forceSync: true });
          if (!attempt.ok && isOutcomeOpen(attempt.error)) throw OUTCOME_OPEN;
          return attempt;
        },
        { clock, backoff: RECONCILE_BACKOFF, shouldRetry: (error) => error === OUTCOME_OPEN },
      );
      return retrieved.ok ? retrieved : unknown;
    } catch (error) {
      if (error !== OUTCOME_OPEN) throw error;
      return unknown;
    }
  }
}

function toResult(
  payment: PaymentSummary,
  update: PaymentUpdate | undefined,
  messages: (code: OpErrorCode) => string,
): ConfirmResult {
  switch (classifyPaymentStatus(payment.status)) {
    case "succeeded": {
      return {
        status: payment.status === "requires_capture" ? "requires_capture" : "succeeded",
        payment,
      };
    }
    case "pending": {
      return { status: "processing", payment };
    }
    case "failed": {
      return {
        status: payment.status === "failed" ? "failed" : "requires_payment_method",
        payment,
        error: declined(update, messages),
      };
    }
    case "closed": {
      return {
        status: "expired",
        payment,
        error: toOpError("session_expired", messages),
      };
    }
    case "action_required": {
      return {
        status: "failed",
        payment,
        error: toOpError("next_action_unsupported", messages),
      };
    }
    case "unconfirmed": {
      return {
        status: "failed",
        payment,
        error: toOpError("api_unexpected_response", messages),
      };
    }
  }
}

function declined(
  update: PaymentUpdate | undefined,
  messages: (code: OpErrorCode) => string,
): OpError {
  return {
    ...toOpError("card_declined", messages),
    ...(update?.declineMessage !== undefined && { message: update.declineMessage }),
    ...(update?.declineCode !== undefined && { declineCode: update.declineCode }),
  };
}
