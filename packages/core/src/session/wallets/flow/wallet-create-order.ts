// The order a wallet's button asks for inside its click (PayPal): E5 against the issued charge, then E9, under one deadline.
import { type ApiFailure, toOpError } from "../../../api/failures/map-api-failure.js";
import type { OpErrorCode } from "../../../errors/codes.js";
import type { OpError } from "../../../errors/op-error.js";
import { timeoutSignal } from "../../../runtime/async.js";
import { markSensitive, type Sensitive } from "../../../lib/brand.js";
import { safe } from "../../../telemetry/safe-string.js";
import type { ConfirmDependencies } from "../../confirm/confirm.js";
import { chargeTotal } from "../sheet/charge-total.js";
import { RECHECK_TIMEOUT_MS } from "./run-wallet-flow.js";
import { WALLET_ADAPTERS } from "../adapters/wallet-adapters.js";
import { walletStartError } from "./wallet-start-refusal.js";
import type { WalletSheets } from "./wallet-sheets.js";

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
  sheets,
}: {
  readonly confirm: ConfirmDependencies;
  readonly sheets: WalletSheets;
}): (sheetId: string, owner: string, signal: AbortSignal) => Promise<OrderResult> {
  const { snapshot, logger } = confirm;
  return async (sheetId, owner, signal) => {
    const refused = (error: OpError): OrderResult => ({ kind: "refused", error });
    const refusedWith = (code: OpErrorCode, isRetryable = true): OrderResult =>
      refused(toOpError(code, confirm.messages, { isRetryable }));
    const { payment } = snapshot.getState();
    // The session ended, a card confirm, a refresh or another sheet holds it: single flight, answered as an authorization is.
    const refusal = confirm.gate.check("order", sheetId);
    if (refusal !== undefined) {
      const { code, isRetryable } = walletStartError(refusal);
      return refusedWith(code, isRetryable);
    }
    // An unknown id, another link's sheet, or a sheet from before the payment data was refreshed.
    const mine = sheets.find(sheetId, owner)?.sheet;
    if (mine === undefined) return refusedWith("wallet_amount_mismatch");
    const { readOrder } = WALLET_ADAPTERS[mine.wallet];
    if (readOrder === undefined) return refusedWith("wallet_unavailable", false);
    const attempt = sheets.beginOrder(sheetId, signal);
    if (attempt === "unknown") return refusedWith("wallet_amount_mismatch");
    // A second request while one is pending, the sheet in use, or the cap: nothing is asked.
    if (typeof attempt === "string") return refusedWith("wallet_unavailable", attempt !== "limit");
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
      const issuedId = markSensitive(orderId);
      if (!attempt.issue(issuedId)) return refusedWith("wallet_cancelled");
      return { kind: "order", orderId: issuedId };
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
    // A refused order ends its attempt; a newer one is not touched.
    if (result.kind === "refused") attempt.fail();
    logger.log("wallet.order", {
      "openpurchase.wallet.type": safe(mine.wallet),
      outcome: safe(result.kind === "order" ? "ok" : result.error.code),
    });
    return result;
  };
}
