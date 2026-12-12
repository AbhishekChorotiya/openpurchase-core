// Hop loop for payments that need the customer: resolve, navigate or collect device data, poll, repeat (doc 11 §2).
import type { ApiFailure, PaymentsGateway, PaymentUpdate } from "../../api/index.js";
import { classifyPaymentStatus } from "../../domain/index.js";
import type { OpErrorCode } from "../../errors/index.js";
import { type Backoff, redirectModeHref, retry, type UrlPolicyOptions } from "../../lib/index.js";
import type { ClockPort, NavigationReason, NextActionHost } from "../../ports/index.js";
import { type Logger, safe } from "../../telemetry/index.js";
import { isOutcomeOpen } from "../outcome-open.js";
import { type NextActionPlan, resolveNextAction } from "./resolve.js";

const MAX_NEXT_ACTION_HOPS = 5;
// If the page is still alive this long after an accepted navigation, the navigation did not happen.
const NAVIGATION_FALLBACK_MS = 30_000;
// After device data collection the backend needs a moment: 1 s x 1.5, 8 attempts, the last one force-synced.
const DDC_POLL_BACKOFF: Backoff = { initialMs: 1000, factor: 1.5, maxAttempts: 8 };

export interface NextActionContext {
  readonly gateway: PaymentsGateway;
  readonly host: NextActionHost;
  readonly clock: ClockPort;
  readonly logger: Logger;
  // Aborts on destroy() or on the overall confirm deadline.
  readonly signal: AbortSignal;
  // Aborts on destroy() only; tells the two causes of `signal` apart.
  readonly engineSignal: AbortSignal;
  readonly urlPolicy: UrlPolicyOptions;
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
// Thrown inside `retry` while the payment still waits on the same device data collection.
const POLL_OPEN = new Error("Payment is still waiting for the same next action");
const POLL_ABORTED = new Error("Polling was aborted");

const failure = (status: "failed" | "unknown", code: OpErrorCode): NextActionOutcome => ({
  kind: "failure",
  status,
  code,
});

export async function runNextActions(
  context: NextActionContext,
  first: PaymentUpdate,
): Promise<NextActionOutcome> {
  const { logger, signal, clock } = context;

  let update = first;
  for (let hops = 0; ; hops++) {
    if (classifyPaymentStatus(update.status) !== "action_required") {
      return { kind: "update", update };
    }
    if (signal.aborted) return abortFailure();
    if (hops >= MAX_NEXT_ACTION_HOPS) return failure("failed", "next_action_loop_exceeded");

    const plan = resolveNextAction(update.nextAction, context.urlPolicy);
    if (update.nextAction !== undefined) {
      const type = safe(update.nextAction.type);
      context.handledTypes.push(type);
      logger.log("next_action.received", { "openpurchase.next_action.type": type });
    }
    const outcome = await runPlan(plan);
    if (outcome.kind !== "update") return outcome;
    update = outcome.update;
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
        logger.log("next_action.presented", {
          "openpurchase.next_action.type": safe("redirect_to_url"),
          presenter: "navigation",
        });
        return navigate(plan.url, "redirect_to_url", safe("redirect_to_url"));
      }
      case "ddc": {
        return runDdc(plan);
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
    return pollAfterDdc(plan.url);
  }

  async function runHost(plan: Extract<NextActionPlan, { kind: "ddc" }>) {
    try {
      return await abortable(context.host.runDdc(plan.url, { timeoutMs: plan.timeoutMs, signal }));
    } catch {
      return { kind: "frame_error" } as const;
    }
  }

  async function pollAfterDdc(ddcUrl: string): Promise<NextActionOutcome> {
    let attempts = 0;
    const logPoll = (outcome: string): void => {
      logger.log("poll.completed", { kind: safe("ddc"), attempts, outcome: safe(outcome) });
    };
    try {
      const polled = await retry(
        async (attempt) => {
          attempts = attempt + 1;
          const isLast = attempt + 1 >= DDC_POLL_BACKOFF.maxAttempts;
          const response = await abortable(context.gateway.retrievePayment({ forceSync: isLast }));
          if (response === ABORTED) throw POLL_ABORTED;
          if (!response.ok) {
            if (isOutcomeOpen(response.error)) throw POLL_OPEN;
            return response;
          }
          // The same device data collection again is no progress, and must not run twice.
          if (isSameDdc(response.value, ddcUrl)) throw POLL_OPEN;
          return response;
        },
        {
          clock,
          signal,
          backoff: DDC_POLL_BACKOFF,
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

  function isSameDdc(candidate: PaymentUpdate, ddcUrl: string): boolean {
    if (classifyPaymentStatus(candidate.status) !== "action_required") return false;
    const plan = resolveNextAction(candidate.nextAction, context.urlPolicy);
    return plan.kind === "ddc" && plan.url === ddcUrl;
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
