// The order a wallet's button asks for inside its click (PayPal): E5 against the issued charge, then E9, under one deadline.
import { type ApiFailure, toOpError } from "../../api/map-api-failure.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { OpError } from "../../errors/op-error.js";
import { timeoutSignal } from "../../lib/async.js";
import { markSensitive, type Sensitive } from "../../lib/sensitive.js";
import { safe } from "../../telemetry/safe-string.js";
import type { ConfirmDeps } from "../confirm.js";
import { chargeTotal } from "./charge-total.js";
import { RECHECK_TIMEOUT_MS, type IssuedSheet } from "./run-wallet-flow.js";
import type { SheetLock } from "./sheet-lock.js";
import { WALLET_ADAPTERS } from "./wallet-adapters.js";
import type { WalletHolds } from "./wallet-hold.js";

// The order a wallet's button asked for, or why there is none. A refusal is a value. SECURITY: the id goes to the wallet's
// own page (W) and nowhere else: not to the merchant page, an event or a log.
export type OrderResult =
  | { readonly kind: "order"; readonly orderId: Sensitive<string> }
  | { readonly kind: "refused"; readonly error: OpError };

// The order is E5 and E9 under one deadline, below the page's own request backstop (25 s). Shorter once the sandbox run
// shows how long PayPal's loading page waits for the order.
export const ORDER_TIMEOUT_MS = 20_000;

// The order of one click: E5 against the issued charge, then E9, under one deadline. Every refusal is a value; the wallet's
// own page learns only that there is no order, the merchant gets the error (the controller reports it).
export function createOrderRequest({
  confirm,
  lock,
  issued,
  holds,
}: {
  readonly confirm: ConfirmDeps;
  readonly lock: SheetLock;
  readonly issued: ReadonlyMap<string, IssuedSheet>;
  readonly holds: WalletHolds;
}): (sheetId: string, signal: AbortSignal) => Promise<OrderResult> {
  const { snapshot, logger } = confirm;
  return async (sheetId, signal) => {
    const refused = (error: OpError): OrderResult => ({ kind: "refused", error });
    const refusedWith = (code: OpErrorCode, isRetryable = true): OrderResult =>
      refused(toOpError(code, confirm.messages, { isRetryable }));
    const { state, payment } = snapshot.getState();
    if (state === "expired" || state === "completed" || state === "destroyed") {
      return refusedWith("wallet_unavailable", false);
    }
    // A card confirm, a refresh or a held approval holds the session: single flight.
    if (state === "busy" || confirm.isRefreshing() || holds.isHeld()) {
      return refusedWith("wallet_unavailable");
    }
    // An unknown id, or a sheet from before the payment data was refreshed.
    const mine = issued.get(sheetId);
    if (mine === undefined) return refusedWith("wallet_amount_mismatch");
    const { readOrder } = WALLET_ADAPTERS[mine.wallet];
    if (readOrder === undefined) return refusedWith("wallet_unavailable", false);
    const attempt = mine.order.begin(signal);
    if (attempt === "busy") return refusedWith("wallet_unavailable");
    if (attempt === "limit") return refusedWith("wallet_unavailable", false);
    lock.open();
    const deadline = timeoutSignal(ORDER_TIMEOUT_MS, {
      clock: confirm.clock,
      signal: attempt.signal,
    });
    const failure = (failed: ApiFailure): OpError =>
      failed.kind === "error"
        ? failed.error
        : toOpError("wallet_setup_failed", confirm.messages, { isRetryable: false });
    // A cancel, a closed link or the deadline: nothing more is asked, whatever comes back is ignored, no order is kept.
    const stopped = (): OrderResult | undefined =>
      deadline.signal.aborted
        ? refusedWith(attempt.signal.aborted ? "wallet_cancelled" : "network_timeout")
        : undefined;
    const read = async (): Promise<OrderResult> => {
      const before = stopped();
      if (before !== undefined) return before;
      // The amount may have changed since the sheet: the order is made for the payment as it is now, and only if that is
      // the charge the sheet was issued for.
      const recheck = timeoutSignal(RECHECK_TIMEOUT_MS, {
        clock: confirm.clock,
        signal: deadline.signal,
      });
      let current: Awaited<ReturnType<typeof confirm.gateway.retrievePayment>>;
      try {
        current = await confirm.gateway.retrievePayment(
          { forceSync: false, isSingleAttempt: true },
          { signal: recheck.signal },
        );
      } finally {
        recheck.clear();
      }
      const afterRecheck = stopped();
      if (afterRecheck !== undefined) return afterRecheck;
      if (!current.ok) return refused(failure(current.error));
      const total = chargeTotal(current.value, mine.quote, payment.amount);
      if (!total.ok || total.value.minor !== mine.charge.minor) {
        return refusedWith("wallet_amount_mismatch");
      }
      // Never retried: a repeat makes the backend create another order.
      const answer = await confirm.gateway.postSessionTokens(
        { wallet: mine.wallet },
        { signal: deadline.signal },
      );
      const afterOrder = stopped();
      if (afterOrder !== undefined) return afterOrder;
      if (!answer.ok) return refused(failure(answer.error));
      const orderId = readOrder(answer.value);
      if (orderId === undefined) return refusedWith("wallet_setup_failed", false);
      if (!attempt.issue(orderId)) return refusedWith("wallet_cancelled");
      return { kind: "order", orderId: markSensitive(orderId) };
    };
    let result: OrderResult;
    try {
      result = await read();
    } catch (error) {
      // SECURITY: only the error class name; the message may contain anything.
      logger.log(
        "exception",
        { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
        "ERROR",
      );
      result = refusedWith("internal_error");
    } finally {
      deadline.clear();
    }
    if (result.kind === "refused") {
      // A newer order owns the lock now: only the current attempt closes it.
      if (attempt.fail() && !holds.isHeld()) lock.close();
    }
    logger.log("wallet.order", {
      "openpurchase.wallet.type": safe(mine.wallet),
      outcome: safe(result.kind === "order" ? "ok" : result.error.code),
    });
    return result;
  };
}
