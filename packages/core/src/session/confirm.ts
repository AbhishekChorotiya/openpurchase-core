// Confirm flow: collect the card, confirm, classify the outcome.
import {
  type ApiFailure,
  type ConfirmMethodInput,
  type PaymentMethodList,
  type PaymentsGateway,
  type PaymentUpdate,
  toOpError,
} from "../api/index.js";
import {
  type CardDetails,
  classifyPaymentStatus,
  isTerminalPaymentStatus,
  type PaymentSummary,
} from "../domain/index.js";
import { type OpError, type OpErrorCode, IntegrationError } from "../errors/index.js";
import {
  type Backoff,
  checkReturnUrl,
  err,
  markSensitive,
  ok,
  type Result,
  retry,
  revealSensitive,
  type Sensitive,
  pausableTimeoutSignal,
} from "../lib/index.js";
import type { ClockPort, DevicePort, NextActionHost, NextActionPresenter } from "../ports/index.js";
import { type Logger, safe } from "../telemetry/index.js";
import type { ConfirmResult } from "../public/index.js";
import { runNextActions } from "./next-action/run-next-actions.js";
import { isOutcomeOpen } from "./outcome-open.js";
import type {
  FieldErrors,
  SecureFieldRef,
  SecureInputProvider,
  SecureParts,
} from "./providers/secure-input.js";
import type { SessionFlowEvent } from "./session-machine.js";
import type { ReadableStore } from "./snapshot-store.js";
import type { SessionSnapshot } from "./snapshot.js";

export interface ConfirmOptions {
  readonly returnUrl?: string | undefined;
  // Pays with a saved card. `cvc` names the security code element and is ignored for a card that needs none.
  readonly paymentMethod?: {
    readonly savedPaymentMethodId: string;
    readonly cvc?: SecureFieldRef | undefined;
  };
}
export type { ConfirmResult };

export interface ConfirmDeps {
  readonly snapshot: ReadableStore<SessionSnapshot>;
  readonly send: (event: SessionFlowEvent) => void;
  readonly gateway: PaymentsGateway;
  // The loaded list, for what the public snapshot hides (wire types, mandate and guest flags).
  readonly getList: () => PaymentMethodList | undefined;
  readonly isRefreshing: () => boolean;
  readonly nextId: () => string;
  readonly secureInput: SecureInputProvider | undefined;
  readonly device: DevicePort;
  readonly clock: ClockPort;
  readonly messages: (code: OpErrorCode) => string;
  readonly logger: Logger;
  readonly host: NextActionHost;
  // Shows the 3DS challenge and frame redirects; absent where the platform has no visible surface.
  readonly presenter?: NextActionPresenter | undefined;
  // The API base URL's origin, for checking where backend result pages post from.
  readonly apiOrigin?: string | undefined;
  // Aborted by destroy(): ends every wait the confirm is in.
  readonly signal: AbortSignal;
  // Dev builds only: backend URLs on http://localhost.
  readonly allowLocalHttp?: boolean | undefined;
  // Backend URLs on the SDK's own origin are rejected.
  readonly sdkOrigin?: string | undefined;
}

const RECONCILE_BACKOFF: Backoff = { initialMs: 1000, factor: 2, maxAttempts: 5 };

// Sentinel thrown inside `retry` while the payment's outcome is still open.
const OUTCOME_OPEN = new Error("Payment outcome is still open");

// Pauses while the customer is busy with a presented view (a 3DS challenge, capped at 10 min there), so the
// loader's confirm timer must cover that cap plus this deadline.
const CONFIRM_DEADLINE_MS = 100_000;

