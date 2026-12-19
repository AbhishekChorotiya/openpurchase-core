// The express checkout flow after the sheet delivered a token (ADR-035: an async function; `busy` comes from the
// session events runConfirm already sends). With manual confirmation the token is held until the merchant's explicit
// confirm resumes the flow. A wallet whose sheet closes at the approval (`closesAtApproval`) holds it for HOLD_MS and its
// deadline starts at the resume; a wallet whose sheet stays open has ONE budget from the authorization (SHEET_BUDGET_MS)
// that covers the hold, the recheck and the confirm, so the sheet never shows a failure while a charge can still happen.
// The host's sheet has a time limit and cannot be cancelled once the payment is
// posted, so this flow owns a deadline below it:
// - before the confirm request is sent, the deadline (or a closed link) ends the flow with nothing charged;
// - after it was sent, the sheet is told the outcome is unknown ("do not pay again until checked") and the flow goes on to
//   reconcile and returns the real result, which the caller reports as an event.
import type { PaymentsGateway } from "../../api/payments-gateway.js";
import { toOpError } from "../../api/map-api-failure.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { OpError } from "../../errors/op-error.js";
import { markSensitive, revealSensitive } from "../../lib/sensitive.js";
import { TimeoutError, timeoutSignal } from "../../lib/async.js";
import { safe } from "../../telemetry/safe-string.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import { type ConfirmDeps, runConfirm, type WalletConfirm } from "../confirm.js";
import { type ChargeQuote, type ChargeTotal, chargeTotal } from "./charge-total.js";
import { collectedWrites } from "./collected-writes.js";
import { contactFormValues } from "./wallet-contacts.js";
import type { CollectOptions, Confirmation } from "./google-request.js";
import {
  type SheetAnswer,
  type SupportedWallet,
  WALLET_ADAPTERS,
  type WalletAuthorization,
  type WalletCompletion,
} from "./wallet-adapters.js";
import type { Hold, ResumeInput, WalletHolds } from "./wallet-hold.js";
import type { WalletOrder } from "./wallet-order.js";

// Below the host's own 25 s timer and Google's 30 s limit, measured from the authorization's arrival.
export const SHEET_DEADLINE_MS = 20_000;
// The payment is read again right before the request is sent: one attempt, no retries, and a short wait.
export const RECHECK_TIMEOUT_MS = 5_000;
// How long a manual-confirmation authorization waits for the merchant. Ours, unrelated to Google's 30 s (the sheet is
// closed); it stays below the sheet lock's cap so the lock never outlives the hold.
export const HOLD_MS = 60_000;
// A sheet that stays open (Apple's ends within about 30 s of the authorization) gets one budget from the authorization for the
// hold, the recheck and the confirm. The page's backstop sits above it and this is the controller's deadline, below.
export const SHEET_BUDGET_MS = 25_000;

// The id of the sheet this authorization answers; only a sheet built for the current payment data is accepted.
export type WalletFlowInput = WalletAuthorization & { readonly sheetId: string };

// What the controller gives the flow: its end of the host link and the ends of the flow it must report.
export interface WalletFlowPort {
  // Answers the host's `wallet.authorize`; the flow calls it at most once.
  reply(completion: WalletCompletion): void;
  // Aborts when the link to the host closes.
  readonly signal: AbortSignal;
  // Brackets the flow for the loader's navigation gate; `ended` always follows `started`.
  flow(state: "started" | "ended"): void;
  // Manual confirmation: the authorization is held and the merchant may confirm it with `holdId`. Called once the hold
  // is registered.
  held(holdId: string): void;
}

// A refusal happens before anything started (nothing to report as a payment); a result is the confirm's outcome, and
// `isResumed` says a merchant's confirm carries it. `expired` is a hold nobody resumed in time: nothing was charged.
export type WalletFlowOutcome =
  | { readonly kind: "refused"; readonly error: OpError }
  | { readonly kind: "expired" }
  | { readonly kind: "result"; readonly result: ConfirmResult; readonly isResumed: boolean };

