// Builds the session engine: gateway, session machine and confirm wiring.
import type { ClientInfo } from "../../api/http/api-client.js";
import { type CredentialInput, parseCredential } from "../../api/credential.js";
import { toOpError } from "../../api/failures/map-api-failure.js";
import type { OpError } from "../../errors/op-error.js";
import { IntegrationError } from "../../errors/integration-error.js";
import { err, ok, type Result } from "../../lib/result.js";
import { originOf } from "../../lib/url-policy.js";
import type { ClockPort } from "../../ports/clock.js";
import type { DevicePort } from "../../ports/device.js";
import type { HttpPort } from "../../ports/http.js";
import type { NextActionHost } from "../../ports/next-action-host.js";
import type { NextActionPresenter } from "../../ports/next-action-presenter.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";
import { type ConfirmDependencies, type ConfirmOptions, runConfirm } from "../confirm/confirm.js";
import { runHandleNextAction } from "../confirm/handle-next-action.js";
import { createFormApi, type FormApi } from "../form-bridge/form-api.js";
import { createFormsEngine } from "../form-bridge/forms-engine.js";
import { createE2FieldConfig } from "../form-bridge/field-config-source.js";
import { createGateway, messagesEn as messages } from "../gateway/create-gateway.js";
import type { SecureInputProvider } from "../../ports/secure-input.js";
import { failureToOpError } from "../../api/failures/failure-outcome.js";
import {
  abortable,
  failedLoadToError,
  listenerErrorReporter,
  publicState,
} from "./engine-common.js";
import {
  PAYMENT_LIST_SUBJECT,
  type SessionActor,
  startSessionMachine,
} from "../state/session-machine.js";
import { createSdkConfigSlot, type SdkConfigState } from "../state/sdk-config-slot.js";
import { createWallets, type Wallets } from "../wallets/flow/create-wallets.js";
import { createWalletSheets } from "../wallets/flow/wallet-sheets.js";
import { createStartGate } from "../state/start-gate.js";
import { createSnapshotStore, type ReadableStore } from "../state/snapshot-store.js";
import type { SessionSnapshot } from "../state/snapshot.js";

export interface SessionEngineConfig {
  readonly publishableKey: string;
  readonly credential: CredentialInput;
  readonly apiBaseUrl: string;
  readonly locale: string;
  readonly client: Pick<ClientInfo, "version" | "source" | "platform" | "hostOrigin">;
  readonly ports: {
    readonly http: HttpPort;
    readonly clock: ClockPort;
    readonly device: DevicePort;
    readonly host: NextActionHost;
    // Absent where the platform cannot show a 3DS challenge or a frame redirect.
    readonly presenter?: NextActionPresenter;
  };
  // Dev builds only: lets backend URLs on http://localhost through.
  readonly canUseLocalHttp?: boolean;
  // The SDK's own origin: backend URLs on it are rejected.
  readonly sdkOrigin?: string;
  readonly nextId: () => string;
  readonly logger: Logger;
  readonly secureInput?: SecureInputProvider;
  // Text of a form field's `field_required` / `field_invalid` confirm error (the form catalog's); read on every
  // failure, so a locale change after init is picked up. Absent: the engine's own message for the code.
  readonly formMessages?: ((code: "field_required" | "field_invalid") => string) | undefined;
  // Set to `production` only by the production build: with a `pk_prd_` key Google Pay then runs in its production
  // environment. Absent or `test`: Google's test environment, whatever the key.
  readonly walletEnvironment?: "production" | "test";
}

export interface SessionEngine extends FormApi {
  readonly snapshot: ReadableStore<SessionSnapshot>;
  confirm(options?: ConfirmOptions): Promise<ConfirmResult>;
  // Continues a payment the merchant's server confirmed (3DS, redirect), as confirm does; one flight with confirm.
  handleNextAction(): Promise<ConfirmResult>;
  // Fetches the list again. A failure keeps the old list and resolves `{ error }`.
  refresh(options?: { readonly signal?: AbortSignal }): Promise<{ readonly error?: OpError }>;
  // Engine-internal (not in the snapshot, protocol or any public type): E2, kept for the M2 form builder.
  sdkConfig(): SdkConfigState;
  // Engine-internal: what the consent decision reads from the intent, for the payment frame (not in the snapshot).
  consentIntent(): { readonly hasMandate: boolean; readonly isGuest: boolean };
  // Engine-internal: the express checkout wallets. Nothing is requested until `prepare` is called.
  readonly wallets: Wallets;
  destroy(): void;
}

