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
import { type Backoff, err, type Result, retry, type Sensitive } from "../lib/index.js";
import type { ClockPort, DevicePort } from "../ports/index.js";
import { type Logger, safe } from "../telemetry/index.js";
import type { ConfirmParams, ConfirmResult } from "../public/index.js";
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
}

const RECONCILE_BACKOFF: Backoff = { initialMs: 1000, factor: 2, maxAttempts: 5 };

// Sentinel thrown inside `retry` while the payment's outcome is still open.
const OUTCOME_OPEN = new Error("Payment outcome is still open");

// A lost response, a 5xx, or IR_14: the payment may have moved on, so only the server knows.
const isOutcomeOpen = (failure: ApiFailure): boolean =>
  failure.kind === "reconcile" || (failure.kind === "error" && failure.error.isRetryable);

export async function runConfirm(
  deps: ConfirmDeps,
  options: ConfirmOptions = {},
): Promise<ConfirmResult> {
  const { snapshot, send, gateway, secureInput, device, clock, messages, logger } = deps;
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
  let result: ConfirmResult;
  try {
    result = await confirmCard(secureInput);
  } catch (error) {
    send({ type: "flow.end", payment });
    throw error;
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
      "openpurchase.next_actions": [],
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

    let response = await gateway.confirmCard({
      card: card.value,
      returnUrl: options.returnUrl ?? payment.returnUrl,
      browserInfo: device.browserInfo(),
    });
    if (!response.ok && isOutcomeOpen(response.error)) response = await reconcile();
    if (response.ok) {
      const { status, amount, currency } = response.value;
      return toResult({ ...payment, status, amount, currency }, response.value, messages);
    }
    const failure = response.error;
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
