// The payment session's `refresh()`: claims the start gate, fetches the list again and adopts it, with a fresh E2 and
// fresh wallets. A failure keeps the old list.
import { toOpError } from "../../api/failures/map-api-failure.js";
import { failureToOpError } from "../../api/failures/failure-outcome.js";
import { IntegrationError } from "../../errors/integration-error.js";
import type { OpError } from "../../errors/op-error.js";
import { type createGateway, messagesEn as messages } from "../gateway/create-gateway.js";
import type { SdkConfigSlot } from "../state/sdk-config-slot.js";
import type { SessionActor } from "../state/session-machine.js";
import type { StartGate } from "../state/start-gate.js";
import type { Wallets } from "../wallets/flow/create-wallets.js";
import { abortable, refreshDestroyedError, refreshSignal } from "./engine-common.js";

export interface RefreshDependencies {
  readonly gate: Pick<StartGate, "begin">;
  readonly actor: SessionActor;
  readonly gateway: Pick<ReturnType<typeof createGateway>, "loadPaymentMethodList">;
  // Aborted by destroy().
  readonly lifetime: AbortSignal;
  readonly sdkConfig: Pick<SdkConfigSlot, "start">;
  // True when the credential cannot ask for E2: a refresh makes no request for it either.
  readonly isSdkConfigSkipped: boolean;
  readonly wallets: Pick<Wallets, "restart">;
}

export async function refreshSession(
  dependencies: RefreshDependencies,
  options: { readonly signal?: AbortSignal } = {},
): Promise<{ readonly error?: OpError }> {
  const { gate, actor, gateway, lifetime, sdkConfig, isSdkConfigSkipped, wallets } = dependencies;
  // The same call that checks starts the refresh.
  const refusal = gate.begin("refresh");
  switch (refusal) {
    case "destroyed":
      throw refreshDestroyedError();
    case "busy":
    case "refreshing":
    case "sheet":
      throw new IntegrationError(
        "flow_in_progress",
        "refresh(): a confirm, another refresh or a wallet sheet has not ended.",
      );
    case "expired":
      return { error: toOpError("session_expired", messages) };
    case "completed":
      return { error: toOpError("session_completed", messages) };
    case undefined:
      break;
  }
  const request = refreshSignal(options.signal, lifetime);
  try {
    const loadedAgain = await abortable(
      gateway.loadPaymentMethodList({ signal: request.signal }),
      request.signal,
    );
    // The list can answer in the same tick as destroy(): it is never adopted.
    if (lifetime.aborted) {
      if (loadedAgain.ok) loadedAgain.value.prefill.clear();
      throw refreshDestroyedError();
    }
    // The expiry timer can end the session while the list loads.
    if (actor.current().state === "expired")
      return { error: toOpError("session_expired", messages) };
    if (loadedAgain.ok) {
      const previous = actor.current().list;
      actor.send({ type: "list.refreshed", list: loadedAgain.value });
      // The new list brings its own prefill; E2 is fetched again with it (doc 10).
      if (previous !== undefined && previous !== loadedAgain.value) previous.prefill.clear();
      if (!isSdkConfigSkipped) sdkConfig.start();
      wallets.restart();
      return {};
    }
    const error = failureToOpError(loadedAgain.error, messages);
    if (error.code === "session_expired") actor.send({ type: "flow.expired" });
    return { error };
  } finally {
    request.release();
    // A failed or aborted refresh leaves the session as it was.
    if (actor.current().state === "refreshing") actor.send({ type: "refresh.end" });
  }
}
