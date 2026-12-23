// Holds E2, the SDK config, for the engine. It never blocks or fails the session: every outcome that is not a
// usable config becomes `unavailable` (doc 06 §4.1, doc 14).
import type { ApiFailure } from "../../api/failures/map-api-failure.js";
import type { PaymentsGateway } from "../../api/gateway/payments.js";
import type { SdkConfig } from "../../api/readers/sdk-config.js";
import type { ClockPort } from "../../ports/clock.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";

export type SdkConfigState =
  | { readonly status: "pending" }
  | { readonly status: "ready"; readonly config: SdkConfig }
  // `reason` is an error code, "reconcile", "no_payment_id" or "unexpected_error".
  | { readonly status: "unavailable"; readonly reason: string };

export interface SdkConfigSlot {
  // Fires the request without awaiting it. The latest call wins.
  start(): void;
  // No request: the config cannot be loaded for this credential.
  skip(reason: string): void;
  state(): SdkConfigState;
  // Resolves with the state as soon as it is not `pending`, or with `pending` once `ms` pass on the injected clock.
  // Never rejects and never blocks longer than `ms` (doc 24 §5: the form engine waits for E2 for a bounded time).
  // With `fresh`, a reload in flight (`start()` after a refresh) is awaited too; the old config stays readable meanwhile.
  whenSettled(ms: number, options?: { readonly fresh?: boolean }): Promise<SdkConfigState>;
  // Late answers become no-ops and the parsed config is dropped.
  dispose(): void;
}

export function createSdkConfigSlot(dependencies: {
  readonly gateway: Pick<PaymentsGateway, "loadSdkConfig">;
  readonly logger: Logger;
  readonly clock: ClockPort;
}): SdkConfigSlot {
  const { gateway, logger, clock } = dependencies;
  let current: SdkConfigState = { status: "pending" };
  let generation = 0;
  let isDisposed = false;
  // Aborts the request and its retries once the answer can no longer be used.
  let inFlight: AbortController | undefined;
  // True from `start()` until its request ends; a `fresh` wait outlasts a ready config while it is set.
  let isLoading = false;
  // Each waiter releases itself when the state it waits for has been reached.
  const waiters = new Set<() => void>();
  const notify = (): void => {
    for (const release of [...waiters]) release();
  };

  const fail = (reason: string): void => {
    // A failed reload keeps the last good config.
    if (current.status !== "ready") current = { status: "unavailable", reason };
    notify();
    logger.log("forms.config_unavailable", { "error.type": safe(reason) }, "WARN");
  };

  const run = async (mine: number, signal: AbortSignal): Promise<void> => {
    const startedAt = clock.now();
    const isStale = (): boolean => isDisposed || mine !== generation;
    let result;
    try {
      result = await gateway.loadSdkConfig({ signal });
    } catch (error) {
      if (isStale()) return;
      // SECURITY: only the error class name; the message may contain anything.
      logger.log(
        "exception",
        { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
        "ERROR",
      );
      fail("unexpected_error");
      return;
    }
    if (isStale()) return;
    if (!result.ok) {
      fail(failureType(result.error));
      return;
    }
    const config = result.value;
    current = { status: "ready", config };
    notify();
    // SECURITY: counts and an enum only, never a connector, id or condition value.
    logger.log("forms.config_loaded", {
      "openpurchase.sdk_config.context_count": config.counts.contexts,
      "openpurchase.sdk_config.connector_count": config.connectors.length,
      "openpurchase.sdk_config.vaulting_action": safe(config.vaultingAction),
      duration_ms: clock.now() - startedAt,
    });
  };

  return {
    start() {
      if (isDisposed) return;
      generation += 1;
      inFlight?.abort();
      inFlight = new AbortController();
      isLoading = true;
      const mine = generation;
      // `run` handles its own failures; the catch covers a throwing logger or clock.
      run(mine, inFlight.signal)
        .catch(() => {
          if (!isDisposed && current.status === "pending") {
            current = { status: "unavailable", reason: "unexpected_error" };
          }
        })
        .finally(() => {
          // A newer start owns the flag now.
          if (mine !== generation) return;
          isLoading = false;
          notify();
        });
    },
    skip(reason) {
      if (isDisposed) return;
      generation += 1;
      isLoading = false;
      current = { status: "unavailable", reason };
      notify();
      // A throwing logger must not fail the session over E2.
      try {
        logger.log("forms.config_unavailable", { "error.type": safe(reason) }, "WARN");
      } catch {
        // Nothing to do: the state is already set.
      }
    },
    state: () => current,
    whenSettled(ms, { fresh = false } = {}) {
      const isSettled = (): boolean => current.status !== "pending" && !(fresh && isLoading);
      if (isSettled()) return Promise.resolve(current);
      return new Promise<SdkConfigState>((resolve) => {
        // A holder, not a binding: a clock that fires synchronously reaches `finish` before the handle exists.
        const timer: { handle?: unknown } = {};
        const release = (): void => {
          if (isSettled()) finish();
        };
        const finish = (): void => {
          waiters.delete(release);
          clock.clearTimeout(timer.handle);
          resolve(current);
        };
        waiters.add(release);
        timer.handle = clock.setTimeout(finish, ms);
      });
    },
    dispose() {
      isDisposed = true;
      generation += 1;
      isLoading = false;
      inFlight?.abort();
      inFlight = undefined;
      current = { status: "unavailable", reason: "disposed" };
      notify();
    },
  };
}

function failureType(failure: ApiFailure): string {
  return failure.kind === "reconcile" ? "reconcile" : failure.error.code;
}
