// 3DS (doc 11 §5): the method step, authentication, the challenge or the authorize page, and the hidden iframe flow.
import type { MethodIndicator } from "../../api/readers/three-ds.js";
import { checkBackendUrl, originOf } from "../../lib/url-policy.js";
import { markSensitive } from "../../lib/brand.js";
import type { NextActionPresenter, NextActionView } from "../../ports/next-action-presenter.js";
import { safe } from "../../telemetry/safe-string.js";
import { ABORTED, CAPPED, cancelledOrAborted, type Runtime, runFrameStep } from "./abort.js";
import { failure, logCompleted, unknownOutcome } from "./outcome.js";
import { pollByRetrieve, type PollTarget } from "./poll.js";
import { present } from "./present-view.js";
import { followMessage } from "./redirect.js";
import { reconcileAfterDismissal, reconcileAfterFailedCall } from "./reconcile.js";
import { type MethodPlan, type NextActionPlan, planIdentity } from "./resolve.js";
import type { NextActionOutcome } from "./run-next-actions.js";

// EMV 3DS: a method step that has not answered by now counts as not completed ('N').
const THREE_DS_METHOD_TIMEOUT_MS = 10_000;
// The hidden authorize page posts its message right after it loads; without one, the retrieve poll decides.
const AUTHORIZE_MESSAGE_TIMEOUT_MS = 10_000;
// The customer is busy with a challenge: the confirm deadline is paused, this cap bounds the pause.
const PRESENT_INACTIVITY_CAP_MS = 600_000;

// The authentication under way: what its outcome is polled and logged as, and when it started.
interface Authentication {
  readonly target: PollTarget;
  readonly startedAt: number;
}

export async function runThreeDs(
  runtime: Runtime,
  plan: Extract<NextActionPlan, { kind: "three_ds" }>,
): Promise<NextActionOutcome> {
  const { context, clock, logger } = runtime;
  const startedAt = clock.now();
  const type = safe("three_ds_invoke");
  const target: PollTarget = { kind: "3ds", identity: planIdentity(plan), type };
  warnIfAuthenticationOriginDiffers(runtime, plan.authenticationUrl);

  const indicator = await runMethodStep(runtime, plan.method);
  if (typeof indicator !== "string") return indicator;

  // SECURITY: E6 goes to the fixed gateway endpoint, never to `plan.authenticationUrl`, so no credential reaches a payload URL.
  const authenticated = await runtime.abortable(
    context.gateway.authenticate3ds({ methodIndicator: indicator }, { signal: runtime.signal }),
  );
  if (authenticated === ABORTED) return runtime.abortFailure();
  if (!authenticated.ok) {
    logCompleted(runtime, type, "authentication_error", startedAt);
    return reconcileAfterFailedCall(runtime, authenticated.error);
  }
  const { transStatus, challenge } = authenticated.value;
  const isChallenge = transStatus === "C";
  logger.log("three_ds.authentication.completed", {
    trans_status: safe(transStatus),
    challenged: isChallenge,
  });

  if (isChallenge) {
    if (challenge === undefined) return malformed(runtime, "three_ds_challenge");
    return startChallenge(runtime, plan, challenge, { target, startedAt });
  }

  // Frictionless and every other status, decoupled ('D') included: the backend decides on authorize (doc 11 §5).
  if (plan.authorizeUrl === undefined) return malformed(runtime, "three_ds_authorize_url");
  return runAuthorize(runtime, plan.authorizeUrl, target, startedAt);
}

// The backend builds this URL from its own base URL, which can differ from ours (proxies): signal only.
function warnIfAuthenticationOriginDiffers(runtime: Runtime, authenticationUrl: string): void {
  const { apiOrigin } = runtime.context;
  if (apiOrigin !== undefined && originOf(authenticationUrl) !== apiOrigin) {
    runtime.logger.log(
      "security.url_rejected",
      { context: safe("three_ds"), reason: safe("authentication_url_origin") },
      "WARN",
    );
  }
}

// Validates the ACS URL and shows the challenge.
function startChallenge(
  runtime: Runtime,
  plan: Extract<NextActionPlan, { kind: "three_ds" }>,
  challenge: { readonly acsUrl: string; readonly fieldName: string; readonly request: string },
  authentication: Authentication,
): Promise<NextActionOutcome> | NextActionOutcome {
  const { context, logger } = runtime;
  const acs = checkBackendUrl(challenge.acsUrl, context.urlPolicy);
  if (!acs.ok) {
    logger.log("security.url_rejected", {
      context: safe("three_ds"),
      reason: safe(acs.reason),
    });
    return failure("failed", "next_action_unsupported");
  }
  if (context.presenter === undefined) return failure("failed", "next_action_unsupported");
  const view: NextActionView = {
    type: "three_ds_challenge",
    request: {
      url: acs.url.href,
      fieldName: challenge.fieldName,
      value: markSensitive(challenge.request),
    },
    messageOrigins: messageOrigins(runtime, plan.authorizeUrl),
  };
  return runChallenge(runtime, view, context.presenter, authentication);
}

