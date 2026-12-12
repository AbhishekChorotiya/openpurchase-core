// Hop loop for payments that need the customer: resolve, navigate, collect device data or authenticate (3DS), poll, repeat (doc 11 §2, §5).
import {
  type ApiFailure,
  type MethodIndicator,
  type PaymentsGateway,
  type PaymentUpdate,
} from "../../api/index.js";
import { classifyPaymentStatus } from "../../domain/index.js";
import type { OpErrorCode } from "../../errors/index.js";
import {
  type Backoff,
  checkBackendUrl,
  markSensitive,
  originOf,
  type PausableDeadline,
  redirectModeHref,
  retry,
  type UrlPolicyOptions,
} from "../../lib/index.js";
import type {
  BackendMessage,
  ClockPort,
  NavigationReason,
  NextActionHost,
  NextActionPresenter,
  NextActionView,
  PresenterOutcome,
} from "../../ports/index.js";
import { type Logger, safe } from "../../telemetry/index.js";
import { isOutcomeOpen } from "../outcome-open.js";
import {
  type MethodPlan,
  type NextActionPlan,
  planIdentity,
  resolveNextAction,
} from "./resolve.js";

const MAX_NEXT_ACTION_HOPS = 5;
// If the page is still alive this long after an accepted navigation, the navigation did not happen.
const NAVIGATION_FALLBACK_MS = 30_000;
// After device data collection the backend needs a moment: 1 s x 1.5, 8 attempts, the last one force-synced.
const RETRIEVE_POLL_BACKOFF: Backoff = { initialMs: 1000, factor: 1.5, maxAttempts: 8 };
// EMV 3DS: a method step that has not answered by now counts as not completed ('N').
const THREE_DS_METHOD_TIMEOUT_MS = 10_000;
// The hidden authorize page posts its message right after it loads; without one, the retrieve poll decides.
const AUTHORIZE_MESSAGE_TIMEOUT_MS = 10_000;
// The customer is busy with a challenge: the confirm deadline is paused, this cap bounds the pause.
const PRESENT_INACTIVITY_CAP_MS = 600_000;
// A redirect page in a frame that has sent no message by now: reconcile with the backend.
const FRAME_REDIRECT_NO_MESSAGE_MS = 60_000;
// The backend's poll parameters are clamped: a hostile or buggy page must not make the SDK hammer it.
const POLL_DELAY_MIN_SECS = 1;
const POLL_DELAY_MAX_SECS = 10;
const POLL_FREQUENCY_MAX = 60;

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
  readonly deadline: Pick<PausableDeadline, "pause" | "resume">;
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

const ABORTED = Symbol("aborted");
const CAPPED = Symbol("capped");
// Thrown inside `retry` while the payment still waits on the same next action.
const POLL_OPEN = new Error("Payment is still waiting for the same next action");
const POLL_ABORTED = new Error("Polling was aborted");

const failure = (status: "failed" | "unknown", code: OpErrorCode): NextActionOutcome => ({
  kind: "failure",
  status,
  code,
});

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

// What a poll is for, and which next action it must see disappear before it counts as progress.
interface PollTarget {
  readonly kind: "ddc" | "3ds" | "iframe_redirect";
  readonly identity: string | undefined;
  readonly type: ReturnType<typeof safe>;
}

