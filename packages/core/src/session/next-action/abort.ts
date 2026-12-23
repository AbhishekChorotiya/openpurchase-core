// Abort handling shared by the next-action steps: the signal races, the wait, and what an abort means.
import type { ClockPort } from "../../ports/clock.js";
import type { Logger } from "../../telemetry/logger.js";
import { failure } from "./outcome.js";
import type { NextActionContext, NextActionOutcome } from "./run-next-actions.js";

export const ABORTED = Symbol("aborted");
export const CAPPED = Symbol("capped");

export interface AbortHelpers {
  readonly abortable: <T>(promise: Promise<T>) => Promise<T | typeof ABORTED>;
  readonly waitUnlessAborted: (ms: number) => Promise<void>;
  readonly abortFailure: () => NextActionOutcome;
}

// What every next-action step needs: the confirm's context and the abort helpers bound to its signal.
export interface Runtime extends AbortHelpers {
  readonly context: NextActionContext;
  readonly signal: AbortSignal;
  readonly clock: ClockPort;
  readonly logger: Logger;
}

export function createAbortHelpers(
  signal: AbortSignal,
  clock: ClockPort,
  engineSignal: AbortSignal,
): AbortHelpers {
  function abortable<T>(promise: Promise<T>): Promise<T | typeof ABORTED> {
    if (signal.aborted) return Promise.resolve(ABORTED);
    return new Promise((resolve, reject) => {
      const handleAbort = (): void => {
        resolve(ABORTED);
      };
      signal.addEventListener("abort", handleAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", handleAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", handleAbort);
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
      const handleAbort = (): void => {
        clock.clearTimeout(handle);
        resolve();
      };
      const handle = clock.setTimeout(() => {
        signal.removeEventListener("abort", handleAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", handleAbort, { once: true });
    });
  }

  // Destroyed: the customer's flow was cancelled. Deadline: the outcome is simply not known.
  function abortFailure(): NextActionOutcome {
    return engineSignal.aborted
      ? failure("failed", "authentication_cancelled")
      : failure("unknown", "payment_outcome_unknown");
  }

  return { abortable, waitUnlessAborted, abortFailure };
}

// An `aborted` the host reports without the signal firing is the customer's cancellation.
export function cancelledOrAborted(runtime: Runtime): NextActionOutcome {
  return runtime.signal.aborted
    ? runtime.abortFailure()
    : failure("failed", "authentication_cancelled");
}

// A host call on a frame: an abort wins, a throw is a frame error.
export async function runFrameStep<T>(
  runtime: Runtime,
  call: () => Promise<T>,
): Promise<T | typeof ABORTED | { readonly kind: "frame_error" }> {
  try {
    return await runtime.abortable(call());
  } catch {
    return { kind: "frame_error" } as const;
  }
}
