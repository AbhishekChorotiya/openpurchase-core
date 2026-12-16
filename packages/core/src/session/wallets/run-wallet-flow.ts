// The express checkout flow after the sheet delivered a token (ADR-035: an async function; `busy` comes from the
// session events runConfirm already sends). With manual confirmation the sheet is already closed: the token is held
// (HOLD_MS) until the merchant's explicit confirm resumes the flow, and the deadline below starts only then.
// The host's sheet has a time limit and cannot be cancelled once the payment is
// posted, so this flow owns a deadline below it:
// - before the confirm request is sent, the deadline (or a closed link) ends the flow with nothing charged;
// - after it was sent, the sheet is told the outcome is unknown ("do not pay again until checked") and the flow goes on to
//   reconcile and returns the real result, which the caller reports as an event.
import type { PaymentsGateway } from "../../api/payments-gateway.js";
import { toOpError } from "../../api/map-api-failure.js";
import type { GooglePaySheetWire } from "../../api/readers/session-tokens.js";
import { GOOGLE_PAY_ROW } from "../../api/requests/confirm/methods/wallet-registry.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { OpError } from "../../errors/op-error.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../lib/sensitive.js";
import { TimeoutError, timeoutSignal } from "../../lib/async.js";
import { safe } from "../../telemetry/safe-string.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import { type ConfirmDeps, runConfirm, type WalletConfirm } from "../confirm.js";
import { type ChargeTotal, chargeTotal } from "./charge-total.js";
import { collectedWrites } from "./collected-writes.js";
import { contactValues, type GooglePayAuthorization } from "./google-authorization.js";
import { type GooglePayCompletion, googleError, toGoogleCompletion } from "./google-completion.js";
import type { CollectOptions, Confirmation } from "./google-request.js";
import type { SupportedWallet } from "./select-entry.js";
import type { Hold, ResumeInput, WalletHolds } from "./wallet-hold.js";

// Below the host's own 25 s timer and Google's 30 s limit, measured from the authorization's arrival.
export const SHEET_DEADLINE_MS = 20_000;
// The payment is read again right before the request is sent: one attempt, no retries, and a short wait.
export const RECHECK_TIMEOUT_MS = 5_000;
// How long a manual-confirmation authorization waits for the merchant. Ours, unrelated to Google's 30 s (the sheet is
// closed); it stays below the sheet lock's cap so the lock never outlives the hold.
export const HOLD_MS = 60_000;

export interface WalletFlowInput {
  readonly wallet: SupportedWallet;
  // The id of the sheet this authorization answers; only a sheet built for the current payment data is accepted.
  readonly sheetId: string;
  readonly authorization: Sensitive<GooglePayAuthorization>;
}

// What the controller gives the flow: its end of the host link and the ends of the flow it must report.
export interface WalletFlowPort {
  // Answers the host's `wallet.authorize`; the flow calls it at most once.
  reply(completion: GooglePayCompletion): void;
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
  readonly connector: string;
  readonly sheet: GooglePaySheetWire;
  readonly charge: ChargeTotal;
  readonly confirmation: Confirmation;
  readonly collect: CollectOptions;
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
  let isReplied = false;
  const reply = (completion: GooglePayCompletion): void => {
    if (isReplied) return;
    isReplied = true;
    port.reply(completion);
    // Google keeps the sheet open after PAYMENT_DATA_INVALID so the customer can retry, and a merchant confirm must
    // stay refused meanwhile; the sheet's cancel, the link closing or the hold cap end that hold.
    const isRetry =
      completion.transactionState === "ERROR" && completion.error.reason === "PAYMENT_DATA_INVALID";
    if (!isRetry) deps.closeSheet();
  };
  const refuse = (code: OpErrorCode, isRetryable = true): WalletFlowOutcome => {
    reply(googleError(code, messages));
    return { kind: "refused", error: toOpError(code, messages, { isRetryable }) };
  };

  const { state, payment } = snapshot.getState();
  if (state === "destroyed") return refuse("wallet_unavailable", false);
  if (state === "expired") return refuse("session_expired", false);
  if (state === "completed") return refuse("session_completed", false);
  // A card confirm or a refresh holds the session: single flight.
  if (state === "busy" || confirm.isRefreshing()) return refuse("wallet_unavailable");
  const issued = deps.issued(input.sheetId);
  // An unknown id, or a sheet from before the payment data was refreshed.
  if (issued === undefined) return refuse("wallet_amount_mismatch");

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
  if (isManual) {
    const timer = timeoutSignal(HOLD_MS, { clock, signal: port.signal });
    held = deps.holds.begin(timer.signal);
    // A second authorization while one is held: the first keeps its hold and the lock, so this one is answered and dropped.
    if (held === undefined) {
      timer.clear();
      const error = toOpError("wallet_unavailable", messages, { isRetryable: true });
      port.reply(googleError("wallet_unavailable", messages));
      return { kind: "refused", error };
    }
    const startedAt = clock.now();
    logger.log("wallet.hold.started", { "openpurchase.wallet.type": safe(input.wallet) });
    // The sheet is closed and only the host's request waits for this answer; the sheet lock stays open for the hold.
    isReplied = true;
    port.reply({ transactionState: "SUCCESS" });
    port.held(held.id);
    let resumed: ResumeInput | undefined;
    try {
      resumed = await held.resumed;
    } finally {
      timer.clear();
    }
    if (resumed === undefined) {
      const isExpired = timer.signal.reason instanceof TimeoutError;
      held.end();
      deps.closeSheet();
      if (!isExpired) return refuse("wallet_cancelled", false);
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

  const deadline = timeoutSignal(SHEET_DEADLINE_MS, { clock, signal: port.signal });
  // A holder, not a binding: the closures below set it after the checks that read it.
  const sent = { isPosted: false };
  deadline.signal.addEventListener(
    "abort",
    () => {
      reply(googleError(sent.isPosted ? "payment_outcome_unknown" : "network_timeout", messages));
    },
    { once: true },
  );

  // SECURITY: customer data; the sheet's contacts, over which the merchant's `fields` win.
  const sheetValues = contactValues(input.authorization);
  const values =
    resume.fields === undefined
      ? sheetValues
      : markSensitive({ ...revealSensitive(sheetValues), ...revealSensitive(resume.fields) });
  const wallet: WalletConfirm = {
    row: GOOGLE_PAY_ROW,
    connector: issued.connector,
    // SECURITY: the token goes to the confirm body only; the contacts go through the form engine.
    payment: markSensitive(revealSensitive(input.authorization).paymentMethodData),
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
      const total = chargeTotal(current.value, issued.sheet.transaction_info, payment.amount);
      if (!total.ok || total.value.minor !== issued.charge.minor) {
        return stopped("wallet_amount_mismatch");
      }
      if (deadline.signal.aborted) return stopped("network_timeout");
      // Nothing awaits between this check and the request, so the deadline cannot fire in between.
      sent.isPosted = true;
      return undefined;
    },
    onActionRequired: () => {
      reply({ transactionState: "SUCCESS" });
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
    reply(toGoogleCompletion(result, messages));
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
    reply(googleError(code, messages));
    // The merchant's confirm already carries a resumed hold's failure (`held.end(final)`), so it is not reported twice.
    if (isResumed) return { kind: "result", result: final, isResumed };
    return { kind: "refused", error: toOpError(code, messages) };
  } finally {
    deadline.clear();
    held?.end(final);
    // A held authorization kept the lock through the flow: nothing is left to wait for.
    if (isManual) deps.closeSheet();
    port.flow("ended");
  }
}