export async function runNextActions(
  context: NextActionContext,
  first: PaymentUpdate,
): Promise<NextActionOutcome> {
  const { logger, signal, clock } = context;
  // E6 and E7 are not idempotent: the same authentication or method step never runs twice in one confirm.
  const seenInvocations = new Set<string>();

  let update = first;
  for (let hops = 0; ; hops++) {
    if (classifyPaymentStatus(update.status) !== "action_required") {
      return { kind: "update", update };
    }
    if (signal.aborted) return abortFailure();
    if (hops >= MAX_NEXT_ACTION_HOPS) return failure("failed", "next_action_loop_exceeded");

    const plan = resolve(update);
    if (update.nextAction !== undefined) {
      const type = safe(update.nextAction.type);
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
    const outcome = await runPlan(plan);
    if (outcome.kind !== "update") return outcome;
    update = outcome.update;
  }

  function resolve(payment: PaymentUpdate): NextActionPlan {
    return resolveNextAction(payment.nextAction, context.urlPolicy, {
      isIframeRedirectionEnabled: payment.isIframeRedirectionEnabled === true,
    });
  }

  async function runPlan(plan: NextActionPlan): Promise<NextActionOutcome> {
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
          return runFrameRedirect(plan.url, context.presenter);
        }
        logger.log("next_action.presented", {
          "openpurchase.next_action.type": safe("redirect_to_url"),
          presenter: "navigation",
        });
        return navigate(plan.url, "redirect_to_url", safe("redirect_to_url"));
      }
      case "ddc": {
        return runDdc(plan);
      }
      case "three_ds": {
        return runThreeDs(plan);
      }
      case "hidden_iframe": {
        return runHiddenIframe(plan);
      }
    }
  }

  // An accepted navigation never settles on its own: the page is about to unload.
  async function navigate(
    url: string,
    reason: NavigationReason,
    type: ReturnType<typeof safe>,
  ): Promise<NextActionOutcome> {
    const startedAt = clock.now();
    // SECURITY: the reason only; the URL can carry the payment_intent_client_secret.
    logger.log("navigation.redirect", { reason: safe(reason) });
    logger.flush({ isUnloading: true });
    const isAccepted = await requestNavigation(url, reason);
    if (isAccepted === ABORTED) return abortFailure();
    if (!isAccepted) {
      logCompleted(type, "refused", startedAt);
      return failure("failed", "next_action_unsupported");
    }
    await waitUnlessAborted(NAVIGATION_FALLBACK_MS);
    if (signal.aborted) return abortFailure();
    // Still here: the navigation was cancelled or the page came back from the back/forward cache.
    logCompleted(type, "navigation_stalled", startedAt);
    return failure("unknown", "payment_outcome_unknown");
  }

  async function requestNavigation(
    url: string,
    reason: NavigationReason,
  ): Promise<boolean | typeof ABORTED> {
    try {
      const response = await abortable(context.host.navigate(url, reason));
      return response === ABORTED ? ABORTED : response.accepted;
    } catch {
      return false;
    }
  }

  async function runDdc(
    plan: Extract<NextActionPlan, { kind: "ddc" }>,
  ): Promise<NextActionOutcome> {
    const startedAt = clock.now();
    const type = safe("invoke_ddc");
    const result = await runHost(plan);

    if (result === ABORTED || result.kind === "aborted") {
      logCompleted(type, "aborted", startedAt);
      // An `aborted` the host reports without the signal firing is the customer's cancellation.
      return signal.aborted ? abortFailure() : failure("failed", "authentication_cancelled");
    }
    if (result.kind === "message" && result.redirectMode === "required") {
      const href = redirectModeHref(result.url, context.returnUrl);
      // navigate() logs the completion: refused or stalled. An accepted one unloads the page.
      if (href !== undefined) return navigate(href, "ddc_redirect", type);
      logger.log("security.url_rejected", {
        context: safe("ddc"),
        reason: safe("redirect_mode_url"),
      });
    }
    logCompleted(type, result.kind, startedAt);
    return pollByRetrieve({ kind: "ddc", identity: planIdentity(plan), type });
  }

  async function runHost(plan: Extract<NextActionPlan, { kind: "ddc" }>) {
    try {
      return await abortable(context.host.runDdc(plan.url, { timeoutMs: plan.timeoutMs, signal }));
    } catch {
      return { kind: "frame_error" } as const;
    }
  }

  // --- 3DS (doc 11 §5) ---

  async function runThreeDs(
    plan: Extract<NextActionPlan, { kind: "three_ds" }>,
  ): Promise<NextActionOutcome> {
    const startedAt = clock.now();
    const type = safe("three_ds_invoke");
    const target: PollTarget = { kind: "3ds", identity: planIdentity(plan), type };
    // The backend builds this URL from its own base URL, which can differ from ours (proxies): signal only.
    if (context.apiOrigin !== undefined && originOf(plan.authenticationUrl) !== context.apiOrigin) {
      logger.log(
        "security.url_rejected",
        { context: safe("three_ds"), reason: safe("authentication_url_origin") },
        "WARN",
      );
    }

    const indicator = await runMethodStep(plan.method);
    if (typeof indicator !== "string") return indicator;

    // SECURITY: E6 goes to the fixed gateway endpoint, never to `plan.authenticationUrl`, so no credential reaches a payload URL.
    const authenticated = await abortable(
      context.gateway.authenticate3ds({ methodIndicator: indicator }),
    );
    if (authenticated === ABORTED) return abortFailure();
    if (!authenticated.ok) {
      logCompleted(type, "authentication_error", startedAt);
      return reconcileAfterFailedCall(authenticated.error);
    }
    const { transStatus, challenge } = authenticated.value;
    const isChallenge = transStatus === "C";
    logger.log("three_ds.authentication.completed", {
      trans_status: safe(transStatus),
      challenged: isChallenge,
    });

    if (isChallenge) {
      if (challenge === undefined) return malformed("three_ds_challenge");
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
        messageOrigins: messageOrigins(plan.authorizeUrl),
      };
      return runChallenge(view, context.presenter, target, startedAt);
    }

    // Frictionless and every other status, decoupled ('D') included: the backend decides on authorize (doc 11 §5).
    if (plan.authorizeUrl === undefined) return malformed("three_ds_authorize_url");
    return runAuthorize(plan.authorizeUrl, target, startedAt);
  }

  async function runChallenge(
    view: NextActionView,
    presenter: NextActionPresenter,
    target: PollTarget,
    startedAt: number,
  ): Promise<NextActionOutcome> {
    logger.log("next_action.presented", {
      "openpurchase.next_action.type": target.type,
      presenter: "overlay",
    });
    const presented = await present(view, presenter, PRESENT_INACTIVITY_CAP_MS);
    if (presented === ABORTED) {
      logCompleted(target.type, "aborted", startedAt);
      return abortFailure();
    }
    if (presented === CAPPED) {
      logCompleted(target.type, "inactivity_cap", startedAt);
      return failure("unknown", "payment_outcome_unknown");
    }
    if (presented.type === "dismissed") {
      logCompleted(target.type, "dismissed", startedAt);
      return reconcileAfterDismissal();
    }
    logger.log("three_ds.challenge.completed", { duration_ms: clock.now() - startedAt });
    logCompleted(target.type, "challenge_completed", startedAt);
    return followMessage(presented.message, target);
  }

  async function runAuthorize(
    url: string,
    target: PollTarget,
    startedAt: number,
  ): Promise<NextActionOutcome> {
    let result;
    try {
      result = await abortable(
        context.host.runAuthorize(
          { url, messageOrigins: messageOrigins(url) },
          { timeoutMs: AUTHORIZE_MESSAGE_TIMEOUT_MS, signal },
        ),
      );
    } catch {
      result = { kind: "frame_error" } as const;
    }
    if (result === ABORTED || result.kind === "aborted") {
      logCompleted(target.type, "aborted", startedAt);
      return signal.aborted ? abortFailure() : failure("failed", "authentication_cancelled");
    }
    logCompleted(target.type, result.kind, startedAt);
    // No message: the backend still has the authorize result, so the retrieve poll finds it.
    return result.kind === "message"
      ? followMessage(result.message, target)
      : pollByRetrieve(target);
  }

  // The 3DS method step, or the indicator that tells the backend it did not happen. Shared by 3DS and hidden_iframe.
  async function runMethodStep(
    method: MethodPlan | undefined,
  ): Promise<MethodIndicator | NextActionOutcome> {
    const startedAt = clock.now();
    let indicator: MethodIndicator = "U";
    if (method !== undefined) {
      let result;
      try {
        result = await abortable(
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
      } catch {
        result = { kind: "frame_error" } as const;
      }
      if (result === ABORTED || result.kind === "aborted") {
        return signal.aborted ? abortFailure() : failure("failed", "authentication_cancelled");
      }
      // A frame that failed or timed out is a method that did not complete; the flow continues.
      indicator = result.kind === "completed" ? "Y" : "N";
    }
    logger.log("three_ds.method.completed", { indicator, duration_ms: clock.now() - startedAt });
    return indicator;
  }

  async function runHiddenIframe(
    plan: Extract<NextActionPlan, { kind: "hidden_iframe" }>,
  ): Promise<NextActionOutcome> {
    const startedAt = clock.now();
    const type = safe("invoke_hidden_iframe");
    const indicator = await runMethodStep(plan.method);
    if (typeof indicator !== "string") return indicator;

    const completed = await abortable(
      context.gateway.completeAuthorize({ methodIndicator: indicator }),
    );
    if (completed === ABORTED) return abortFailure();
    if (!completed.ok) {
      logCompleted(type, "complete_authorize_error", startedAt);
      return reconcileAfterFailedCall(completed.error);
    }
    logCompleted(type, "completed", startedAt);
    // The response may bring the next action (a 3DS challenge); the hop loop continues with it.
    return { kind: "update", update: completed.value };
  }

  // --- Frame redirect ---

  async function runFrameRedirect(
    url: string,
    presenter: NextActionPresenter,
  ): Promise<NextActionOutcome> {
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
      logCompleted(type, "aborted", startedAt);
      return abortFailure();
    }
    if (presented === CAPPED) {
      logCompleted(type, "no_message", startedAt);
      return pollByRetrieve(target);
    }
    if (presented.type === "dismissed") {
      logCompleted(type, "dismissed", startedAt);
      return reconcileAfterDismissal();
    }
    logCompleted(type, "message", startedAt);
    return followMessage(presented.message, target);
  }

  // --- Presenting ---

  // Shows a view and waits for the customer. The confirm deadline is paused meanwhile; `capMs` bounds the wait.
  async function present(
    view: NextActionView,
    presenter: NextActionPresenter,
    capMs: number,
  ): Promise<PresenterOutcome | typeof ABORTED | typeof CAPPED> {
    if (signal.aborted) return ABORTED;
    const local = new AbortController();
    const state = { isCapped: false };
    const onAbort = (): void => {
      local.abort(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const capTimer = clock.setTimeout(() => {
      state.isCapped = true;
      local.abort();
    }, capMs);
    context.deadline.pause();
    logger.log("overlay.shown", { view_type: view.type });
    try {
      const outcome = await new Promise<PresenterOutcome | typeof ABORTED>((resolve) => {
        local.signal.addEventListener("abort", () => {
          resolve(ABORTED);
        });
        // A presenter that could not show the view reports a dismissal instead of throwing.
        presenter.present(view, { signal: local.signal }).then(resolve, () => {
          resolve({ type: "dismissed", reason: "close" });
        });
      });
      if (outcome === ABORTED) return state.isCapped ? CAPPED : ABORTED;
      if (outcome.type === "dismissed") logger.log("overlay.dismissed", { reason: outcome.reason });
      return outcome;
    } finally {
      clock.clearTimeout(capTimer);
      signal.removeEventListener("abort", onAbort);
      context.deadline.resume();
    }
  }

  // The origins a backend result page may post from: the API's, and the authorize page's own (it can be hosted elsewhere).
  function messageOrigins(authorizeUrl: string | undefined): readonly string[] {
    const origins = [context.apiOrigin, authorizeUrl && originOf(authorizeUrl)];
    return origins.filter(
      (origin, index): origin is string =>
        origin !== undefined && origins.indexOf(origin) === index,
    );
  }

  // --- Following a backend message, polling, reconciling ---

  async function followMessage(
    message: BackendMessage,
    target: PollTarget,
  ): Promise<NextActionOutcome> {
    switch (message.kind) {
      case "poll_status": {
        return pollById(message, target);
      }
      case "redirect": {
        if (message.redirectMode === "required") {
          const href = redirectModeHref(message.url, context.returnUrl);
          if (href !== undefined) return navigate(href, "frame_redirect", target.type);
          logger.log("security.url_rejected", {
            context: safe(target.kind),
            reason: safe("redirect_mode_url"),
          });
        }
        return pollByRetrieve(target);
      }
      case "openurl_if_required": {
        return pollByRetrieve(target);
      }
    }
  }

  // E8: ask the backend's poll endpoint until it says completed, then let the payment decide.
  async function pollById(
    message: Extract<BackendMessage, { kind: "poll_status" }>,
    target: PollTarget,
  ): Promise<NextActionOutcome> {
    const delayMs = clamp(message.delaySecs, POLL_DELAY_MIN_SECS, POLL_DELAY_MAX_SECS) * 1000;
    const attempts = clamp(Math.trunc(message.frequency), 1, POLL_FREQUENCY_MAX);
    const logPoll = (made: number, outcome: string): void => {
      logger.log("poll.completed", {
        kind: safe(target.kind),
        attempts: made,
        outcome: safe(outcome),
      });
    };
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const polled = await abortable(context.gateway.pollStatus({ pollId: message.pollId }));
      if (polled === ABORTED) {
        logPoll(attempt, "aborted");
        return abortFailure();
      }
      if (!polled.ok) {
        // The API client already retried; only an open outcome keeps polling.
        if (!isOutcomeOpen(polled.error)) {
          logPoll(attempt, "error");
          return { kind: "api_failure", failure: polled.error };
        }
      } else if (polled.value !== "pending") {
        logPoll(attempt, polled.value);
        return retrieveAfterPoll(target);
      }
      if (attempt < attempts) {
        await waitUnlessAborted(delayMs);
        if (signal.aborted) {
          logPoll(attempt, "aborted");
          return abortFailure();
        }
      }
    }
    logPoll(attempts, "exhausted");
    return retrieveAfterPoll(target);
  }

  // One force-synced retrieve after the poll says the backend is done (or gave up): the payment is the truth.
  async function retrieveAfterPoll(target: PollTarget): Promise<NextActionOutcome> {
    const response = await abortable(context.gateway.retrievePayment({ forceSync: true }));
    if (response === ABORTED) return abortFailure();
    if (!response.ok) {
      return response.error.kind === "integration"
        ? { kind: "api_failure", failure: response.error }
        : failure("unknown", "payment_outcome_unknown");
    }
    // Still the same action: the backend has not moved, and running it again would repeat a non-idempotent call.
    if (isSameAction(response.value, target.identity)) {
      return failure("unknown", "payment_outcome_unknown");
    }
    return { kind: "update", update: response.value };
  }

  // Customer closed the view: the payment may have moved on anyway, so ask first (doc 11 §5).
  async function reconcileAfterDismissal(): Promise<NextActionOutcome> {
    const response = await abortable(context.gateway.retrievePayment({ forceSync: true }));
    if (response === ABORTED) return abortFailure();
    if (!response.ok) {
      return response.error.kind === "integration"
        ? { kind: "api_failure", failure: response.error }
        : failure("unknown", "payment_outcome_unknown");
    }
    return classifyPaymentStatus(response.value.status) === "action_required"
      ? failure("failed", "authentication_cancelled")
      : { kind: "update", update: response.value };
  }

  // A non-idempotent call (E6, E7) whose answer was lost or refused: never resend, retrieve instead.
  async function reconcileAfterFailedCall(callFailure: ApiFailure): Promise<NextActionOutcome> {
    if (callFailure.kind === "integration") return { kind: "api_failure", failure: callFailure };
    const response = await abortable(context.gateway.retrievePayment({ forceSync: true }));
    if (response === ABORTED) return abortFailure();
    if (!response.ok) {
      return response.error.kind === "integration"
        ? { kind: "api_failure", failure: response.error }
        : failure("unknown", "payment_outcome_unknown");
    }
    return classifyPaymentStatus(response.value.status) === "action_required"
      ? failure("failed", "authentication_failed")
      : { kind: "update", update: response.value };
  }

  async function pollByRetrieve(target: PollTarget): Promise<NextActionOutcome> {
    let attempts = 0;
    const logPoll = (outcome: string): void => {
      logger.log("poll.completed", {
        kind: safe(target.kind),
        attempts,
        outcome: safe(outcome),
      });
    };
    try {
      const polled = await retry(
        async (attempt) => {
          attempts = attempt + 1;
          const isLast = attempt + 1 >= RETRIEVE_POLL_BACKOFF.maxAttempts;
          const response = await abortable(context.gateway.retrievePayment({ forceSync: isLast }));
          if (response === ABORTED) throw POLL_ABORTED;
          if (!response.ok) {
            if (isOutcomeOpen(response.error)) throw POLL_OPEN;
            return response;
          }
          // The same action again is no progress, and must not run twice.
          if (isSameAction(response.value, target.identity)) throw POLL_OPEN;
          return response;
        },
        {
          clock,
          signal,
          backoff: RETRIEVE_POLL_BACKOFF,
          shouldRetry: (error) => error === POLL_OPEN,
        },
      );
      logPoll(polled.ok ? "progressed" : "error");
      return polled.ok
        ? { kind: "update", update: polled.value }
        : { kind: "api_failure", failure: polled.error };
    } catch (error) {
      if (signal.aborted || error === POLL_ABORTED) {
        logPoll("aborted");
        return abortFailure();
      }
      if (error !== POLL_OPEN) throw error;
      logPoll("exhausted");
      return failure("unknown", "payment_outcome_unknown");
    }
  }

  function isSameAction(candidate: PaymentUpdate, identity: string | undefined): boolean {
    if (identity === undefined) return false;
    if (classifyPaymentStatus(candidate.status) !== "action_required") return false;
    return planIdentity(resolve(candidate)) === identity;
  }

  function malformed(path: string): NextActionOutcome {
    logger.log(
      "contract.schema_mismatch",
      { endpoint: safe("threeDsAuthentication"), path: safe(path) },
      "ERROR",
    );
    return failure("failed", "api_unexpected_response");
  }

  function logCompleted(type: ReturnType<typeof safe>, outcome: string, startedAt: number): void {
    logger.log("next_action.completed", {
      "openpurchase.next_action.type": type,
      outcome: safe(outcome),
      duration_ms: clock.now() - startedAt,
    });
  }

  // Destroyed: the customer's flow was cancelled. Deadline: the outcome is simply not known.
  function abortFailure(): NextActionOutcome {
    return context.engineSignal.aborted
      ? failure("failed", "authentication_cancelled")
      : failure("unknown", "payment_outcome_unknown");
  }

  function abortable<T>(promise: Promise<T>): Promise<T | typeof ABORTED> {
    if (signal.aborted) return Promise.resolve(ABORTED);
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        resolve(ABORTED);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  function waitUnlessAborted(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = (): void => {
        clock.clearTimeout(handle);
        resolve();
      };
      const handle = clock.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}