async function runChallenge(
  runtime: Runtime,
  view: NextActionView,
  presenter: NextActionPresenter,
  { target, startedAt }: Authentication,
): Promise<NextActionOutcome> {
  const { clock, logger } = runtime;
  logger.log("next_action.presented", {
    "openpurchase.next_action.type": target.type,
    presenter: "overlay",
  });
  const presented = await present(runtime, view, presenter, PRESENT_INACTIVITY_CAP_MS);
  if (presented === ABORTED) {
    logCompleted(runtime, target.type, "aborted", startedAt);
    return runtime.abortFailure();
  }
  if (presented === CAPPED) {
    logCompleted(runtime, target.type, "inactivity_cap", startedAt);
    return unknownOutcome();
  }
  if (presented.type === "dismissed") {
    logCompleted(runtime, target.type, "dismissed", startedAt);
    return reconcileAfterDismissal(runtime);
  }
  logger.log("three_ds.challenge.completed", { duration_ms: clock.now() - startedAt });
  logCompleted(runtime, target.type, "challenge_completed", startedAt);
  return followMessage(runtime, presented.message, target);
}

async function runAuthorize(
  runtime: Runtime,
  url: string,
  target: PollTarget,
  startedAt: number,
): Promise<NextActionOutcome> {
  const { context, signal } = runtime;
  const result = await runFrameStep(runtime, () =>
    context.host.runAuthorize(
      { url, messageOrigins: messageOrigins(runtime, url) },
      { timeoutMs: AUTHORIZE_MESSAGE_TIMEOUT_MS, signal },
    ),
  );
  if (result === ABORTED || result.kind === "aborted") {
    logCompleted(runtime, target.type, "aborted", startedAt);
    return cancelledOrAborted(runtime);
  }
  logCompleted(runtime, target.type, result.kind, startedAt);
  // No message: the backend still has the authorize result, so the retrieve poll finds it.
  return result.kind === "message"
    ? followMessage(runtime, result.message, target)
    : pollByRetrieve(runtime, target);
}

// A frame that failed or timed out is a method that did not complete; the flow continues.
const methodIndicatorFor = (kind: string): MethodIndicator => (kind === "completed" ? "Y" : "N");

// The 3DS method step, or the indicator that tells the backend it did not happen. Shared by 3DS and hidden_iframe.
async function runMethodStep(
  runtime: Runtime,
  method: MethodPlan | undefined,
): Promise<MethodIndicator | NextActionOutcome> {
  const { context, signal, clock, logger } = runtime;
  const startedAt = clock.now();
  if (method === undefined) {
    logger.log("three_ds.method.completed", {
      indicator: "U",
      duration_ms: clock.now() - startedAt,
    });
    return "U";
  }
  const result = await runFrameStep(runtime, () =>
    context.host.runThreeDsMethod(
      {
        url: method.url,
        fieldName: method.fieldName,
        value: method.value,
        completion: method.completion,
      },
      { timeoutMs: THREE_DS_METHOD_TIMEOUT_MS, signal },
    ),
  );
  if (result === ABORTED || result.kind === "aborted") return cancelledOrAborted(runtime);
  const indicator = methodIndicatorFor(result.kind);
  logger.log("three_ds.method.completed", { indicator, duration_ms: clock.now() - startedAt });
  return indicator;
}

export async function runHiddenIframe(
  runtime: Runtime,
  plan: Extract<NextActionPlan, { kind: "hidden_iframe" }>,
): Promise<NextActionOutcome> {
  const startedAt = runtime.clock.now();
  const type = safe("invoke_hidden_iframe");
  const indicator = await runMethodStep(runtime, plan.method);
  if (typeof indicator !== "string") return indicator;

  const completed = await runtime.abortable(
    runtime.context.gateway.completeAuthorize(
      { methodIndicator: indicator },
      { signal: runtime.signal },
    ),
  );
  if (completed === ABORTED) return runtime.abortFailure();
  if (!completed.ok) {
    logCompleted(runtime, type, "complete_authorize_error", startedAt);
    return reconcileAfterFailedCall(runtime, completed.error);
  }
  logCompleted(runtime, type, "completed", startedAt);
  // The response may bring the next action (a 3DS challenge); the hop loop continues with it.
  return { kind: "update", update: completed.value };
}

// The origins a backend result page may post from: the API's, and the authorize page's own (it can be hosted elsewhere).
function messageOrigins(runtime: Runtime, authorizeUrl: string | undefined): readonly string[] {
  const origins = [runtime.context.apiOrigin, authorizeUrl && originOf(authorizeUrl)];
  return origins.filter(
    (origin, index): origin is string => origin !== undefined && origins.indexOf(origin) === index,
  );
}

function malformed(runtime: Runtime, path: string): NextActionOutcome {
  runtime.logger.log(
    "contract.schema_mismatch",
    { endpoint: safe("threeDsAuthentication"), path: safe(path) },
    "ERROR",
  );
  return failure("failed", "api_unexpected_response");
}