export async function runConfirm(
  deps: ConfirmDeps,
  options: ConfirmOptions = {},
): Promise<ConfirmResult> {
  const { snapshot, send, gateway, secureInput, device, clock, messages, logger, host } = deps;
  const { state, payment, savedPaymentMethods } = snapshot.getState();
  if (state === "busy" || deps.isRefreshing()) {
    throw new IntegrationError(
      "flow_in_progress",
      "confirm(): the previous confirm has not ended.",
    );
  }
  if (state === "destroyed") {
    throw new IntegrationError("session_destroyed", "confirm(): the session was destroyed.");
  }
  if (state === "expired") {
    return { status: "expired", payment, error: toOpError("session_expired", messages) };
  }
  // A completed payment returns its result again without an API call, so a double click is safe.
  if (state === "completed") return toResult(payment, undefined, messages);
  // Checked before `flow.start`, against the current snapshot, so a bad choice never flickers `busy`.
  const selection = options.paymentMethod;
  const saved =
    selection && savedPaymentMethods.find((method) => method.id === selection.savedPaymentMethodId);
  if (selection !== undefined) {
    if (saved?.card === undefined) {
      throw new IntegrationError(
        "unknown_payment_method",
        "confirm(): no saved payment method has that id in this session.",
      );
    }
    if (saved.card.isExpired) {
      return {
        status: "requires_payment_method",
        payment,
        error: toOpError("payment_method_unavailable", messages),
      };
    }
    if (saved.requiresCvc && selection.cvc === undefined) {
      throw new IntegrationError(
        "required_field_missing",
        "confirm(): this saved card needs its security code; pass the cardCvc element as `cvc`.",
      );
    }
  }
  const cvcRef = saved?.requiresCvc ? selection?.cvc : undefined;
  if (secureInput === undefined && (saved === undefined || cvcRef !== undefined)) {
    throw new IntegrationError("unknown_payment_method", "confirm(): mount the card fields first.");
  }

  const startedAt = clock.now();
  send({ type: "flow.start" });
  logger.log("payment.confirm.started", {
    "openpurchase.payment_method.type": safe("card"),
    trigger: "headless",
  });
  const handledTypes: ReturnType<typeof safe>[] = [];
  const deadline = pausableTimeoutSignal(CONFIRM_DEADLINE_MS, { clock, signal: deps.signal });
  let result: ConfirmResult;
  try {
    result = await confirmCard();
  } catch (error) {
    send({ type: "flow.end", payment });
    throw error;
  } finally {
    deadline.clear();
  }
  // The backend's `session_expired` ends the session; a closed payment completes it instead.
  const hasSessionExpired =
    result.status === "expired" && !isTerminalPaymentStatus(result.payment.status);
  send(
    hasSessionExpired ? { type: "flow.expired" } : { type: "flow.end", payment: result.payment },
  );

  const durationMs = clock.now() - startedAt;
  if (result.error === undefined) {
    logger.log("payment.confirm.completed", {
      "openpurchase.payment.status": safe(result.status),
      duration_ms: durationMs,
      "openpurchase.next_actions": handledTypes,
    });
  } else {
    logger.log(
      "payment.confirm.failed",
      { "error.type": safe(result.error.code), duration_ms: durationMs },
      "WARN",
    );
  }
  return result;

  async function confirmCard(): Promise<ConfirmResult> {
    const list = deps.getList();
    const collected = await collectMethod(list);
    if (!collected.ok)
      return { status: "requires_payment_method", payment, error: collected.error };

    const returnUrl = options.returnUrl ?? payment.returnUrl;
    if (returnUrl !== undefined) {
      const checked = checkReturnUrl(returnUrl);
      if (!checked.ok) {
        logger.log("security.url_rejected", {
          context: safe("return_url"),
          reason: safe(checked.reason),
        });
        // Only `OpErrorCode`s are results; an unusable returnUrl is the merchant's integration mistake.
        throw new IntegrationError(
          "return_url_invalid",
          "confirm(): returnUrl must be an https URL (http only for localhost) without credentials, at most 2048 characters.",
        );
      }
    }

    let response = await gateway.confirmCard({
      method: collected.value,
      returnUrl,
      browserInfo: device.browserInfo(),
      intent: list?.intent ?? { paymentType: undefined, hasMandatePayment: false, isGuest: false },
      // No consent UI yet, so a saved card is only requested through mandate terms (doc 10 §4.3).
      saveConsent: {
        isChecked: false,
        saveSupport:
          list?.paymentMethods.find((method) => method.type === "card")?.saveSupport ?? "no",
      },
    });
    if (!response.ok && isOutcomeOpen(response.error)) response = await reconcile();
    if (response.ok) {
      let update = response.value;
      if (classifyPaymentStatus(update.status) === "action_required") {
        const outcome = await runNextActions(
          {
            gateway,
            host,
            presenter: deps.presenter,
            clock,
            logger,
            signal: deadline.signal,
            engineSignal: deps.signal,
            deadline,
            apiOrigin: deps.apiOrigin,
            urlPolicy: { allowLocalHttp: deps.allowLocalHttp, sdkOrigin: deps.sdkOrigin },
            returnUrl,
            handledTypes,
          },
          update,
        );
        if (outcome.kind === "failure") {
          return {
            status: outcome.status,
            payment,
            error: toOpError(outcome.code, messages),
          };
        }
        if (outcome.kind === "api_failure") return failureResult(outcome.failure);
        update = outcome.update;
      }
      const { status, amount, currency } = update;
      return toResult({ ...payment, status, amount, currency }, update, messages);
    }
    return failureResult(response.error);
  }

  async function collectMethod(
    list: PaymentMethodList | undefined,
  ): Promise<Result<ConfirmMethodInput>> {
    const flowId = deps.nextId();
    if (saved === undefined || selection === undefined) {
      const collected = await secureInput?.collect({
        flowId,
        required: ["cardNumber", "cardExpiry", "cardCvc"],
        optional: ["cardholderName"],
      });
      if (collected === undefined) return err(toOpError("internal_error", messages));
      if (!collected.ok) return err(toCollectError(collected.error));
      const card = toCardDetails(collected.value);
      return card === undefined
        ? err(toOpError("internal_error", messages))
        : ok({ kind: "newCard", card });
    }
    const paymentMethodType = list?.savedWireTypes.get(saved.id);
    const base = { kind: "savedCard", paymentToken: saved.id, paymentMethodType } as const;
    if (cvcRef === undefined) return ok({ ...base, cvc: undefined });
    const collected = await secureInput?.collect({
      flowId,
      required: ["cardCvc"],
      optional: [],
      bindings: { cardCvc: cvcRef },
    });
    if (collected === undefined) return err(toOpError("internal_error", messages));
    if (!collected.ok) return err(toCollectError(collected.error));
    const cvc = toCvc(collected.value);
    return cvc === undefined ? err(toOpError("internal_error", messages)) : ok({ ...base, cvc });
  }

  // Only the first field error is returned; the elements show their own.
  function toCollectError(error: FieldErrors | OpError): OpError {
    if ("code" in error) return error;
    const [first] = error;
    if (first === undefined) return toOpError("internal_error", messages);
    return { ...toOpError(first.code, messages), field: first.field };
  }

  function failureResult(failure: ApiFailure): ConfirmResult {
    if (failure.kind === "integration") throw failure.error;
    if (failure.kind === "reconcile" || failure.error.code === "payment_outcome_unknown") {
      return {
        status: "unknown",
        payment,
        error: toOpError("payment_outcome_unknown", messages),
      };
    }
    const isExpired = failure.error.code === "session_expired";
    return { status: isExpired ? "expired" : "failed", payment, error: failure.error };
  }

  // Only the payment itself settles an open outcome; any other answer leaves it unknown.
  async function reconcile(): Promise<Result<PaymentUpdate, ApiFailure>> {
    const unknown = err({
      kind: "error" as const,
      error: toOpError("payment_outcome_unknown", messages),
    });
    try {
      const retrieved = await retry(
        async () => {
          // Without force_sync a `processing` payment returns the stored status, not the connector's.
          const attempt = await gateway.retrievePayment({ forceSync: true });
          if (!attempt.ok && isOutcomeOpen(attempt.error)) throw OUTCOME_OPEN;
          return attempt;
        },
        { clock, backoff: RECONCILE_BACKOFF, shouldRetry: (error) => error === OUTCOME_OPEN },
      );
      return retrieved.ok ? retrieved : unknown;
    } catch (error) {
      if (error !== OUTCOME_OPEN) throw error;
      return unknown;
    }
  }
}

