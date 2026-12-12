// Builds the session engine: gateway, session machine and confirm wiring.
import {
  type ClientInfo,
  type ContractIssue,
  createV1Gateway,
  type CredentialInput,
  parseCredential,
  toOpError,
} from "../api/index.js";
import { ERROR_MESSAGES_EN, type OpErrorCode } from "../errors/index.js";
import { err, ok, type Result } from "../lib/index.js";
import type { ClockPort, DevicePort, HttpPort, NextActionHost } from "../ports/index.js";
import type { SessionState } from "../public/index.js";
import { type Logger, safe } from "../telemetry/index.js";
import {
  type ConfirmOptions,
  type ConfirmResult,
  runConfirm,
  type SecureInputProvider,
} from "./confirm.js";
import { type SessionMachineState, startSessionMachine } from "./session-machine.js";
import { createSnapshotStore, type ReadableStore } from "./snapshot-store.js";
import type { SessionSnapshot } from "./snapshot.js";

export interface SessionEngineConfig {
  readonly publishableKey: string;
  readonly credential: CredentialInput;
  readonly apiBaseUrl: string;
  readonly locale: string;
  readonly client: Pick<ClientInfo, "version" | "source" | "platform">;
  readonly ports: {
    readonly http: HttpPort;
    readonly clock: ClockPort;
    readonly device: DevicePort;
    readonly host: NextActionHost;
  };
  // Dev builds only: lets backend URLs on http://localhost through.
  readonly allowLocalHttp?: boolean;
  // The SDK's own origin: backend URLs on it are rejected.
  readonly sdkOrigin?: string;
  readonly nextId: () => string;
  readonly logger: Logger;
  readonly secureInput?: SecureInputProvider;
}

export interface SessionEngine {
  readonly snapshot: ReadableStore<SessionSnapshot>;
  confirm(options?: ConfirmOptions): Promise<ConfirmResult>;
  destroy(): void;
}

export async function createSessionEngine(
  config: SessionEngineConfig,
): Promise<Result<SessionEngine>> {
  const { ports, logger } = config;
  const credential = parseCredential(config.credential, { publishableKey: config.publishableKey });
  const startedAt = ports.clock.now();
  const messages = (code: OpErrorCode): string => ERROR_MESSAGES_EN[code];
  const gateway = createV1Gateway({
    baseUrl: config.apiBaseUrl,
    publishableKey: config.publishableKey,
    credential,
    client: { ...config.client, locale: config.locale, browserName: ports.device.browserName() },
    ports,
    nextId: config.nextId,
    messages,
    reportContract: (issue) => {
      reportContractIssue(logger, issue);
    },
  });

  // Aborted by destroy(): ends a confirm that is waiting on a navigation, a frame or a poll.
  const lifetime = new AbortController();
  const actor = startSessionMachine(() => gateway.loadPaymentMethodList(), ports.clock);
  const loaded = await actor.settled;

  if (loaded.state === "failed") {
    const failure = loaded.failure;
    if (failure?.kind === "integration") throw failure.error;
    if (failure === undefined) {
      // SECURITY: only the error class name; the message may contain anything.
      const type = loaded.bug instanceof Error ? loaded.bug.name : typeof loaded.bug;
      logger.log("exception", { "exception.type": safe(type) }, "ERROR");
    }
    // A thrown load, or `reconcile` (IR_14, which E1 never answers), is a retryable internal error.
    return err(
      failure?.kind === "error"
        ? failure.error
        : toOpError("internal_error", messages, { isRetryable: true }),
    );
  }

  const store = createSnapshotStore({
    id: credential.paymentId,
    state: publicState(loaded.state),
    // An expired session still resolves; it has nothing to show.
    payment: loaded.list?.payment ?? {
      id: credential.paymentId,
      status: "expired",
      amount: 0,
      kind: "payment",
    },
    paymentMethods: loaded.list?.paymentMethods ?? [],
  });

  if (loaded.state === "expired") {
    logger.log("session.expired", { reason: "backend" }, "WARN");
  } else {
    logger.log("session.ready", {
      "openpurchase.payment_method.count": loaded.list?.paymentMethods.length ?? 0,
      "openpurchase.saved_method.count": 0,
      duration_ms: ports.clock.now() - startedAt,
    });
  }

  // Machine → store: readers never reach into the actor.
  actor.subscribe(({ state, list }) => {
    const previous = store.readable.getState();
    const next = publicState(state);
    const payment = list?.payment ?? previous.payment;
    if (next === previous.state && payment === previous.payment) return;
    if (next !== previous.state) {
      if (next === "expired") {
        // From `busy`, the backend said so during a flow; otherwise the timer fired.
        const reason = previous.state === "busy" ? "backend" : "timer";
        logger.log("session.expired", { reason }, "WARN");
      }
      logger.log("session.state.changed", {
        "openpurchase.session.from": safe(previous.state),
        "openpurchase.session.to": safe(next),
      });
    }
    store.write({ ...previous, state: next, payment });
  });

  return ok({
    snapshot: store.readable,
    confirm: (options) =>
      runConfirm(
        {
          snapshot: store.readable,
          send: (event) => {
            actor.send(event);
          },
          gateway,
          secureInput: config.secureInput,
          device: ports.device,
          clock: ports.clock,
          messages,
          logger,
          host: ports.host,
          signal: lifetime.signal,
          allowLocalHttp: config.allowLocalHttp,
          sdkOrigin: config.sdkOrigin,
        },
        options,
      ),
    destroy() {
      lifetime.abort();
      actor.stop();
    },
  });
}

// `loading`/`failed` never occur after `settled`; map both to `ready`.
function publicState(state: SessionMachineState): SessionState {
  return state === "loading" || state === "failed" ? "ready" : state;
}

function reportContractIssue(logger: Logger, issue: ContractIssue): void {
  // Enum values and schema paths are not PII; `safe()` still scrubs them.
  if (issue.kind === "unknown_value") {
    logger.log(
      "contract.unknown_value",
      { location: safe(issue.location), value: safe(issue.value) },
      "WARN",
    );
  } else {
    logger.log(
      "contract.schema_mismatch",
      { endpoint: safe(issue.endpoint), path: safe(issue.path) },
      "ERROR",
    );
  }
}
