// Confirm flow: collect the selected method (a card or a registry method), confirm, classify the outcome.
import { type ApiFailure, toOpError } from "../../api/failures/map-api-failure.js";
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import type { PaymentsGateway } from "../../api/gateway/payments.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import {
  CARD_ROW,
  findRedirectRow,
  type RedirectRow,
  type WalletRow,
} from "../../api/methods/registry.js";
import type {
  ConfirmMethodInput,
  WalletToken,
} from "../../api/requests/confirm/confirm-request-input.js";
import { isAwaitingConfirm } from "../../domain/payment-status.js";
import type { PaymentSummary } from "../../domain/payment.js";
import type { OpErrorCode } from "../../errors/codes.js";
import { IntegrationError } from "../../errors/integration-error.js";
import type { PlannedFieldId } from "../../forms/form-contracts.js";
import type { toFormWrites } from "../../forms/patch.js";
import { type Backoff, retry } from "../../runtime/async.js";
import { checkReturnUrl } from "../../lib/url-policy.js";
import { err, type Result } from "../../lib/result.js";
import type { SecureFieldRef, Sensitive } from "../../lib/brand.js";
import type { ClockPort } from "../../ports/clock.js";
import type { DevicePort } from "../../ports/device.js";
import type { NextActionHost } from "../../ports/next-action-host.js";
import type { NextActionPresenter } from "../../ports/next-action-presenter.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import type { SavedPaymentMethod } from "../../public/saved-payment-method.js";
import {
  collectNewCard,
  collectRegistryMethod,
  collectSavedCard,
  collectWalletMethod,
} from "./collect-method.js";
import { compileConfirmForm, type ConfirmFormValues } from "./confirm-form.js";
import type { FormsEngine } from "../form-bridge/forms-engine.js";
import { failureToOpError, isOutcomeOpen } from "../../api/failures/failure-outcome.js";
import type { SecureInputProvider } from "../../ports/secure-input.js";
import { type Flow, runFlow } from "./run-flow.js";
import type { SessionFlowEvent } from "../state/session-table.js";
import { failureResult, settleUpdate } from "./settle-update.js";
import type { StartGate, StartRefusal } from "../state/start-gate.js";
import type { ReadableStore } from "../state/snapshot-store.js";
import type { SessionSnapshot } from "../state/snapshot.js";
import { toConfirmResult } from "./to-confirm-result.js";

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
  readonly forms?: ConfirmFormValues;
}

// Engine-internal: what a wallet sheet adds to a confirm (the express flow, not a merchant call).
export interface WalletConfirm {
  readonly row: WalletRow;
  // The connector the token was created for.
  readonly connector: string;
  // SECURITY: the sheet's token; it leaves the SDK only in the confirm body.
  readonly payment: Sensitive<WalletToken>;
  // Runs right before the request is built. A result ends the flow with nothing sent; `undefined` means the request is
  // sent next, so from then on the payment may be charged.
  readonly beforeSend: () => Promise<ConfirmResult | undefined>;
  // The payment needs a next action (3DS): the sheet can close and the flow goes on without it.
  readonly onActionRequired: () => void;
  // The sheet's contacts the merchant's `collect` asked for, by form field id; the builder writes them unless the form did.
  readonly collected: Sensitive<Readonly<Record<PlannedFieldId, string>>>;
}

export interface ConfirmDependencies {
  readonly snapshot: ReadableStore<SessionSnapshot>;
  readonly send: (event: SessionFlowEvent) => void;
  readonly gateway: PaymentsGateway;
  // The loaded list, for what the public snapshot hides (wire types, mandate and guest flags).
  readonly getList: () => PaymentMethodList | undefined;
  // Single flight: a confirm starts through the gate, which refuses it while a flow, a refresh or a wallet sheet is running
  // (the sheet's own payment, `wallet-confirm`, is not blocked by its own sheet).
  readonly gate: StartGate;
  // The method category of the session's last confirm (`undefined` before one): it stays with the session, so a repeated
  // confirm of a completed payment answers a failed card with `card_declined` again.
  readonly lastConfirm: { category: string | undefined };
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
  readonly canUseLocalHttp?: boolean | undefined;
  // Backend URLs on the SDK's own origin are rejected.
  readonly sdkOrigin?: string | undefined;
  // Compiles the extra billing and contact fields a connector requires (doc 24).
  readonly forms: FormsEngine;
  // Text of a form field's failure; the card name keeps the generic `messages` text of the same code.
  readonly formMessages?: ((code: "field_required" | "field_invalid") => string) | undefined;
}

const RECONCILE_BACKOFF: Backoff = { initialMs: 1000, factor: 2, maxAttempts: 5 };

