// Confirm flow: collect the card, confirm, classify the outcome.
import { type ApiFailure, toOpError } from "../api/map-api-failure.js";
import { type PaymentMethodList } from "../api/readers/payment-method-list.js";
import { type PaymentsGateway } from "../api/payments-gateway.js";
import { type PaymentUpdate } from "../api/readers/payment.js";
import { classifyPaymentStatus, isTerminalPaymentStatus } from "../domain/payment-status.js";
import { type PaymentSummary } from "../domain/payment.js";
import { type OpErrorCode } from "../errors/codes.js";
import { IntegrationError } from "../errors/integration-error.js";
import { type FieldId, type FormError } from "../forms/types.js";
import { toFormWrites } from "../forms/patch.js";
import { validateForm } from "../forms/validate.js";
import { type Backoff, retry, pausableTimeoutSignal } from "../lib/async.js";
import { checkReturnUrl } from "../lib/url-policy.js";
import { err, type Result } from "../lib/result.js";
import { markSensitive, type Sensitive } from "../lib/sensitive.js";
import type { ClockPort } from "../ports/clock.js";
import type { DevicePort } from "../ports/device.js";
import type { NextActionHost } from "../ports/next-action-host.js";
import type { NextActionPresenter } from "../ports/next-action-presenter.js";
import { type Logger } from "../telemetry/logger.js";
import { safe } from "../telemetry/safe-string.js";
import type { ConfirmResult } from "../public/payment-session.js";
import type { SavedPaymentMethod } from "../public/saved-payment-method.js";
import { collectNewCard, collectSavedCard } from "./collect-method.js";
import { type FormsEngine, mandateOf } from "./forms-engine.js";
import { runNextActions } from "./next-action/run-next-actions.js";
import { isOutcomeOpen } from "./outcome-open.js";
import type { SecureFieldRef, SecureInputProvider } from "./providers/secure-input.js";
import type { SessionFlowEvent } from "./session-machine.js";
import type { ReadableStore } from "./snapshot-store.js";
import type { SessionSnapshot } from "./snapshot.js";
import { toResult } from "./to-confirm-result.js";

// Pays with a saved card. `cvc` names the security code element and is ignored for a card that needs none.
export interface SavedMethodSelection {
  readonly savedPaymentMethodId: string;
  readonly cvc?: SecureFieldRef | undefined;
}

// Pays with a method that is not saved, named by its registry key (`category` is the backend `payment_method`).
export interface NewMethodSelection {
  readonly category: string;
  readonly type: string;
}

