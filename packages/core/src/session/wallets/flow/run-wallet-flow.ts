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
import type { PaymentsGateway } from "../../../api/gateway/payments.js";
import { toOpError } from "../../../api/failures/map-api-failure.js";
import type { OpErrorCode } from "../../../errors/codes.js";
import type { OpError } from "../../../errors/op-error.js";
import { markSensitive, revealSensitive } from "../../../lib/brand.js";
import { timeoutSignal } from "../../../runtime/async.js";
import { safe } from "../../../telemetry/safe-string.js";
import type { ConfirmResult } from "../../../public/payment-session.js";
import { type ConfirmDependencies, runConfirm, type WalletConfirm } from "../../confirm/confirm.js";
import { chargeTotal } from "../sheet/charge-total.js";
import { collectedContacts } from "../sheet/collected-contacts.js";
import { contactFormValues } from "../sheet/wallet-contacts.js";
import {
  type SheetAnswer,
  WALLET_ADAPTERS,
  type WalletAuthorization,
  type WalletCompletion,
} from "../adapters/wallet-adapters.js";
import type { ResumeInput } from "../sheet/sheet-machine.js";
import { walletStartError } from "./wallet-start-refusal.js";
import type { WalletSheets } from "./wallet-sheets.js";

// Below the host's own 25 s timer and Google's 30 s limit, measured from the authorization's arrival.
export const SHEET_DEADLINE_MS = 20_000;
// The payment is read again right before the request is sent: one attempt, no retries, and a short wait.
export const RECHECK_TIMEOUT_MS = 5_000;
// How long a manual-confirmation authorization waits for the merchant. Ours, unrelated to Google's 30 s (the sheet is
// closed); it stays below the sheet's cap (`MAX_SHEET_HOLD_MS`) so the cap never outlives the hold. Google and PayPal wait
// this long; Apple's sheet is open, so its hold is the shared budget below.
export const HOLD_MS = 60_000;
// The precision of the hold's duration in the telemetry.
const HOLD_TICK_MS = 1_000;
// A sheet that stays open (Apple's ends within about 30 s of the authorization) gets one budget from the authorization for the
// hold, the recheck and the confirm. The page's backstop sits above it and this is the controller's deadline, below.
export const SHEET_BUDGET_MS = 25_000;

// The sheet this authorization answers, and the link that built it; only a sheet of that link, built for the current payment
// data, is accepted.
export type WalletFlowInput = WalletAuthorization & {
  readonly sheetId: string;
  readonly owner: string;
};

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

export interface WalletFlowDependencies {
  readonly confirm: ConfirmDependencies;
  readonly sheets: WalletSheets;
}

