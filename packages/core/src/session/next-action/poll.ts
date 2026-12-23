// Waiting for the backend to move a payment on: the backend's poll endpoint (E8) and retrieve polling.
import type { PaymentUpdate } from "../../api/readers/payment.js";
import { type Backoff, retry } from "../../runtime/async.js";
import type { BackendMessage } from "../../ports/next-action-presenter.js";
import { safe } from "../../telemetry/safe-string.js";
import { isOutcomeOpen } from "../../api/failures/failure-outcome.js";
import { ABORTED, type Runtime } from "./abort.js";
import { apiFailureOutcome, clamp, stillRequiresAction, unknownOutcome } from "./outcome.js";
import { retrieveSynced } from "./reconcile.js";
import { type NextActionPlan, planIdentity, resolveNextAction } from "./resolve.js";
import type { NextActionOutcome } from "./run-next-actions.js";

// After device data collection the backend needs a moment: 1 s x 1.5, 8 attempts, the last one force-synced.
const RETRIEVE_POLL_BACKOFF: Backoff = { initialMs: 1000, factor: 1.5, maxAttempts: 8 };
// The backend's poll parameters are clamped: a hostile or buggy page must not make the SDK hammer it.
const POLL_DELAY_MIN_SECONDS = 1;
const POLL_DELAY_MAX_SECONDS = 10;
const POLL_FREQUENCY_MIN = 1;
const POLL_FREQUENCY_MAX = 60;
const MS_PER_SECOND = 1000;
// Thrown inside `retry` while the payment still waits on the same next action.
const POLL_OPEN = new Error("Payment is still waiting for the same next action");
const POLL_ABORTED = new Error("Polling was aborted");

// What a poll is for, and which next action it must see disappear before it counts as progress.
export interface PollTarget {
  readonly kind: "ddc" | "3ds" | "iframe_redirect";
  readonly identity: string | undefined;
  readonly type: ReturnType<typeof safe>;
}

export function resolvePlan(runtime: Runtime, payment: PaymentUpdate): NextActionPlan {
  return resolveNextAction(payment.nextAction, runtime.context.urlPolicy, {
    isIframeRedirectionEnabled: payment.isIframeRedirectionEnabled === true,
  });
}

function logPoll(runtime: Runtime, target: PollTarget, attempts: number, outcome: string): void {
  runtime.logger.log("poll.completed", {
    kind: safe(target.kind),
    attempts,
    outcome: safe(outcome),
  });
}

// E8: ask the backend's poll endpoint until it says completed, then let the payment decide.
export async function pollById(
  runtime: Runtime,
  message: Extract<BackendMessage, { kind: "poll_status" }>,
  target: PollTarget,
): Promise<NextActionOutcome> {
  const delayMs =
    clamp(message.delaySecs, POLL_DELAY_MIN_SECONDS, POLL_DELAY_MAX_SECONDS) * MS_PER_SECOND;
  const attempts = clamp(Math.trunc(message.frequency), POLL_FREQUENCY_MIN, POLL_FREQUENCY_MAX);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const outcome = await pollOnce(runtime, message.pollId, target, attempt);
    if (outcome !== undefined) return outcome;
    if (attempt < attempts) {
      await runtime.waitUnlessAborted(delayMs);
      if (runtime.signal.aborted) {
        logPoll(runtime, target, attempt, "aborted");
        return runtime.abortFailure();
      }
    }
  }
  logPoll(runtime, target, attempts, "exhausted");
  return retrieveAfterPoll(runtime, target);
}

// One poll call. An outcome ends the polling; `undefined` means the backend is still working.
async function pollOnce(
  runtime: Runtime,
  pollId: string,
  target: PollTarget,
  attempt: number,
): Promise<NextActionOutcome | undefined> {
  const polled = await runtime.abortable(
    runtime.context.gateway.pollStatus({ pollId }, { signal: runtime.signal }),
  );
  if (polled === ABORTED) {
    logPoll(runtime, target, attempt, "aborted");
    return runtime.abortFailure();
  }
  if (!polled.ok) {
    // The API client already retried; only an open outcome keeps polling.
    if (isOutcomeOpen(polled.error)) return undefined;
    logPoll(runtime, target, attempt, "error");
    return apiFailureOutcome(polled.error);
  }
  if (polled.value === "pending") return undefined;
  logPoll(runtime, target, attempt, polled.value);
  return retrieveAfterPoll(runtime, target);
}

// One force-synced retrieve after the poll says the backend is done (or gave up): the payment is the truth.
async function retrieveAfterPoll(runtime: Runtime, target: PollTarget): Promise<NextActionOutcome> {
  const retrieved = await retrieveSynced(runtime);
  if (!retrieved.isSynced) return retrieved.outcome;
  // Still the same action: the backend has not moved, and running it again would repeat a non-idempotent call.
  if (isSameAction(runtime, retrieved.update, target.identity)) return unknownOutcome();
  return { kind: "update", update: retrieved.update };
}

export async function pollByRetrieve(
  runtime: Runtime,
  target: PollTarget,
): Promise<NextActionOutcome> {
  const { context, clock, signal } = runtime;
  let attempts = 0;
  try {
    const polled = await retry(
      async (attempt) => {
        attempts = attempt + 1;
        const isLast = attempt + 1 >= RETRIEVE_POLL_BACKOFF.maxAttempts;
        const response = await runtime.abortable(
          context.gateway.retrievePayment({ forceSync: isLast }, { signal }),
        );
        if (response === ABORTED) throw POLL_ABORTED;
        if (!response.ok) {
          if (isOutcomeOpen(response.error)) throw POLL_OPEN;
          return response;
        }
        // The same action again is no progress, and must not run twice.
        if (isSameAction(runtime, response.value, target.identity)) throw POLL_OPEN;
        return response;
      },
      {
        clock,
        signal,
        backoff: RETRIEVE_POLL_BACKOFF,
        shouldRetry: (error) => error === POLL_OPEN,
      },
    );
    logPoll(runtime, target, attempts, polled.ok ? "progressed" : "error");
    return polled.ok ? { kind: "update", update: polled.value } : apiFailureOutcome(polled.error);
  } catch (error) {
    if (signal.aborted || error === POLL_ABORTED) {
      logPoll(runtime, target, attempts, "aborted");
      return runtime.abortFailure();
    }
    if (error !== POLL_OPEN) throw error;
    logPoll(runtime, target, attempts, "exhausted");
    return unknownOutcome();
  }
}

function isSameAction(
  runtime: Runtime,
  candidate: PaymentUpdate,
  identity: string | undefined,
): boolean {
  if (identity === undefined) return false;
  if (!stillRequiresAction(candidate)) return false;
  return planIdentity(resolvePlan(runtime, candidate)) === identity;
}
