// Builds the engine of a payment-method session: the v2 gateway, the session's lifecycle and the one flow it has, `tokenize`.
import { credentialResourceId, parsePaymentMethodSessionCredential } from "../../api/credential.js";
import { type ApiFailure, toOpError } from "../../api/failures/map-api-failure.js";
import type { TokenizeReading } from "../../api/readers/v2/tokenize-result.js";
import type { OpError } from "../../errors/op-error.js";
import { IntegrationError } from "../../errors/integration-error.js";
import { timeoutSignal } from "../../runtime/async.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { ClockPort } from "../../ports/clock.js";
import type { DevicePort } from "../../ports/device.js";
import type { HttpPort } from "../../ports/http.js";
import type { SecureInputProvider } from "../../ports/secure-input.js";
import type {
  PaymentMethodSessionSnapshot,
  TokenizeParams,
  TokenizeResult,
} from "../../public/payment-method-session.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";
import { failureToOpError, isOutcomeOpen } from "../../api/failures/failure-outcome.js";
import { collectCard } from "../confirm/collect-method.js";
import { createTokenizationGateway, messagesEn as messages } from "../gateway/create-gateway.js";
import {
  abortable,
  failedLoadToError,
  listenerErrorReporter,
  publicState,
} from "./engine-common.js";
import { FLOW_DEADLINE_MS } from "../confirm/run-flow.js";
import {
  type ListSubject,
  type SessionMachineState,
  startSessionMachine,
} from "../state/session-machine.js";
import { createSnapshotStore, type ReadableStore } from "../state/snapshot-store.js";

export interface TokenizationEngineConfig {
  readonly publishableKey: string;
  // Only the SDK authorization of the payment-method session (ADR-065).
  readonly credential: { readonly sdkAuthorization: string };
  readonly apiBaseUrl: string;
  // The API version segment of this deployment (`v2`).
  readonly pathPrefix: string;
  readonly locale: string;
  readonly ports: {
    readonly http: HttpPort;
    readonly clock: ClockPort;
    readonly device: DevicePort;
  };
  readonly nextId: () => string;
  readonly logger: Logger;
  readonly secureInput?: SecureInputProvider | undefined;
}

// What `tokenize` takes: the merchant's consent, not the signal (the loader ends the wait, the engine never sees it).
export type TokenizeOptions = Pick<TokenizeParams, "consent">;

export interface TokenizationEngine {
  readonly snapshot: ReadableStore<PaymentMethodSessionSnapshot>;
  // Stores the card in the mounted card fields. Failures resolve `{ error }`; a mistake of the integration throws.
  tokenize(options?: TokenizeOptions): Promise<TokenizeResult>;
  // Reads the session again. A failure keeps the session as it was.
  refresh(options?: { readonly signal?: AbortSignal }): Promise<{ readonly error?: OpError }>;
  destroy(): void;
}

// What the lifecycle table reads of the session: when it ends by itself, and whether a tokenize stored a method (the
// session then completes on this page; the backend does not enforce it, so this is the page's UX only).
interface SessionRecord {
  readonly expiresAt: string;
  readonly isTokenized: boolean;
}

// A flow ends with whether it stored the method.
const SESSION_SUBJECT: ListSubject<SessionRecord, boolean> = {
  expiresAt: (record) => record.expiresAt,
  isEnded: (record) => record.isTokenized,
  endFlow: (record, event) => (event.ended ? { ...record, isTokenized: true } : record),
};