export async function runWalletFlow(
  dependencies: WalletFlowDependencies,
  input: WalletFlowInput,
  port: WalletFlowPort,
): Promise<WalletFlowOutcome> {
  const { confirm, sheets } = dependencies;
  const { snapshot, clock, logger, messages, gateway } = confirm;
  const adapter = WALLET_ADAPTERS[input.wallet];
  const { answer } = adapter;
  let isReplied = false;
  // Whether the sheet's last answer leaves it open for another try.
  // A holder, not a binding: `reply` sets it and the exit below reads it.
  const answered = { isSheetKept: false };
  const isLinkClosed = (): boolean => port.signal.aborted;
  const reply = (given: SheetAnswer): void => {
    if (isReplied) return;
    isReplied = true;
    answered.isSheetKept = given.keepsSheet;
    port.reply(given.completion);
  };
  const refuse = (code: OpErrorCode, isRetryable = true): WalletFlowOutcome => {
    reply(answer.error(code, messages));
    return { kind: "refused", error: toOpError(code, messages, { isRetryable }) };
  };

  const { payment } = snapshot.getState();
  // Single flight: the session ended, a card confirm or a refresh runs, or another sheet is in the way.
  const refusal = confirm.gate.check("authorize", input.sheetId);
  if (refusal !== undefined) {
    const { code, isRetryable } = walletStartError(refusal);
    return refuse(code, isRetryable);
  }
  // An unknown id, another link's sheet, a sheet from before the payment data was refreshed, or one built for another wallet.
  const found = sheets.find(input.sheetId, input.owner);
  const issued = found?.sheet;
  // A second authorization while one is approved, held or confirming: the first keeps its sheet, this one is answered and dropped.
  const phase = found?.state.type;
  if (phase === "authorized" || phase === "held" || phase === "confirming") {
    return refuse("wallet_unavailable");
  }
  // SECURITY: the order id is revealed here only, to check that the authorization is for exactly that order.
  const orderId =
    found?.state.type === "open" && found.state.orderId !== undefined
      ? revealSensitive(found.state.orderId)
      : undefined;
  const opened = issued?.wallet === input.wallet ? adapter.open(input, orderId) : undefined;
  if (issued === undefined || opened === undefined) return refuse("wallet_amount_mismatch");
  // The customer authorized a sheet whose merchant validation failed: nothing can be charged on it, and the merchant is told why.
  if (issued.isValidationFailed) return refuse("wallet_setup_failed", false);
  if (sheets.dispatch(issued.id, { type: "authorize" }) !== undefined) {
    return refuse("wallet_unavailable");
  }

  // From here the sheet is `authorized` and leaves it through `finish`, whatever happens below: nothing stays occupied.
  // What a merchant's confirm that resumed the hold gets.
  let final: ConfirmResult | undefined;
  try {
    logger.log("wallet.sheet.authorized", { "openpurchase.wallet.type": safe(input.wallet) });
    const isManual = issued.confirmation === "manual";
    // A flow that ends before the request is sent leaves the payment as it was, so the customer may try again.
    const stopped = (code: OpErrorCode): ConfirmResult => ({
      status: "requires_payment_method",
      payment,
      error: toOpError(code, messages, { isRetryable: true }),
    });
    let resume: ResumeInput = {};
    let isResumed = false;
    // Apple's sheet stays open: its hold is the budget, which goes on into the confirm. Google and PayPal wait HOLD_MS.
    const holdId = isManual
      ? sheets.hold(
          issued.id,
          adapter.closesAtApproval ? HOLD_MS : SHEET_BUDGET_MS,
          !adapter.closesAtApproval,
        )
      : undefined;
    if (isManual && holdId === undefined) return refuse("wallet_unavailable");
    // A sheet that stays open runs on one budget from now; one that closed at the approval gets its deadline at the resume.
    const budget = adapter.closesAtApproval
      ? undefined
      : timeoutSignal(SHEET_BUDGET_MS, { clock, signal: port.signal });
    if (holdId !== undefined) {
      // Elapsed time of the injected clock, counted in ticks: the wall clock can step, a timer's span cannot.
      const waited: { ms: number; handle: unknown } = { ms: 0, handle: undefined };
      const tick = (): void => {
        waited.handle = clock.setTimeout(() => {
          waited.ms += HOLD_TICK_MS;
          tick();
        }, HOLD_TICK_MS);
      };
      tick();
      logger.log("wallet.hold.started", { "openpurchase.wallet.type": safe(input.wallet) });
      // A closed sheet is answered now and only the host's request waits for the merchant.
      if (adapter.closesAtApproval) {
        isReplied = true;
        port.reply(answer.ok().completion);
      }
      // The link closing ends the hold. The wait starts before `port.held`: a resume made from it must not be lost.
      const handleLinkClosed = (): void => {
        sheets.dispatch(issued.id, { type: "release" });
      };
      if (port.signal.aborted) handleLinkClosed();
      else port.signal.addEventListener("abort", handleLinkClosed, { once: true });
      const leaving = sheets.leaveHold(issued.id);
      port.held(holdId);
      const { event } = await leaving;
      clock.clearTimeout(waited.handle);
      port.signal.removeEventListener("abort", handleLinkClosed);
      if (event?.type !== "resume") {
        budget?.clear();
        // An open sheet is told now; a closed one was answered at the approval.
        reply(answer.error("wallet_cancelled", messages));
        if (event?.type !== "hold.due") {
          return { kind: "refused", error: toOpError("wallet_cancelled", messages) };
        }
        logger.log("wallet.hold.expired", { "openpurchase.wallet.type": safe(input.wallet) });
        return { kind: "expired" };
      }
      resume = event.input;
      isResumed = true;
      logger.log("wallet.hold.resumed", {
        "openpurchase.wallet.type": safe(input.wallet),
        duration_ms: waited.ms,
      });
    }

    const deadline = budget ?? timeoutSignal(SHEET_DEADLINE_MS, { clock, signal: port.signal });
    // A holder, not a binding: the closures below set it after the checks that read it.
    const sent = { isPosted: false };
    deadline.signal.addEventListener(
      "abort",
      () => {
        reply(
          answer.error(sent.isPosted ? "payment_outcome_unknown" : "network_timeout", messages),
        );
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
      collected: collectedContacts(values, issued.collect),
    };

    port.flow("started");
    try {
      const result = await runConfirm(
        confirm,
        { returnUrl: resume.returnUrl, forms: { values } },
        wallet,
      );
      final = result;
      reply(answer.fromResult(result, messages));
      return { kind: "result", result, isResumed: holdId !== undefined };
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
      // The merchant's confirm already carries a resumed hold's failure (`finish`), so it is not reported twice.
      if (isResumed) return { kind: "result", result: final, isResumed };
      return { kind: "refused", error: toOpError(code, messages) };
    } finally {
      deadline.clear();
      port.flow("ended");
    }
  } finally {
    // The one exit: the sheet is free again (or open for another try, while its link lives), a resumed merchant confirm is answered.
    sheets.finish(issued.id, answered.isSheetKept && !isLinkClosed(), final);
  }
}
