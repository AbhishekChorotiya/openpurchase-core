// Navigating away, collecting device data (DDC), showing a redirect page in a frame, and following what a backend page reports.
import { redirectModeHref } from "../../lib/url-policy.js";
import type { BackendMessage, NextActionPresenter } from "../../ports/next-action-presenter.js";
import type { NavigationReason } from "../../ports/next-action-host.js";
import { safe } from "../../telemetry/safe-string.js";
import { ABORTED, CAPPED, cancelledOrAborted, type Runtime, runFrameStep } from "./abort.js";
import { failure, logCompleted, unknownOutcome } from "./outcome.js";
import { pollById, pollByRetrieve, type PollTarget } from "./poll.js";
import { present } from "./present-view.js";
import { reconcileAfterDismissal } from "./reconcile.js";
import { type NextActionPlan, planIdentity } from "./resolve.js";
import type { NextActionOutcome } from "./run-next-actions.js";

// If the page is still alive this long after an accepted navigation, the navigation did not happen.
const NAVIGATION_FALLBACK_MS = 30_000;
// A redirect page in a frame that has sent no message by now: reconcile with the backend.
const FRAME_REDIRECT_NO_MESSAGE_MS = 60_000;

// An accepted navigation never settles on its own: the page is about to unload.
export async function navigate(
  runtime: Runtime,
  url: string,
  reason: NavigationReason,
  type: ReturnType<typeof safe>,
): Promise<NextActionOutcome> {
  const { signal, clock, logger } = runtime;
  const startedAt = clock.now();
  // SECURITY: the reason only; the URL can carry the payment_intent_client_secret.
  logger.log("navigation.redirect", { reason: safe(reason) });
  logger.flush({ isUnloading: true });
  const isAccepted = await requestNavigation(runtime, url, reason);
  if (isAccepted === ABORTED) return runtime.abortFailure();
  if (!isAccepted) {
    logCompleted(runtime, type, "refused", startedAt);
    return failure("failed", "next_action_unsupported");
  }
  await runtime.waitUnlessAborted(NAVIGATION_FALLBACK_MS);
  if (signal.aborted) return runtime.abortFailure();
  // Still here: the navigation was cancelled or the page came back from the back/forward cache.
  logCompleted(runtime, type, "navigation_stalled", startedAt);
  return unknownOutcome();
}

async function requestNavigation(
  runtime: Runtime,
  url: string,
  reason: NavigationReason,
): Promise<boolean | typeof ABORTED> {
  try {
    const response = await runtime.abortable(runtime.context.host.navigate(url, reason));
    return response === ABORTED ? ABORTED : response.accepted;
  } catch {
    return false;
  }
}

export async function runDdc(
  runtime: Runtime,
  plan: Extract<NextActionPlan, { kind: "ddc" }>,
): Promise<NextActionOutcome> {
  const { context, signal, clock, logger } = runtime;
  const startedAt = clock.now();
  const type = safe("invoke_ddc");
  const result = await runFrameStep(runtime, () =>
    context.host.runDdc(plan.url, { timeoutMs: plan.timeoutMs, signal }),
  );

  if (result === ABORTED || result.kind === "aborted") {
    logCompleted(runtime, type, "aborted", startedAt);
    return cancelledOrAborted(runtime);
  }
  if (result.kind === "message" && result.redirectMode === "required") {
    const href = redirectModeHref(result.url, context.returnUrl);
    // navigate() logs the completion: refused or stalled. An accepted one unloads the page.
    if (href !== undefined) return navigate(runtime, href, "ddc_redirect", type);
    logger.log("security.url_rejected", {
      context: safe("ddc"),
      reason: safe("redirect_mode_url"),
    });
  }
  logCompleted(runtime, type, result.kind, startedAt);
  return pollByRetrieve(runtime, { kind: "ddc", identity: planIdentity(plan), type });
}

export async function runFrameRedirect(
  runtime: Runtime,
  url: string,
  presenter: NextActionPresenter,
): Promise<NextActionOutcome> {
  const { context, clock, logger } = runtime;
  const startedAt = clock.now();
  const type = safe("redirect_to_url");
  const target: PollTarget = {
    kind: "iframe_redirect",
    identity: planIdentity({ kind: "navigate", url, target: "frame" }),
    type,
  };
  logger.log("next_action.presented", {
    "openpurchase.next_action.type": type,
    presenter: "overlay",
  });
  const presented = await present(
    runtime,
    {
      type: "redirect",
      url,
      target: "frame",
      messageOrigins: context.apiOrigin === undefined ? [] : [context.apiOrigin],
    },
    presenter,
    FRAME_REDIRECT_NO_MESSAGE_MS,
  );
  if (presented === ABORTED) {
    logCompleted(runtime, type, "aborted", startedAt);
    return runtime.abortFailure();
  }
  if (presented === CAPPED) {
    logCompleted(runtime, type, "no_message", startedAt);
    return pollByRetrieve(runtime, target);
  }
  if (presented.type === "dismissed") {
    logCompleted(runtime, type, "dismissed", startedAt);
    return reconcileAfterDismissal(runtime);
  }
  logCompleted(runtime, type, "message", startedAt);
  return followMessage(runtime, presented.message, target);
}

export async function followMessage(
  runtime: Runtime,
  message: BackendMessage,
  target: PollTarget,
): Promise<NextActionOutcome> {
  switch (message.kind) {
    case "poll_status": {
      return pollById(runtime, message, target);
    }
    case "redirect": {
      if (message.redirectMode === "required") {
        const href = redirectModeHref(message.url, runtime.context.returnUrl);
        if (href !== undefined) return navigate(runtime, href, "frame_redirect", target.type);
        runtime.logger.log("security.url_rejected", {
          context: safe(target.kind),
          reason: safe("redirect_mode_url"),
        });
      }
      return pollByRetrieve(runtime, target);
    }
    case "openurl_if_required": {
      return pollByRetrieve(runtime, target);
    }
  }
}