// SECURITY: reveals the collected values only to assemble the typed shape the request builder takes; they are marked again at once.
function toCardDetails(parts: Sensitive<SecureParts>): Sensitive<CardDetails> | undefined {
  const { cardNumber, cardExpiry, cardCvc, cardholderName } = revealSensitive(parts);
  if (cardNumber === undefined || cardExpiry === undefined || cardCvc === undefined)
    return undefined;
  return markSensitive({
    number: cardNumber,
    expiryMonth: cardExpiry.month,
    expiryYear: cardExpiry.year,
    cvc: cardCvc,
    ...(cardholderName && { holderName: cardholderName }),
  });
}

// SECURITY: see toCardDetails.
function toCvc(parts: Sensitive<SecureParts>): Sensitive<string> | undefined {
  const { cardCvc } = revealSensitive(parts);
  return cardCvc === undefined ? undefined : markSensitive(cardCvc);
}

export function toResult(
  payment: PaymentSummary,
  update: PaymentUpdate | undefined,
  messages: (code: OpErrorCode) => string,
): ConfirmResult {
  switch (classifyPaymentStatus(payment.status)) {
    case "succeeded": {
      return {
        status: payment.status === "requires_capture" ? "requires_capture" : "succeeded",
        payment,
      };
    }
    case "pending": {
      return { status: "processing", payment };
    }
    case "failed": {
      return {
        status: payment.status === "failed" ? "failed" : "requires_payment_method",
        payment,
        error: declined(update, messages),
      };
    }
    case "closed": {
      return {
        status: "expired",
        payment,
        error: toOpError("session_expired", messages),
      };
    }
    case "action_required": {
      return {
        status: "failed",
        payment,
        error: toOpError("next_action_unsupported", messages),
      };
    }
    case "unconfirmed": {
      return {
        status: "failed",
        payment,
        error: toOpError("api_unexpected_response", messages),
      };
    }
  }
}

function declined(
  update: PaymentUpdate | undefined,
  messages: (code: OpErrorCode) => string,
): OpError {
  return {
    ...toOpError("card_declined", messages),
    ...(update?.declineMessage !== undefined && { message: update.declineMessage }),
    ...(update?.declineCode !== undefined && { declineCode: update.declineCode }),
  };
}
