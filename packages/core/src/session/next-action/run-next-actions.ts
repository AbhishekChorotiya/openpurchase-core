// Hop loop for payments that need the customer: resolve, navigate, collect device data or authenticate (3DS), poll, repeat (doc 11 §2, §5).
import type { ApiFailure } from "../../api/failures/map-api-failure.js";
import type { PaymentsGateway } from "../../api/gateway/payments.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { PausableDeadline } from "../../runtime/async.js";
import type { UrlPolicyOptions } from "../../lib/url-policy.js";
import type { ClockPort } from "../../ports/clock.js";
import type { NextActionHost } from "../../ports/next-action-host.js";
import type { NextActionPresenter } from "../../ports/next-action-presenter.js";
import { type Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";
import { createAbortHelpers, type Runtime } from "./abort.js";
import { failure, stillRequiresAction } from "./outcome.js";
import { resolvePlan } from "./poll.js";
import { nextActionLabel, planIdentity, type NextActionPlan } from "./resolve.js";
import { navigate, runDdc, runFrameRedirect } from "./redirect.js";
import { runHiddenIframe, runThreeDs } from "./three-ds.js";

const MAX_NEXT_ACTION_HOPS = 5;

export interface NextActionContext {
  readonly gateway: PaymentsGateway;
  readonly host: NextActionHost;
  // Shows the 3DS challenge and a frame redirect. Absent on platforms without a visible surface.
  readonly presenter: NextActionPresenter | undefined;
  readonly clock: ClockPort;
  readonly logger: Logger;
  // Aborts on destroy() or on the overall confirm deadline.
  readonly signal: AbortSignal;
  // Aborts on destroy() only; tells the two causes of `signal` apart.
  readonly engineSignal: AbortSignal;
  // Pauses the deadline behind `signal` while a presented view waits for the customer.
  readonly deadline: Pick<PausableDeadline, "pause">;
  readonly urlPolicy: UrlPolicyOptions;
  // The API base URL's origin: where backend pages that report a result are served from.
  readonly apiOrigin: string | undefined;
  // The validated effective returnUrl.
  readonly returnUrl: string | undefined;
  // Filled with the next_action types handled, for payment.confirm.completed.
  readonly handledTypes: ReturnType<typeof safe>[];
}

export type NextActionOutcome =
  // The payment left (or the engine found a new) action state: classify it.
  | { readonly kind: "update"; readonly update: PaymentUpdate }
  | { readonly kind: "failure"; readonly status: "failed" | "unknown"; readonly code: OpErrorCode }
  | { readonly kind: "api_failure"; readonly failure: ApiFailure };

export async function runNextActions(
  context: NextActionContext,
  first: PaymentUpdate,
): Promise<NextActionOutcome> {
  const { logger, signal, clock } = context;
  const runtime: Runtime = {
    context,
    signal,
    clock,
    logger,
    ...createAbortHelpers(signal, clock, context.engineSignal),
  };
  // E6 and E7 are not idempotent: the same authentication or method step never runs twice in one confirm.
  const seenInvocations = new Set<string>();

  let update = first;
  for (let hops = 0; ; hops++) {
    if (!stillRequiresAction(update)) return { kind: "update", update };
    if (signal.aborted) return runtime.abortFailure();
    if (hops >= MAX_NEXT_ACTION_HOPS) return failure("failed", "next_action_loop_exceeded");

    const plan = resolvePlan(runtime, update);
    if (update.nextAction !== undefined) {
      const type = safe(nextActionLabel(update.nextAction));
      context.handledTypes.push(type);
      logger.log("next_action.received", { "openpurchase.next_action.type": type });
    }
    if (plan.kind === "three_ds" || plan.kind === "hidden_iframe") {
      const identity = planIdentity(plan);
      if (identity !== undefined) {
        if (seenInvocations.has(identity)) return failure("failed", "next_action_loop_exceeded");
        seenInvocations.add(identity);
      }
    }
    const outcome = await runPlan(runtime, plan);
    if (outcome.kind !== "update") return outcome;
    update = outcome.update;
  }
}

async function runPlan(runtime: Runtime, plan: NextActionPlan): Promise<NextActionOutcome> {
  const { context, logger } = runtime;
  switch (plan.kind) {
    case "unsupported": {
      logger.log("next_action.unsupported", { "openpurchase.next_action.type": safe(plan.type) });
      return failure("failed", "next_action_unsupported");
    }
    case "invalid": {
      logger.log(
        "contract.schema_mismatch",
        { endpoint: safe("next_action"), path: safe(plan.type) },
        "ERROR",
      );
      return failure("failed", "api_unexpected_response");
    }
    case "rejected": {
      logger.log("security.url_rejected", {
        context: safe(plan.context),
        reason: safe(plan.reason),
      });
      return failure("failed", "next_action_unsupported");
    }
    case "navigate": {
      // Without a presenter the platform cannot show a frame: the flag is advisory, so the page redirects.
      if (plan.target === "frame" && context.presenter !== undefined) {
        return runFrameRedirect(runtime, plan.url, context.presenter);
      }
      logger.log("next_action.presented", {
        "openpurchase.next_action.type": safe("redirect_to_url"),
        presenter: "navigation",
      });
      return navigate(runtime, plan.url, "redirect_to_url", safe("redirect_to_url"));
    }
    case "ddc": {
      return runDdc(runtime, plan);
    }
    case "three_ds": {
      return runThreeDs(runtime, plan);
    }
    case "hidden_iframe": {
      return runHiddenIframe(runtime, plan);
    }
  }
}