export async function createTokenizationEngine(
  config: TokenizationEngineConfig,
): Promise<Result<TokenizationEngine>> {
  const { ports, logger, secureInput } = config;
  const credential = parsePaymentMethodSessionCredential(config.credential, {
    publishableKey: config.publishableKey,
  });
  const gateway = createTokenizationGateway({
    credential,
    apiBaseUrl: config.apiBaseUrl,
    pathPrefix: config.pathPrefix,
    locale: config.locale,
    ports,
    nextId: config.nextId,
    logger,
  });
  // Aborted by destroy(): ends a request that is waiting for an answer.
  const lifetime = new AbortController();
  // The tokens the session held when it was last read: a token that is not among them was stored since (a lost answer).
  // Read only for that. The list call (the form source) rewrites them, so it must finish before this read.
  let knownTokens: ReadonlySet<string> = new Set();

  async function readSession(signal?: AbortSignal): Promise<Result<SessionRecord, ApiFailure>> {
    const read = await gateway.retrieveSession({ signal });
    if (!read.ok) return read;
    knownTokens = new Set(read.value.tokens);
    return ok({ expiresAt: read.value.expiresAt, isTokenized: false });
  }

  const onListenerError = listenerErrorReporter(logger);
  const actor = startSessionMachine(
    () => readSession(lifetime.signal),
    ports.clock,
    SESSION_SUBJECT,
    onListenerError,
  );
  const loaded = await actor.settled;
  if (loaded.state === "failed") return err(failedLoadToError(loaded, logger));

  const store = createSnapshotStore<PaymentMethodSessionSnapshot>(
    { id: credentialResourceId(credential), state: publicState(loaded.state) },
    onListenerError,
  );
  if (loaded.state === "expired") logger.log("session.expired", { reason: "backend" }, "WARN");
  // Machine → store: readers never reach into the actor.
  actor.subscribe(({ state, expiry }) => {
    const previous = store.readable.getState();
    const next = publicState(state);
    if (next === previous.state) return;
    if (next === "expired") logger.log("session.expired", { reason: expiry ?? "timer" }, "WARN");
    logger.log("session.state.changed", {
      "openpurchase.session.from": safe(previous.state),
      "openpurchase.session.to": safe(next),
    });
    store.write({ ...previous, state: next });
  });

  // Why a start is refused: an answer for a session that has ended, a throw for a call the merchant should not make.
  function refusedStart(entry: string, refusal: Exclude<SessionMachineState, "ready">): OpError {
    switch (refusal) {
      case "expired":
        return toOpError("session_expired", messages);
      case "completed":
        return toOpError("session_completed", messages);
      case "busy":
      case "refreshing":
        throw new IntegrationError(
          "flow_in_progress",
          `${entry}: a tokenize() or a refresh() has not ended.`,
        );
      case "destroyed":
      case "loading":
      case "failed":
        throw new IntegrationError("session_destroyed", `${entry}: the session was destroyed.`);
    }
  }

  // A lost answer: the confirm may have stored the method. One read of the session tells; a token that was not there
  // before proves it, and then nothing is safe to retry. No answer to that read is as unknown.
  async function reconcile(error: OpError, signal: AbortSignal): Promise<OpError> {
    const unknown = toOpError("payment_outcome_unknown", messages);
    if (signal.aborted) return unknown;
    const read = await gateway.retrieveSession({ signal, isSingleAttempt: true });
    return !read.ok || read.value.tokens.some((token) => !knownTokens.has(token)) ? unknown : error;
  }

  async function submit(options: TokenizeOptions, signal: AbortSignal): Promise<TokenizeResult> {
    // Checked before anything is sent: a card that fails its own validation costs no request.
    const card = await collectCard(config.nextId(), { secureInput, messages });
    if (!card.ok) return { error: card.error };
    // The merchant's consent only; the SDK never makes it up.
    const acceptance =
      options.consent === "accepted"
        ? { acceptance: { userAgent: ports.device.browserInfo().userAgent } }
        : {};
    const tokenized = await gateway.tokenize({ card: card.value, ...acceptance }, { signal });
    if (tokenized.ok) return toResult(tokenized.value);
    // An integration failure throws, here and for every other call.
    const error = failureToOpError(tokenized.error, messages);
    return { error: isOutcomeOpen(tokenized.error) ? await reconcile(error, signal) : error };
  }

  return ok({
    snapshot: store.readable,
    async tokenize(options = {}) {
      const refusal = actor.startRefusal();
      if (refusal !== undefined) return { error: refusedStart("tokenize()", refusal) };
      if (secureInput === undefined) {
        throw new IntegrationError(
          "unknown_payment_method",
          "tokenize(): mount the card fields first.",
        );
      }
      actor.send({ type: "flow.start" });
      const deadline = timeoutSignal(FLOW_DEADLINE_MS, {
        clock: ports.clock,
        signal: lifetime.signal,
      });
      let result: TokenizeResult;
      try {
        result = await submit(options, deadline.signal);
      } catch (error) {
        actor.send({ type: "flow.end", ended: false });
        throw error;
      } finally {
        deadline.clear();
      }
      // The backend's `session_expired` ends the session; a stored method completes it, also when the backend asked
      // for a step the SDK does not run (a second tokenize would store a second method).
      actor.send(
        result.error?.code === "session_expired"
          ? { type: "flow.expired" }
          : {
              type: "flow.end",
              ended: result.error === undefined || result.error.code === "next_action_unsupported",
            },
      );
      return result;
    },
    async refresh(options = {}) {
      const refusal = actor.startRefusal();
      if (refusal !== undefined) return { error: refusedStart("refresh()", refusal) };
      actor.send({ type: "refresh.start" });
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
        const again = await abortable(readSession(request.signal), request.signal);
        if (lifetime.signal.aborted) throw destroyedError();
        // The expiry timer can end the session while it is read.
        if (actor.current().state === "expired") {
          return { error: toOpError("session_expired", messages) };
        }
        if (again.ok) {
          actor.send({ type: "list.refreshed", list: again.value });
          return {};
        }
        const error = failureToOpError(again.error, messages);
        if (error.code === "session_expired") actor.send({ type: "flow.expired" });
        return { error };
      } finally {
        options.signal?.removeEventListener("abort", handleCallerAbort);
        lifetime.signal.removeEventListener("abort", handleDestroy);
        // A failed or aborted refresh leaves the session as it was.
        if (actor.current().state === "refreshing") actor.send({ type: "refresh.end" });
      }
    },
    destroy() {
      lifetime.abort();
      actor.stop();
    },
  });
}

const destroyedError = (): IntegrationError =>
  new IntegrationError("session_destroyed", "refresh(): the session was destroyed.");

// SECURITY: the token and the card summary leave only here, in the reply of the call that made them.
function toResult(reading: TokenizeReading): TokenizeResult {
  // The backend asked for a step the SDK does not run, and stored the method all the same (TSDoc of `tokenize`).
  if (reading.kind === "next_action")
    return { error: toOpError("next_action_unsupported", messages) };
  return {
    paymentMethod: {
      token: reading.token,
      type: "card",
      card: reading.card,
      storage: reading.storage,
    },
  };
}