// Sentinel thrown inside `retry` while the payment's outcome is still open.
const OUTCOME_OPEN = new Error("Payment outcome is still open");

const DEFAULT_INTENT = { hasMandate: false, hasMandatePayment: false, isGuest: false };

export async function runConfirm(
  dependencies: ConfirmDependencies,
  options: ConfirmOptions = {},
  wallet?: WalletConfirm,
): Promise<ConfirmResult> {
  const { snapshot, secureInput, messages, logger } = dependencies;
  const { payment, paymentMethods, savedPaymentMethods } = snapshot.getState();
  const kind = wallet === undefined ? "confirm" : "wallet-confirm";
  const earlyRefusal = dependencies.gate.check(kind);
  if (earlyRefusal !== undefined)
    return refusedConfirm(earlyRefusal, payment, messages, dependencies.lastConfirm.category);
  // Checked before `flow.start`, against the current snapshot, so a bad choice never flickers `busy`.
  const chosen: ChosenMethod =
    wallet === undefined
      ? chooseMethod(options.paymentMethod)
      : { kind: "wallet", category: wallet.row.category, type: wallet.row.type, row: wallet.row };
  const selection = chosen.kind === "savedCard" ? chosen.selection : undefined;
  const saved =
    selection && savedPaymentMethods.find((method) => method.id === selection.savedPaymentMethodId);
  const unavailable =
    validateSavedSelection(selection, saved, payment, messages) ??
    validateListed(chosen, paymentMethods, payment, messages);
  if (unavailable !== undefined) {
    // Both results are the "chosen, then gone" case: a refresh removed the method or the saved card expired.
    logger.log("payment.confirm.selection_stale", {
      "openpurchase.payment_method.type": safe(chosen.type),
      saved: saved !== undefined,
    });
    return unavailable;
  }
  const cvcRef = saved?.requiresCvc ? selection?.cvc : undefined;
  validateCardFields({ chosen, saved, cvcRef, secureInput });
  const returnUrl = options.returnUrl ?? payment.returnUrl;
  // Checked before `flow.start` so a missing URL never costs a form collect or a card read (doc 07 §7.3).
  if (chosen.kind === "method" && returnUrl === undefined) {
    throw new IntegrationError(
      "return_url_required",
      "confirm(): this payment method redirects, so pass returnUrl or set it on the payment.",
    );
  }

  const submission: Submission = {
    dependencies,
    options,
    wallet,
    payment,
    chosen,
    saved,
    cvcRef,
    returnUrl,
  };

  return runFlow(
    dependencies,
    {
      kind,
      payment,
      started: {
        "openpurchase.payment_method.type": safe(chosen.type),
        trigger: wallet === undefined ? "headless" : "wallet",
      },
      refused: (refusal) =>
        refusedConfirm(refusal, payment, messages, dependencies.lastConfirm.category),
    },
    (flow) => submitConfirm(submission, flow),
  );
}

// What `runConfirm` read and checked before the flow started.
interface Submission {
  readonly dependencies: ConfirmDependencies;
  readonly options: ConfirmOptions;
  readonly wallet: WalletConfirm | undefined;
  readonly payment: PaymentSummary;
  readonly chosen: ChosenMethod;
  readonly saved: SavedPaymentMethod | undefined;
  // The security code element of a saved card that needs one.
  readonly cvcRef: SecureFieldRef | undefined;
  readonly returnUrl: string | undefined;
}

async function submitConfirm(submission: Submission, flow: Flow): Promise<ConfirmResult> {
  const { dependencies, options, wallet, payment, chosen, saved, returnUrl } = submission;
  const { gateway, messages, logger } = dependencies;
  const { deadline } = flow;
  const hasEnded = (): boolean => deadline.signal.aborted;
  const list = dependencies.getList();
  // SECURITY: the form is checked before the card fields are read, so a refusal never costs a card collect.
  const form = await compileConfirmForm(dependencies, {
    list,
    method: {
      paymentMethod: chosen.type,
      category: chosen.category,
      kind: chosen.kind === "method" || chosen.kind === "wallet" ? chosen.row.kind : CARD_ROW.kind,
    },
    saved,
    entered: options.forms,
  });
  if (form.error !== undefined) {
    return { status: "requires_payment_method", payment, error: form.error };
  }
  const collected = await collectMethod(submission, list);
  if (!collected.ok) return { status: "requires_payment_method", payment, error: collected.error };

  if (returnUrl !== undefined) validateReturnUrl(returnUrl, logger);

  const refusal = await wallet?.beforeSend();
  if (refusal !== undefined) return refusal;
  // Recorded only now that the request goes out: a refused or stopped-before-send confirm keeps the previous one.
  dependencies.lastConfirm.category = chosen.category;
  let response = await gateway.confirmPayment(
    toConfirmInput(submission, { list, method: collected.value, writes: form.writes }),
    { signal: deadline.signal },
  );
  if (!response.ok && isOutcomeOpen(response.error)) {
    // The flow already ended (destroyed or past its deadline): nothing left to ask.
    if (hasEnded()) return outcomeUnknown(payment, messages);
    const lost = response.error;
    response = await reconcile(dependencies, deadline);
    if (!response.ok && hasEnded()) return outcomeUnknown(payment, messages);
    if (response.ok && isAwaitingConfirm(response.value.status)) {
      return notConfirmed(response.value, lost, { payment, messages });
    }
  }
  if (!response.ok) return failureResult(response.error, payment, messages);
  return settleUpdate(response.value, {
    actions: {
      gateway,
      host: dependencies.host,
      presenter: dependencies.presenter,
      clock: dependencies.clock,
      logger,
      engineSignal: dependencies.signal,
      apiOrigin: dependencies.apiOrigin,
      urlPolicy: {
        canUseLocalHttp: dependencies.canUseLocalHttp,
        sdkOrigin: dependencies.sdkOrigin,
      },
    },
    flow,
    payment,
    messages,
    category: chosen.category,
    returnUrl,
    onActionRequired: wallet?.onActionRequired,
  });
}

