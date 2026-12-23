// handleNextAction: continues a payment the merchant's server already confirmed, with the engine of `confirm`
// (one flight, one deadline, the same next actions). It reads the payment once, then settles that update.
import { toOpError } from "../../api/failures/map-api-failure.js";
import { IntegrationError } from "../../errors/integration-error.js";
import type { OpErrorCode } from "../../errors/codes.js";
import { checkReturnUrl } from "../../lib/url-policy.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import { safe } from "../../telemetry/safe-string.js";
import type { ConfirmDependencies } from "./confirm.js";
import { type Flow, runFlow } from "./run-flow.js";
import { failureResult, settleUpdate } from "./settle-update.js";
import type { StartRefusal } from "../state/start-gate.js";
import { toConfirmResult } from "./to-confirm-result.js";

export async function runHandleNextAction(
  dependencies: ConfirmDependencies,
): Promise<ConfirmResult> {
  const { snapshot, gateway, messages, logger } = dependencies;
  const { payment } = snapshot.getState();
  // The URL the merchant's server set at confirm time. An unusable one is a value here, not a throw: it only takes
  // the redirect-mode return away, so a 3DS challenge or a plain redirect still runs.
  const checked = payment.returnUrl === undefined ? undefined : checkReturnUrl(payment.returnUrl);
  if (checked?.ok === false) {
    logger.log("security.url_rejected", {
      context: safe("return_url"),
      reason: safe(checked.reason),
    });
  }
  const returnUrl = checked?.ok === true ? payment.returnUrl : undefined;

  return runFlow(
    dependencies,
    {
      kind: "confirm",
      payment,
      started: { "openpurchase.payment_method.type": safe("none"), trigger: "next_action" },
      refused: (refusal) => refused(refusal, payment, messages, dependencies.lastConfirm.category),
    },
    async (flow: Flow) => {
      // No force_sync: the stored status is what the merchant's confirm left.
      const read = await gateway.retrievePayment(
        { forceSync: false },
        { signal: flow.deadline.signal },
      );
      if (!read.ok) return failureResult(read.error, payment, messages);
      const { status, amount, currency } = read.value;
      const current = { ...payment, status, amount, currency };
      // Nothing to continue: the customer has to choose a payment method first.
      if (status === "requires_payment_method") {
        return {
          status: "requires_payment_method",
          payment: current,
          error: toOpError("next_action_not_pending", messages),
        };
      }
      return settleUpdate(read.value, {
        actions: {
          gateway,
          host: dependencies.host,
          presenter: dependencies.presenter,
          clock: dependencies.clock,
          logger,
          engineSignal: dependencies.signal,
          apiOrigin: dependencies.apiOrigin,
          urlPolicy: {
            canUseLocalHttp: dependencies.canUseLocalHttp,
            sdkOrigin: dependencies.sdkOrigin,
          },
        },
        flow,
        payment,
        messages,
        category: read.value.paymentMethod,
        returnUrl,
      });
    },
  );
}

function refused(
  refusal: StartRefusal,
  payment: ConfirmResult["payment"],
  messages: (code: OpErrorCode) => string,
  lastCategory: string | undefined,
): ConfirmResult {
  switch (refusal) {
    case "busy":
    case "refreshing":
    case "sheet":
      throw new IntegrationError(
        "flow_in_progress",
        "handleNextAction(): a confirm, a refresh or a wallet sheet has not ended.",
      );
    case "destroyed":
      throw new IntegrationError(
        "session_destroyed",
        "handleNextAction(): the session was destroyed.",
      );
    case "expired":
      return { status: "expired", payment, error: toOpError("session_expired", messages) };
    // A closed payment has nothing to continue: it answers with its result, as a repeated confirm does.
    case "completed":
      return toConfirmResult(payment, undefined, messages, lastCategory);
  }
}
