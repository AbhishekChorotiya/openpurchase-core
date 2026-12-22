// How a payment update ends a flow: one that needs the customer runs its next actions, then every update maps to a result.
import { type ApiFailure, toOpError } from "../../api/failures/map-api-failure.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import { classifyPaymentStatus } from "../../domain/payment-status.js";
import type { PaymentSummary } from "../../domain/payment.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import type { Flow } from "./run-flow.js";
import { type NextActionContext, runNextActions } from "../next-action/run-next-actions.js";
import { toConfirmResult } from "./to-confirm-result.js";

export interface SettleContext {
  // What the next actions run on.
  readonly actions: Omit<NextActionContext, "signal" | "deadline" | "handledTypes" | "returnUrl">;
  readonly flow: Flow;
  readonly payment: PaymentSummary;
  readonly messages: (code: OpErrorCode) => string;
  // The method category the result is classified by (a failed card is a decline).
  readonly category: string | undefined;
  // The validated effective returnUrl.
  readonly returnUrl: string | undefined;
  // The payment needs a next action: a wallet sheet can close while the flow goes on without it.
  readonly onActionRequired?: (() => void) | undefined;
}

export async function settleUpdate(
  first: PaymentUpdate,
  context: SettleContext,
): Promise<ConfirmResult> {
  const { payment, messages } = context;
  let update = first;
  if (classifyPaymentStatus(update.status) === "action_required") {
    context.onActionRequired?.();
    const outcome = await runNextActions(
      {
        ...context.actions,
        signal: context.flow.deadline.signal,
        deadline: context.flow.deadline,
        handledTypes: context.flow.handledTypes,
        returnUrl: context.returnUrl,
      },
      update,
    );
    if (outcome.kind === "failure") {
      return { status: outcome.status, payment, error: toOpError(outcome.code, messages) };
    }
    if (outcome.kind === "api_failure") return failureResult(outcome.failure, payment, messages);
    update = outcome.update;
  }
  const { status, amount, currency } = update;
  return toConfirmResult(
    { ...payment, status, amount, currency },
    update,
    messages,
    context.category,
  );
}

// The result of a failed call; an integration failure is the merchant's mistake and throws.
export function failureResult(
  failure: ApiFailure,
  payment: PaymentSummary,
  messages: (code: OpErrorCode) => string,
): ConfirmResult {
  if (failure.kind === "integration") throw failure.error;
  if (failure.kind === "reconcile" || failure.error.code === "payment_outcome_unknown") {
    return { status: "unknown", payment, error: toOpError("payment_outcome_unknown", messages) };
  }
  const isExpired = failure.error.code === "session_expired";
  return { status: isExpired ? "expired" : "failed", payment, error: failure.error };
}
