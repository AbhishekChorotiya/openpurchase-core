// Holds E2, the SDK config, for the engine. It never blocks or fails the session: every outcome that is not a
// usable config becomes `unavailable` (doc 06 §4.1, doc 14).
import type { ApiFailure, PaymentsGateway, SdkConfig } from "../api/index.js";
import type { ClockPort } from "../ports/index.js";
import { type Logger, safe } from "../telemetry/index.js";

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
  // Late answers become no-ops and the parsed config is dropped.
  dispose(): void;
}

export function createSdkConfigSlot(deps: {
  readonly gateway: Pick<PaymentsGateway, "loadSdkConfig">;
  readonly logger: Logger;
  readonly clock: Pick<ClockPort, "now">;
}): SdkConfigSlot {
  const { gateway, logger, clock } = deps;
  let current: SdkConfigState = { status: "pending" };
  let generation = 0;
  let isDisposed = false;
  // Aborts the request and its retries once the answer can no longer be used.
  let inFlight: AbortController | undefined;

  const fail = (reason: string): void => {
    // A failed reload keeps the last good config.
    if (current.status !== "ready") current = { status: "unavailable", reason };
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
      // `run` handles its own failures; the catch covers a throwing logger or clock.
      run(generation, inFlight.signal).catch(() => {
        if (!isDisposed && current.status === "pending") {
          current = { status: "unavailable", reason: "unexpected_error" };
        }
      });
    },
    skip(reason) {
      if (isDisposed) return;
      generation += 1;
      current = { status: "unavailable", reason };
      // A throwing logger must not fail the session over E2.
      try {
        logger.log("forms.config_unavailable", { "error.type": safe(reason) }, "WARN");
      } catch {
        // Nothing to do: the state is already set.
      }
    },
    state: () => current,
    dispose() {
      isDisposed = true;
      generation += 1;
      inFlight?.abort();
      inFlight = undefined;
      current = { status: "unavailable", reason: "disposed" };
    },
  };
}

function failureType(failure: ApiFailure): string {
  return failure.kind === "reconcile" ? "reconcile" : failure.error.code;
}