export async function createSessionEngine(
  config: SessionEngineConfig,
): Promise<Result<SessionEngine>> {
  const { ports, logger } = config;
  const credential = parseCredential(config.credential, { publishableKey: config.publishableKey });
  const startedAt = ports.clock.now();
  const gateway = createGateway({ ...config, credential, ports });

  // Aborted by destroy(): ends a confirm that is waiting on a navigation, a frame or a poll.
  const lifetime = new AbortController();
  const onListenerError = listenerErrorReporter(logger);
  const actor = startSessionMachine(
    () => gateway.loadPaymentMethodList(),
    ports.clock,
    PAYMENT_LIST_SUBJECT,
    onListenerError,
  );
  // E2 starts in the same tick as E1 and is never awaited: initPaymentSession resolves on E1 only.
  const sdkConfig = createSdkConfigSlot({ gateway, logger, clock: ports.clock });
  // The backend rejects E2 for a token without its own payment_id, so no request is made (nor on refresh).
  const isSdkConfigSkipped =
    credential.type === "sdkAuthorization" && !credential.hasPaymentIdInToken;
  if (isSdkConfigSkipped) sdkConfig.skip("no_payment_id");
  else sdkConfig.start();
  const loaded = await actor.settled;

  if (loaded.state === "failed") {
    sdkConfig.dispose();
    return err(failedLoadToError(loaded, logger));
  }
  // Nothing to fill for a session that has ended.
  if (loaded.state === "expired" || loaded.state === "completed") {
    sdkConfig.dispose();
    clearPrefill(loaded);
  }

  const store = createSnapshotStore(initialSnapshot(credential.paymentId, loaded), onListenerError);
  if (loaded.state === "expired") {
    logger.log("session.expired", { reason: "backend" }, "WARN");
  } else {
    logger.log("session.ready", {
      "openpurchase.payment_method.count": loaded.list?.paymentMethods.length ?? 0,
      "openpurchase.saved_method.count": loaded.list?.savedPaymentMethods.length ?? 0,
      duration_ms: ports.clock.now() - startedAt,
    });
  }

  // Machine → store: readers never reach into the actor.
  actor.subscribe((machine) => {
    syncStoreFromMachine(store, machine, logger);
    // SECURITY: customer details from the intent are not kept once the session has ended.
    if (machine.state === "expired" || machine.state === "completed") clearPrefill(machine);
  });
  const forms = createFormsEngine({
    fieldConfig: createE2FieldConfig({ slot: sdkConfig }),
    getList: () => actor.current().list,
    clock: ports.clock,
    logger,
  });

  const formApi = createFormApi({
    forms,
    slot: sdkConfig,
    getList: () => actor.current().list,
    state: () => store.readable.getState().state,
    logger,
  });

  const sheets = createWalletSheets({ clock: ports.clock, onError: onListenerError });
  // The one start gate: the session machine's `flow.start` and `refresh.start` decide for the session, the sheets for the rest.
  const gate = createStartGate({ session: actor, sheets, onError: onListenerError });
  const confirmDependencies: ConfirmDependencies = {
    snapshot: store.readable,
    send: (event) => {
      actor.send(event);
    },
    gateway,
    getList: () => actor.current().list,
    gate,
    lastConfirm: { category: undefined },
    nextId: config.nextId,
    secureInput: config.secureInput,
    device: ports.device,
    clock: ports.clock,
    messages,
    logger,
    host: ports.host,
    presenter: ports.presenter,
    apiOrigin: originOf(config.apiBaseUrl),
    signal: lifetime.signal,
    canUseLocalHttp: config.canUseLocalHttp,
    sdkOrigin: config.sdkOrigin,
    forms,
    formMessages: config.formMessages,
  };
  const wallets = createWallets({
    confirm: confirmDependencies,
    sheets,
    publishableKey: config.publishableKey,
    walletEnvironment: config.walletEnvironment ?? "test",
  });

  return ok({
    snapshot: store.readable,
    async refresh(options = {}) {
      // The same call that checks starts the refresh.
      const refusal = gate.begin("refresh");
      switch (refusal) {
        case "destroyed":
          throw destroyedError();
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
      // Ends with the caller's signal or with destroy(), and takes the request with it.
      const request = new AbortController();
      const handleCallerAbort = (): void => {
        request.abort(options.signal?.reason);
      };
      const handleDestroy = (): void => {
        request.abort(destroyedError());
      };
      if (options.signal?.aborted) handleCallerAbort();
      else options.signal?.addEventListener("abort", handleCallerAbort, { once: true });
      lifetime.signal.addEventListener("abort", handleDestroy, { once: true });
      try {
        const loadedAgain = await abortable(
          gateway.loadPaymentMethodList({ signal: request.signal }),
          request.signal,
        );
        // The list can answer in the same tick as destroy(): it is never adopted.
        if (lifetime.signal.aborted) {
          if (loadedAgain.ok) loadedAgain.value.prefill.clear();
          throw destroyedError();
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
        options.signal?.removeEventListener("abort", handleCallerAbort);
        lifetime.signal.removeEventListener("abort", handleDestroy);
        // A failed or aborted refresh leaves the session as it was.
        if (actor.current().state === "refreshing") actor.send({ type: "refresh.end" });
      }
    },
    confirm: (options) => runConfirm(confirmDependencies, options),
    handleNextAction: () => runHandleNextAction(confirmDependencies),
    wallets,
    ...formApi,
    sdkConfig: () => sdkConfig.state(),
    consentIntent() {
      const intent = actor.current().list?.intent;
      return {
        hasMandate: intent?.hasMandate ?? false,
        isGuest: intent?.isGuest ?? false,
      };
    },
    destroy() {
      clearPrefill(actor.current());
      sdkConfig.dispose();
      forms.dispose();
      wallets.dispose();
      lifetime.abort();
      actor.stop();
    },
  });
}

const destroyedError = (): IntegrationError =>
  new IntegrationError("session_destroyed", "refresh(): the session was destroyed.");

type SessionMachineView = ReturnType<SessionActor["current"]>;
type SnapshotStore = ReturnType<typeof createSnapshotStore<SessionSnapshot>>;

function clearPrefill({ list }: SessionMachineView): void {
  list?.prefill.clear();
}

function initialSnapshot(paymentId: string, loaded: SessionMachineView): SessionSnapshot {
  return {
    id: paymentId,
    state: publicState(loaded.state),
    // An expired session still resolves; it has nothing to show.
    payment: loaded.list?.payment ?? {
      id: paymentId,
      status: "expired",
      amount: 0,
      kind: "payment",
    },
    paymentMethods: loaded.list?.paymentMethods ?? [],
    savedPaymentMethods: loaded.list?.savedPaymentMethods ?? [],
  };
}

function syncStoreFromMachine(
  store: SnapshotStore,
  { state, list, expiry }: SessionMachineView,
  logger: Logger,
): void {
  const previous = store.readable.getState();
  const next = publicState(state);
  const payment = list?.payment ?? previous.payment;
  const paymentMethods = list?.paymentMethods ?? previous.paymentMethods;
  const savedPaymentMethods = list?.savedPaymentMethods ?? previous.savedPaymentMethods;
  // A refresh can change only the lists, so they count as much as the payment.
  if (
    next === previous.state &&
    payment === previous.payment &&
    paymentMethods === previous.paymentMethods &&
    savedPaymentMethods === previous.savedPaymentMethods
  ) {
    return;
  }
  if (next !== previous.state) {
    if (next === "expired") {
      logger.log("session.expired", { reason: expiry ?? "timer" }, "WARN");
    }
    logger.log("session.state.changed", {
      "openpurchase.session.from": safe(previous.state),
      "openpurchase.session.to": safe(next),
    });
  }
  store.write({ ...previous, state: next, payment, paymentMethods, savedPaymentMethods });
}