export interface ConfirmOptions {
  readonly returnUrl?: string | undefined;
  readonly paymentMethod?: SavedMethodSelection | NewMethodSelection;
  // The "save for later" tick of the selected method; the method's `saveSupport` comes from the payment methods list.
  readonly saveConsent?: { readonly isChecked: boolean };
  // Engine-internal (no public type or protocol message yet): values for the extra fields the form engine compiles.
  readonly forms?: {
    // SECURITY: customer data; revealed only by the form engine's patch and validate steps.
    readonly values?: Sensitive<Readonly<Record<FieldId, string>>> | undefined;
    // Visible ids the customer emptied on purpose (ids only): the engine does not refill them from a default.
    readonly cleared?: readonly FieldId[] | undefined;
    // Called once, before the refusal returns, with every field error in schema order (ids, codes and rule ids; never
    // values) when a new card's form check refuses. Not called for a saved card, a success or a secure-field failure.
    // Synchronous: the caller collects the errors and shows them after `confirm` resolves.
    readonly onRefused?: ((errors: readonly FormError[]) => void) | undefined;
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
  // Compiles the extra billing and contact fields a connector requires (doc 24).
  readonly forms: FormsEngine;
  // Text of a form field's failure; the secure card name keeps the generic `messages` text of the same code.
  readonly formMessages?: ((code: "field_required" | "field_invalid") => string) | undefined;
}

const RECONCILE_BACKOFF: Backoff = { initialMs: 1000, factor: 2, maxAttempts: 5 };

// Sentinel thrown inside `retry` while the payment's outcome is still open.
const OUTCOME_OPEN = new Error("Payment outcome is still open");

// Pauses while the customer is busy with a presented view (a 3DS challenge, capped at 10 min there), so the
// loader's confirm timer must cover that cap plus this deadline.
const CONFIRM_DEADLINE_MS = 100_000;

const DEFAULT_INTENT = { paymentType: undefined, hasMandatePayment: false, isGuest: false };

export async function runConfirm(
  deps: ConfirmDeps,
  options: ConfirmOptions = {},
): Promise<ConfirmResult> {
  const { snapshot, send, gateway, secureInput, device, clock, messages, logger, host } = deps;
  const { state, payment, savedPaymentMethods } = snapshot.getState();
  const earlyResult = checkConfirmState(state, deps.isRefreshing, payment, messages);
  if (earlyResult !== undefined) return earlyResult;
  // Checked before `flow.start`, against the current snapshot, so a bad choice never flickers `busy`.
  const selection =
    options.paymentMethod !== undefined && "savedPaymentMethodId" in options.paymentMethod
      ? options.paymentMethod
      : undefined;
  const saved =
    selection && savedPaymentMethods.find((method) => method.id === selection.savedPaymentMethodId);
  const unavailable = validateSavedSelection(selection, saved, payment, messages);
  if (unavailable !== undefined) return unavailable;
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
  send(endFlowEvent(result));
  logConfirmOutcome(logger, result, clock.now() - startedAt, handledTypes);
  return result;

  async function confirmCard(): Promise<ConfirmResult> {
    const list = deps.getList();
    // SECURITY: the form is checked before the secure card fields are read, so a refusal never costs a card collect.
    const form = await compileForm(list);
    if (form.error !== undefined) {
      return { status: "requires_payment_method", payment, error: form.error };
    }
    const collected = await collectMethod(list);
    if (!collected.ok)
      return { status: "requires_payment_method", payment, error: collected.error };

    const returnUrl = options.returnUrl ?? payment.returnUrl;
    if (returnUrl !== undefined) validateReturnUrl(returnUrl, logger);

    let response = await gateway.confirmCard(
      {
        method: collected.value,
        returnUrl,
        browserInfo: device.browserInfo(),
        intent: {
          ...(list?.intent ?? DEFAULT_INTENT),
          hasEmail: list?.hasEmail ?? false,
        },
        ...(form.writes.length > 0 && { form: form.writes }),
        // No consent UI yet, so a saved card is only requested through mandate terms (doc 10 §4.3).
        saveConsent: { isChecked: false, saveSupport: saveSupportFor(list) },
      },
      { signal: deadline.signal },
    );
    if (!response.ok && isOutcomeOpen(response.error)) {
      // The flow already ended (destroyed or past its deadline): nothing left to ask.
      if (hasEnded()) return outcomeUnknown();
      response = await reconcile();
      if (!response.ok && hasEnded()) return outcomeUnknown();
    }
    if (!response.ok) return failureResult(response.error);
    let update = response.value;
    if (classifyPaymentStatus(update.status) === "action_required") {
      const outcome = await runNextActions(nextActionContext(returnUrl), update);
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

  // Compiles the form and applies the values. A refusal (enforcement on) is an error; otherwise the writes to send.
  async function compileForm(list: PaymentMethodList | undefined): Promise<{
    readonly error?: ConfirmResult["error"];
    readonly writes: ReturnType<typeof toFormWrites>["writes"];
  }> {
    const values = options.forms?.values;
    const cleared = new Set(options.forms?.cleared);
    // Nothing is known about the session's methods or intent without a list.
    if (list === undefined) return { writes: [] };
    const compiled = await deps.forms.compile(
      {
        paymentMethod: "card",
        category: "card",
        mandateType: mandateOf(list),
        values,
      },
      { cardType: saved === undefined ? undefined : list.savedWireTypes.get(saved.id) },
    );
    // A new card with a missing or invalid required field ends with `requires_payment_method` and a `field_required`
    // or `field_invalid` error before any request. A saved card is never refused (its vaulted billing may complete
    // the payment): the unmet count is logged only.
    const isEnforced = saved === undefined;
    if (compiled.missing.length > 0) {
      logger.log("forms.required_unmet", {
        count: compiled.missing.length,
        enforced: isEnforced,
        ...(saved !== undefined && { saved: true }),
      });
    }
    if (isEnforced) {
      const errors = validateForm(
        compiled.schema,
        values ?? markSensitive({}),
        compiled.defaults,
        cleared,
      );
      const [first] = errors;
      if (first !== undefined) {
        options.forms?.onRefused?.(errors);
        const error = toOpError(first.code, messages);
        return {
          error: {
            ...error,
            message: deps.formMessages?.(first.code) ?? error.message,
            field: first.field,
          },
          writes: [],
        };
      }
    }
    return { writes: toFormWrites(compiled, values, { cleared }).writes };
  }

  function nextActionContext(returnUrl: string | undefined): Parameters<typeof runNextActions>[0] {
    return {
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
    };
  }

  function collectMethod(list: PaymentMethodList | undefined): ReturnType<typeof collectNewCard> {
    const flowId = deps.nextId();
    const context = { secureInput, messages };
    if (saved === undefined || selection === undefined) return collectNewCard(flowId, context);
    return collectSavedCard(flowId, saved, cvcRef, list, context);
  }

  function hasEnded(): boolean {
    return deadline.signal.aborted;
  }

  // SECURITY: once the confirm request was sent, a destroy or the deadline cannot tell whether the payment went
  // through, so the answer is "unknown" (do not pay again), never "failed" (doc 14).
  function outcomeUnknown(): ConfirmResult {
    return { status: "unknown", payment, error: toOpError("payment_outcome_unknown", messages) };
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
          const attempt = await gateway.retrievePayment(
            { forceSync: true },
            { signal: deadline.signal },
          );
          if (!attempt.ok && isOutcomeOpen(attempt.error)) throw OUTCOME_OPEN;
          return attempt;
        },
        {
          clock,
          signal: deadline.signal,
          backoff: RECONCILE_BACKOFF,
          shouldRetry: (error) => error === OUTCOME_OPEN,
        },
      );
      return retrieved.ok ? retrieved : unknown;
    } catch (error) {
      // An abort rejects the sleep with its reason.
      if (hasEnded()) return unknown;
      if (error !== OUTCOME_OPEN) throw error;
      return unknown;
    }
  }
}

