// The merchant session of a sheet (Apple Pay): one E3 call for the sheet's wallet, answered while the wallet's own sheet is open.
import { toOpError } from "../../../api/failures/map-api-failure.js";
import type { AppleMerchantSession } from "../../../lib/brand.js";
import type { OpErrorCode } from "../../../errors/codes.js";
import type { OpError } from "../../../errors/op-error.js";
import { timeoutSignal } from "../../../runtime/async.js";
import { safe } from "../../../telemetry/safe-string.js";
import type { ConfirmDependencies } from "../../confirm/confirm.js";
import type { WalletSheets } from "./wallet-sheets.js";
import { WALLET_ADAPTERS } from "../adapters/wallet-adapters.js";

// The merchant session of a sheet for `completeMerchantValidation`, or why there is none. A refusal is a value.
export type MerchantSessionResult =
  | { readonly kind: "session"; readonly merchantSession: AppleMerchantSession }
  | { readonly kind: "refused"; readonly error: OpError };

// The merchant validation is one E3 call, answered while Apple's sheet is open (it waits about 30 s).
export const MERCHANT_SESSION_TIMEOUT_MS = 15_000;

export function createMerchantSession({
  confirm,
  sheets,
}: {
  readonly confirm: ConfirmDependencies;
  readonly sheets: WalletSheets;
}): (sheetId: string, owner: string, signal: AbortSignal) => Promise<MerchantSessionResult> {
  const { logger } = confirm;
  return async (sheetId, owner, signal) => {
    const refused = (code: OpErrorCode, isRetryable = true): MerchantSessionResult => ({
      kind: "refused",
      error: toOpError(code, confirm.messages, { isRetryable }),
    });
    // The sheet is open for a customer who cannot pay now (a flow runs, the session ended, another sheet is in the way).
    const refusal = confirm.gate.check("validate", sheetId);
    if (refusal !== undefined) {
      return refused(
        "wallet_unavailable",
        refusal === "busy" || refusal === "refreshing" || refusal === "sheet",
      );
    }
    // An unknown id, another link's sheet, or a sheet from before the payment data was refreshed.
    const found = sheets.find(sheetId, owner);
    const mine = found?.sheet;
    if (found === undefined || mine === undefined || found.state.type === "closed") {
      return refused("wallet_amount_mismatch");
    }
    // The click this answer belongs to: a late answer must not fail a later click.
    const { clicks } = found.state;
    const pick = WALLET_ADAPTERS[mine.wallet].merchantSession;
    if (pick === undefined) return refused("wallet_unavailable", false);
    const deadline = timeoutSignal(MERCHANT_SESSION_TIMEOUT_MS, { clock: confirm.clock, signal });
    let session: AppleMerchantSession | undefined;
    try {
      // Never retried: a repeat makes the backend call the wallet's server again.
      const answer = await confirm.gateway.loadSessionTokens(
        { wallets: [mine.wallet] },
        { signal: deadline.signal },
      );
      if (answer.ok) session = pick(answer.value, mine.connector);
    } catch (error) {
      // SECURITY: only the error class name; the message may contain anything.
      logger.log(
        "exception",
        { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
        "ERROR",
      );
    } finally {
      deadline.clear();
    }
    logger.log("wallet.merchant_session", {
      "openpurchase.wallet.type": safe(mine.wallet),
      outcome: session === undefined ? "failed" : "ok",
    });
    if (session === undefined) {
      if (sheets.isCurrentClick(sheetId, clicks)) mine.isValidationFailed = true;
      return refused("wallet_setup_failed");
    }
    return { kind: "session", merchantSession: session };
  };
}