// What the sheet the host shows was built from.
export interface IssuedSheet {
  readonly id: string;
  readonly wallet: SupportedWallet;
  readonly connector: string;
  readonly quote: ChargeQuote;
  readonly charge: ChargeTotal;
  readonly confirmation: Confirmation;
  readonly collect: CollectOptions;
  // The order this sheet's button creates (only a wallet with `readOrder` ever starts one).
  readonly order: WalletOrder;
  // Set when the merchant validation of this sheet failed: a payment authorized on it is refused.
  isValidationFailed: boolean;
}

export interface WalletFlowDeps {
  readonly confirm: ConfirmDeps;
  readonly issued: (sheetId: string) => IssuedSheet | undefined;
  // Ends the sheet's hold. Called with the sheet's final answer; a decline that keeps the sheet open keeps the hold.
  readonly closeSheet: () => void;
  readonly holds: WalletHolds;
}

export async function runWalletFlow(
  deps: WalletFlowDeps,
  input: WalletFlowInput,
  port: WalletFlowPort,
): Promise<WalletFlowOutcome> {
  const { confirm } = deps;
  const { snapshot, clock, logger, messages, gateway } = confirm;
  const adapter = WALLET_ADAPTERS[input.wallet];
  const { answer } = adapter;
  let isReplied = false;
  const reply = (given: SheetAnswer): void => {
    if (isReplied) return;
    isReplied = true;
    port.reply(given.completion);
    // A sheet that stays open for another try keeps its hold, and a merchant confirm must stay refused meanwhile; the
    // sheet's cancel, the link closing or the hold cap end that hold.
    if (!given.keepsSheet) deps.closeSheet();
  };
  const refuse = (code: OpErrorCode, isRetryable = true): WalletFlowOutcome => {
    reply(answer.error(code, messages));
    return { kind: "refused", error: toOpError(code, messages, { isRetryable }) };
  };

  const { state, payment } = snapshot.getState();
  if (state === "destroyed") return refuse("wallet_unavailable", false);
  if (state === "expired") return refuse("session_expired", false);
  if (state === "completed") return refuse("session_completed", false);
  // A card confirm or a refresh holds the session: single flight.
  if (state === "busy" || confirm.isRefreshing()) return refuse("wallet_unavailable");
  const issued = deps.issued(input.sheetId);
  // An unknown id, a sheet from before the payment data was refreshed, or one built for another wallet.
  const opened =
    issued?.wallet === input.wallet ? adapter.open(input, issued.order.id()) : undefined;
  if (issued === undefined || opened === undefined) return refuse("wallet_amount_mismatch");
  // The customer authorized a sheet whose merchant validation failed: nothing can be charged on it, and the merchant is told why.
  if (issued.isValidationFailed) return refuse("wallet_setup_failed", false);

  logger.log("wallet.sheet.authorized", { "openpurchase.wallet.type": safe(input.wallet) });
  const isManual = issued.confirmation === "manual";
  // A flow that ends before the request is sent leaves the payment as it was, so the customer may try again.
  const stopped = (code: OpErrorCode): ConfirmResult => ({
    status: "requires_payment_method",
    payment,
    error: toOpError(code, messages, { isRetryable: true }),
  });
  let resume: ResumeInput = {};
  let held: Hold | undefined;
  let isResumed = false;
  // A sheet that stays open runs on one budget from now; one that closed at the approval gets its deadline at the resume.
  const budget = adapter.closesAtApproval
    ? undefined
    : timeoutSignal(SHEET_BUDGET_MS, { clock, signal: port.signal });
  if (isManual) {
    const timer = budget ?? timeoutSignal(HOLD_MS, { clock, signal: port.signal });
    held = deps.holds.begin(timer.signal);
    // A second authorization while one is held: the first keeps its hold and the lock, so this one is answered and dropped.
    if (held === undefined) {
      timer.clear();
      const error = toOpError("wallet_unavailable", messages, { isRetryable: true });
      port.reply(answer.error("wallet_unavailable", messages).completion);
      return { kind: "refused", error };
    }
    const startedAt = clock.now();
    logger.log("wallet.hold.started", { "openpurchase.wallet.type": safe(input.wallet) });
    // A closed sheet is answered now and only the host's request waits for the merchant; the sheet lock stays open for the hold.
    if (adapter.closesAtApproval) {
      isReplied = true;
      port.reply(answer.ok().completion);
    }
    port.held(held.id);
    let resumed: ResumeInput | undefined;
    try {
      resumed = await held.resumed;
    } finally {
      // The budget keeps running into the confirm.
      if (budget === undefined || resumed === undefined) timer.clear();
    }
    if (resumed === undefined) {
      const isExpired = timer.signal.reason instanceof TimeoutError;
      held.end();
      // An open sheet is told now, which ends its lock; a closed one was answered at the approval and its lock ends here.
      if (isReplied) deps.closeSheet();
      else reply(answer.error("wallet_cancelled", messages));
      if (!isExpired) return { kind: "refused", error: toOpError("wallet_cancelled", messages) };
      logger.log("wallet.hold.expired", { "openpurchase.wallet.type": safe(input.wallet) });
      return { kind: "expired" };
    }
    resume = resumed;
    isResumed = true;
    logger.log("wallet.hold.resumed", {
      "openpurchase.wallet.type": safe(input.wallet),
      duration_ms: clock.now() - startedAt,
    });
  }

  const deadline = budget ?? timeoutSignal(SHEET_DEADLINE_MS, { clock, signal: port.signal });
  // A holder, not a binding: the closures below set it after the checks that read it.
  const sent = { isPosted: false };
  deadline.signal.addEventListener(
    "abort",
    () => {
      reply(answer.error(sent.isPosted ? "payment_outcome_unknown" : "network_timeout", messages));
    },
    { once: true },
  );

  // SECURITY: customer data; the sheet's contacts, over which the merchant's `fields` win.
  const sheetValues = contactFormValues(opened.contacts);
  const values =
    resume.fields === undefined
      ? sheetValues
      : markSensitive({ ...revealSensitive(sheetValues), ...revealSensitive(resume.fields) });
  const wallet: WalletConfirm = {
    row: adapter.row,
    connector: issued.connector,
    payment: opened.token,
    async beforeSend() {
      const recheck = timeoutSignal(RECHECK_TIMEOUT_MS, { clock, signal: deadline.signal });
      let current: Awaited<ReturnType<PaymentsGateway["retrievePayment"]>>;
      try {
        current = await gateway.retrievePayment(
          { forceSync: false, isSingleAttempt: true },
          { signal: recheck.signal },
        );
      } finally {
        recheck.clear();
      }
      if (!current.ok) {
        return stopped(
          current.error.kind === "error" ? current.error.error.code : "internal_error",
        );
      }
      const total = chargeTotal(current.value, issued.quote, payment.amount);
      if (!total.ok || total.value.minor !== issued.charge.minor) {
        return stopped("wallet_amount_mismatch");
      }
      if (deadline.signal.aborted) return stopped("network_timeout");
      // Nothing awaits between this check and the request, so the deadline cannot fire in between.
      sent.isPosted = true;
      return undefined;
    },
    onActionRequired: () => {
      reply(answer.onActionRequired());
    },
    collected: (written) => collectedWrites(values, issued.collect, written),
  };

  port.flow("started");
  // What a merchant's confirm that resumed the hold gets.
  let final: ConfirmResult | undefined;
  try {
    const result = await runConfirm(
      confirm,
      { returnUrl: resume.returnUrl, forms: { values } },
      wallet,
    );
    final = result;
    reply(answer.fromResult(result, messages));
    return { kind: "result", result, isResumed: held !== undefined };
  } catch (error) {
    // SECURITY: only the error class name; the message may contain anything.
    logger.log(
      "exception",
      { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
      "ERROR",
    );
    const code = sent.isPosted ? "payment_outcome_unknown" : "internal_error";
    final = sent.isPosted
      ? { status: "unknown", payment, error: toOpError(code, messages) }
      : stopped(code);
    reply(answer.error(code, messages));
    // The merchant's confirm already carries a resumed hold's failure (`held.end(final)`), so it is not reported twice.
    if (isResumed) return { kind: "result", result: final, isResumed };
    return { kind: "refused", error: toOpError(code, messages) };
  } finally {
    deadline.clear();
    held?.end(final);
    // A closed sheet's held authorization kept the lock through the flow: nothing is left to wait for. An open sheet's
    // lock ended with its answer.
    if (isManual && adapter.closesAtApproval) deps.closeSheet();
    port.flow("ended");
  }
}
