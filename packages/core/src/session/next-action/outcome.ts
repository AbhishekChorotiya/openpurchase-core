// Outcome builders shared by the next-action steps.
import type { ApiFailure, PaymentUpdate } from "../../api/index.js";
import { classifyPaymentStatus } from "../../domain/index.js";
import type { OpErrorCode } from "../../errors/index.js";
import { safe } from "../../telemetry/index.js";
import type { Runtime } from "./abort.js";
import type { NextActionOutcome } from "./run-next-actions.js";

export const failure = (status: "failed" | "unknown", code: OpErrorCode): NextActionOutcome => ({
  kind: "failure",
  status,
  code,
});

export const apiFailureOutcome = (apiFailure: ApiFailure): NextActionOutcome => ({
  kind: "api_failure",
  failure: apiFailure,
});

// The payment's result is not known: neither success nor failure can be claimed.
export const unknownOutcome = (): NextActionOutcome =>
  failure("unknown", "payment_outcome_unknown");

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

export const stillRequiresAction = (update: PaymentUpdate): boolean =>
  classifyPaymentStatus(update.status) === "action_required";

export function logCompleted(
  runtime: Runtime,
  type: ReturnType<typeof safe>,
  outcome: string,
  startedAt: number,
): void {
  runtime.logger.log("next_action.completed", {
    "openpurchase.next_action.type": type,
    outcome: safe(outcome),
    duration_ms: runtime.clock.now() - startedAt,
  });
}