// Throws for a session that cannot confirm, and returns the result a closed session gives without an API call.
function checkConfirmState(
  state: SessionSnapshot["state"],
  isRefreshing: () => boolean,
  payment: PaymentSummary,
  messages: (code: OpErrorCode) => string,
): ConfirmResult | undefined {
  if (state === "busy" || isRefreshing()) {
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
  return undefined;
}

// Throws for a choice that cannot be paid with, and returns the result for a card that is no longer usable.
function validateSavedSelection(
  selection: SavedMethodSelection | undefined,
  saved: SavedPaymentMethod | undefined,
  payment: PaymentSummary,
  messages: (code: OpErrorCode) => string,
): ConfirmResult | undefined {
  if (selection === undefined) return undefined;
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
  return undefined;
}

// The backend's `session_expired` ends the session; a closed payment completes it instead.
function endFlowEvent(result: ConfirmResult): SessionFlowEvent {
  const hasSessionExpired =
    result.status === "expired" && !isTerminalPaymentStatus(result.payment.status);
  return hasSessionExpired
    ? { type: "flow.expired" }
    : { type: "flow.end", payment: result.payment };
}

function logConfirmOutcome(
  logger: Logger,
  result: ConfirmResult,
  durationMs: number,
  handledTypes: ReturnType<typeof safe>[],
): void {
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
}

function validateReturnUrl(returnUrl: string, logger: Logger): void {
  const checked = checkReturnUrl(returnUrl);
  if (checked.ok) return;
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

function saveSupportFor(
  list: PaymentMethodList | undefined,
): PaymentMethodList["paymentMethods"][number]["saveSupport"] {
  return list?.paymentMethods.find((method) => method.type === "card")?.saveSupport ?? "no";
}
