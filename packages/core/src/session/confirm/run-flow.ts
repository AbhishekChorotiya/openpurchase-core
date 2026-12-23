// The frame every payment flow shares: one start through the gate, one deadline, and the flow's end (or its failure) sent to
// the session machine and logged.
import { type PausableDeadline, pausableTimeoutSignal } from "../../runtime/async.js";
import { isTerminalPaymentStatus } from "../../domain/payment-status.js";
import type { PaymentSummary } from "../../domain/payment.js";
import type { ClockPort } from "../../ports/clock.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe, type SafeAttributes } from "../../telemetry/safe-string.js";
import type { SessionFlowEvent } from "../state/session-machine.js";
import type { StartGate, StartRefusal } from "../state/start-gate.js";

// Pauses while the customer is busy with a presented view (a 3DS challenge, capped at 10 min there), so the
// loader's confirm timer must cover that cap plus this deadline.
export const FLOW_DEADLINE_MS = 100_000;

export interface FlowDependencies {
  readonly gate: StartGate;
  readonly send: (event: SessionFlowEvent) => void;
  readonly clock: ClockPort;
  readonly logger: Logger;
  // Aborted by destroy(): ends every wait the flow is in.
  readonly signal: AbortSignal;
}

// What the flow's body gets: the deadline that ends its waits and the next-action types it handled (for the outcome log).
export interface Flow {
  readonly deadline: PausableDeadline;
  readonly handledTypes: ReturnType<typeof safe>[];
}

export interface FlowOptions {
  readonly kind: "confirm" | "wallet-confirm";
  // The payment the session ends with when the body throws.
  readonly payment: PaymentSummary;
  readonly started: SafeAttributes<"payment.confirm.started">;
  // The answer for a start the gate refuses (or a throw for one that cannot be answered).
  readonly refused: (refusal: StartRefusal) => ConfirmResult;
}

export async function runFlow(
  dependencies: FlowDependencies,
  options: FlowOptions,
  body: (flow: Flow) => Promise<ConfirmResult>,
): Promise<ConfirmResult> {
  const { send, clock, logger } = dependencies;
  const startedAt = clock.now();
  // The same call that checks starts it: nothing runs between a caller's check and this one.
  const refusal = dependencies.gate.begin(options.kind);
  if (refusal !== undefined) return options.refused(refusal);
  logger.log("payment.confirm.started", options.started);
  const handledTypes: ReturnType<typeof safe>[] = [];
  const deadline = pausableTimeoutSignal(FLOW_DEADLINE_MS, { clock, signal: dependencies.signal });
  let result: ConfirmResult;
  try {
    result = await body({ deadline, handledTypes });
  } catch (error) {
    send({ type: "flow.end", ended: options.payment });
    throw error;
  } finally {
    deadline.clear();
  }
  send(endFlowEvent(result));
  logOutcome(logger, result, clock.now() - startedAt, handledTypes);
  return result;
}

// The backend's `session_expired` ends the session; a closed payment completes it instead.
function endFlowEvent(result: ConfirmResult): SessionFlowEvent {
  const hasSessionExpired =
    result.status === "expired" && !isTerminalPaymentStatus(result.payment.status);
  return hasSessionExpired ? { type: "flow.expired" } : { type: "flow.end", ended: result.payment };
}

function logOutcome(
  logger: Logger,
  result: ConfirmResult,
  durationMs: number,
  handledTypes: ReturnType<typeof safe>[],
): void {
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
}