// The confirm request of the chosen method: what the list says about the payment, the form's writes and the customer's tick.
function toConfirmInput(
  { dependencies, options, wallet, chosen, returnUrl }: Submission,
  {
    list,
    method,
    writes,
  }: {
    readonly list: PaymentMethodList | undefined;
    readonly method: ConfirmMethodInput;
    readonly writes: ReturnType<typeof toFormWrites>["writes"];
  },
): Parameters<PaymentsGateway["confirmPayment"]>[0] {
  return {
    method,
    returnUrl,
    browserInfo: dependencies.device.browserInfo(),
    intent: {
      ...(list?.intent ?? DEFAULT_INTENT),
      hasEmail: list?.hasEmail ?? false,
    },
    ...(writes.length > 0 && { form: writes }),
    ...(wallet !== undefined && { collected: wallet.collected }),
    // Without the tick (the headless default) a saved card is only requested through mandate terms (doc 10 §4.3).
    saveConsent: {
      isChecked: options.saveConsent?.isChecked ?? false,
      saveSupport: saveSupportFor(list, chosen.type),
    },
  };
}

function collectMethod(
  { dependencies, wallet, chosen, saved, cvcRef }: Submission,
  list: PaymentMethodList | undefined,
): ReturnType<typeof collectNewCard> {
  // SECURITY: a registry method and a wallet have no card input, so no frame is asked for anything.
  if (chosen.kind === "method") return Promise.resolve(collectRegistryMethod(chosen.row));
  if (wallet !== undefined) return Promise.resolve(collectWalletMethod(wallet));
  const flowId = dependencies.nextId();
  const context = { secureInput: dependencies.secureInput, messages: dependencies.messages };
  if (saved === undefined) return collectNewCard(flowId, context);
  return collectSavedCard(flowId, { saved, cvcRef, list }, context);
}

// SECURITY: once the confirm request was sent, a destroy or the deadline cannot tell whether the payment went
// through, so the answer is "unknown" (do not pay again), never "failed" (doc 14).
function outcomeUnknown(
  payment: PaymentSummary,
  messages: ConfirmDependencies["messages"],
): ConfirmResult {
  return { status: "unknown", payment, error: toOpError("payment_outcome_unknown", messages) };
}

// The request was lost and the payment still waits for a confirm: nothing was declined, so the customer sees why the call
// failed and can press pay again. A first request that lands after all makes the backend refuse the second one (IR_16).
function notConfirmed(
  { status, amount, currency }: PaymentUpdate,
  lost: ApiFailure,
  { payment, messages }: Pick<Submission, "payment"> & Pick<ConfirmDependencies, "messages">,
): ConfirmResult {
  return {
    status: "requires_payment_method",
    payment: { ...payment, status, amount, currency },
    error: failureToOpError(lost, messages),
  };
}

// Only the payment itself settles an open outcome; any other answer leaves it unknown. A payment that still waits for a
// confirm is asked again to the last attempt: the lost request may yet arrive.
async function reconcile(
  { gateway, clock, messages }: ConfirmDependencies,
  deadline: Flow["deadline"],
): Promise<Result<PaymentUpdate, ApiFailure>> {
  const unknown = err({
    kind: "error" as const,
    error: toOpError("payment_outcome_unknown", messages),
  });
  try {
    const retrieved = await retry(
      async (index) => {
        // Without force_sync a `processing` payment returns the stored status, not the connector's.
        const attempt = await gateway.retrievePayment(
          { forceSync: true },
          { signal: deadline.signal },
        );
        if (!attempt.ok && isOutcomeOpen(attempt.error)) throw OUTCOME_OPEN;
        const isLast = index + 1 >= RECONCILE_BACKOFF.maxAttempts;
        if (attempt.ok && isAwaitingConfirm(attempt.value.status) && !isLast) throw OUTCOME_OPEN;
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
    if (deadline.signal.aborted) return unknown;
    if (error !== OUTCOME_OPEN) throw error;
    return unknown;
  }
}

// Throws for a session that cannot confirm, and returns the result a closed session gives without an API call.
function refusedConfirm(
  refusal: StartRefusal,
  payment: PaymentSummary,
  messages: (code: OpErrorCode) => string,
  lastCategory: string | undefined,
): ConfirmResult {
  switch (refusal) {
    case "busy":
    case "refreshing":
    case "sheet":
      throw new IntegrationError(
        "flow_in_progress",
        "confirm(): the previous confirm has not ended.",
      );
    case "destroyed":
      throw new IntegrationError("session_destroyed", "confirm(): the session was destroyed.");
    case "expired":
      return { status: "expired", payment, error: toOpError("session_expired", messages) };
    // A completed payment returns its result again without an API call, so a double click is safe.
    case "completed":
      return toConfirmResult(payment, undefined, messages, lastCategory);
  }
}

// What the confirm pays with. A card is `card` for a new one and for a saved one alike (a saved card is the registry's
// card with a token); a registry method carries its row.
type ChosenMethod =
  | {
      readonly kind: "newCard";
      readonly category: typeof CARD_ROW.category;
      readonly type: typeof CARD_ROW.type;
    }
  | {
      readonly kind: "savedCard";
      readonly category: typeof CARD_ROW.category;
      readonly type: typeof CARD_ROW.type;
      readonly selection: SavedMethodSelection;
    }
  | {
      readonly kind: "method";
      readonly category: string;
      readonly type: string;
      readonly row: RedirectRow;
    }
  | {
      readonly kind: "wallet";
      readonly category: "wallet";
      readonly type: string;
      readonly row: WalletRow;
    };

const NEW_CARD = { kind: "newCard", category: CARD_ROW.category, type: CARD_ROW.type } as const;

// Throws for a type the SDK does not confirm (a card and the registry's rows are the only ones).
function chooseMethod(selection: ConfirmOptions["paymentMethod"]): ChosenMethod {
  if (selection === undefined) return NEW_CARD;
  if ("savedPaymentMethodId" in selection) {
    return { kind: "savedCard", category: CARD_ROW.category, type: CARD_ROW.type, selection };
  }
  if (selection.category === CARD_ROW.category && selection.type === CARD_ROW.type) return NEW_CARD;
  const row = findRedirectRow(selection.category, selection.type);
  if (row === undefined) {
    throw new IntegrationError(
      "unknown_payment_method",
      "confirm(): the payment method type is not supported.",
    );
  }
  return { kind: "method", category: row.category, type: row.type, row };
}

// The result for an explicit new-method choice the session no longer lists (a refresh removed it after the customer
// chose it). A card without an explicit choice keeps its old behaviour: the card fields decide.
function validateListed(
  chosen: ChosenMethod,
  paymentMethods: SessionSnapshot["paymentMethods"],
  payment: PaymentSummary,
  messages: (code: OpErrorCode) => string,
): ConfirmResult | undefined {
  if (chosen.kind !== "method") return undefined;
  const isListed = paymentMethods.some(
    (method) => method.category === chosen.category && method.type === chosen.type,
  );
  if (isListed) return undefined;
  return {
    status: "requires_payment_method",
    payment,
    // Retryable: the customer picks another method.
    error: toOpError("payment_method_unavailable", messages, { isRetryable: true }),
  };
}

// Throws for a card choice with nothing to read the card from. A saved card that needs no security code reads nothing.
function validateCardFields({
  chosen,
  saved,
  cvcRef,
  secureInput,
}: {
  readonly chosen: ChosenMethod;
  readonly saved: SavedPaymentMethod | undefined;
  readonly cvcRef: SecureFieldRef | undefined;
  readonly secureInput: SecureInputProvider | undefined;
}): void {
  if (
    (chosen.kind === "newCard" || chosen.kind === "savedCard") &&
    secureInput === undefined &&
    (saved === undefined || cvcRef !== undefined)
  ) {
    throw new IntegrationError("unknown_payment_method", "confirm(): mount the card fields first.");
  }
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
  type: string,
): PaymentMethodList["paymentMethods"][number]["saveSupport"] {
  return list?.paymentMethods.find((method) => method.type === type)?.saveSupport ?? "no";
}
