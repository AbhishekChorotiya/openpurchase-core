// The engine's wallet side (M3 step 2b): the lazy E3 slot, the sheet a wallet shows and the flow that pays with it.
// Pure decisions live in the files next to this one (`wallet-sheet.ts`, `wallet-merchant-session.ts`, `wallet-create-order.ts`,
// `run-wallet-flow.ts`); this module only wires them to the session.
import type { SessionTokenWallet } from "../../api/readers/session-tokens/session-token-entry.js";
import { toOpError } from "../../api/map-api-failure.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import { type ConfirmDeps } from "../confirm.js";
import { safe } from "../../telemetry/safe-string.js";
import type { IssuedSheet } from "./run-wallet-flow.js";
import {
  runWalletFlow,
  type WalletFlowInput,
  type WalletFlowOutcome,
  type WalletFlowPort,
} from "./run-wallet-flow.js";
import type { SheetLock } from "./sheet-lock.js";
import { createOrderRequest, type OrderResult } from "./wallet-create-order.js";
import { createWalletHolds, type ResumeInput } from "./wallet-hold.js";
import { createMerchantSession, type MerchantSessionResult } from "./wallet-merchant-session.js";
import { createSheetBuilder, type SheetOptions, type WalletSheetResult } from "./wallet-sheet.js";
import { createWalletTokensSlot, type WalletTokensSlot } from "./wallet-tokens-slot.js";

export interface Wallets {
  // Starts E3 and E5 for these wallets on the first call (a card-only page never calls it).
  prepare(wallets: readonly SessionTokenWallet[]): void;
  // Called when E3 and E5 settle or restart; returns the unsubscribe.
  subscribe(listener: () => void): () => void;
  sheet(wallet: SessionTokenWallet, options: SheetOptions): Promise<WalletSheetResult>;
  // The host's button was clicked / its sheet closed without paying. An open sheet refuses a merchant `confirm()`.
  openSheet(wallet: SessionTokenWallet): void;
  closeSheet(wallet: SessionTokenWallet, reason: "cancelled" | "failed"): void;
  authorize(input: WalletFlowInput, port: WalletFlowPort): Promise<WalletFlowOutcome>;
  // A wallet that validates the merchant (Apple Pay) asks for a fresh session while its sheet opens: one E3 call for this
  // sheet's wallet, never retried, under one deadline. `signal` is the page's link: it aborts the call when the link closes.
  merchantSession(sheetId: string, signal: AbortSignal): Promise<MerchantSessionResult>;
  // The wallet's button was clicked and needs an order for its popup (E9). Takes the sheet lock; one order at a time per
  // sheet, a few in all (`MAX_ORDERS_PER_SHEET`). Before E9 the payment is read again (E5) and compared to the issued
  // charge, so the popup never opens for a stale amount. `signal` is the page's link: it aborts the call when the link
  // closes, as does `closeSheet`; a reply that arrives after an abort is ignored.
  createOrder(sheetId: string, signal: AbortSignal): Promise<OrderResult>;
  // The merchant's explicit confirm of the held authorization `holdId` (from `port.held`). A value in every case:
  // without that live hold (expired, session destroyed, already resumed) it is `requires_payment_method` with a
  // retryable error.
  resume(holdId: string, input: ResumeInput): Promise<ConfirmResult>;
  // The session's payment list was refreshed: E3 and E5 are read again, only if a wallet asked.
  restart(): void;
  dispose(): void;
}

export function createWallets(deps: {
  readonly confirm: ConfirmDeps;
  readonly lock: SheetLock;
  readonly publishableKey: string;
  // Set only by the production build (doc 19); anything else shows the wallets' test sheets.
  readonly walletEnvironment: "production" | "test";
}): Wallets {
  const { confirm, lock } = deps;
  const { snapshot, logger } = confirm;
  const slot: WalletTokensSlot = createWalletTokensSlot({ gateway: confirm.gateway, logger });
  // By sheet id: every wallet host builds its own sheet. A refresh of the payment data forgets them all.
  const issued = new Map<string, IssuedSheet>();
  const holds = createWalletHolds();
  const sheet = createSheetBuilder({
    confirm,
    slot,
    issued,
    publishableKey: deps.publishableKey,
    walletEnvironment: deps.walletEnvironment,
  });
  const merchantSession = createMerchantSession({ confirm, issued });
  const createOrder = createOrderRequest({ confirm, lock, issued, holds });

  return {
    prepare(wallets) {
      // Nothing is requested for a session that has ended.
      const { state } = snapshot.getState();
      if (state === "expired" || state === "completed" || state === "destroyed") return;
      slot.prepare(wallets);
    },
    subscribe: (listener) => slot.subscribe(listener),
    sheet,
    openSheet(wallet) {
      lock.open();
      logger.log("wallet.sheet.opened", { "openpurchase.wallet.type": safe(wallet) });
    },
    closeSheet(wallet, reason) {
      // A second click during a hold is refused; its cancel must not release the held authorization's lock.
      if (holds.isHeld()) return;
      // The popup is gone: a pending order is aborted (its late reply is ignored) and an issued one is spent.
      for (const one of issued.values()) if (one.wallet === wallet) one.order.cancel();
      lock.close();
      if (reason === "cancelled") {
        logger.log("wallet.sheet.cancelled", { "openpurchase.wallet.type": safe(wallet) });
      }
    },
    async authorize(input, port) {
      // The first authorization of an issued order owns it until the flow ends; the id is spent after that.
      const { order } = issued.get(input.sheetId) ?? {};
      const isOwner = order?.claim() === true;
      try {
        return await runWalletFlow(
          {
            confirm,
            issued: (sheetId) => issued.get(sheetId),
            // Another authorization's refusal must not release the lock of a held one.
            closeSheet: () => {
              if (!holds.isHeld()) lock.close();
            },
            holds,
          },
          input,
          port,
        );
      } finally {
        if (isOwner) order.release();
      }
    },
    merchantSession,
    createOrder,
    async resume(holdId, input) {
      return (
        (await holds.resume(holdId, input)) ?? {
          status: "requires_payment_method",
          payment: snapshot.getState().payment,
          error: toOpError("wallet_cancelled", confirm.messages, { isRetryable: true }),
        }
      );
    },
    restart() {
      for (const one of issued.values()) one.order.cancel();
      issued.clear();
      slot.restart();
    },
    dispose() {
      holds.drop();
      lock.close();
      slot.dispose();
      for (const one of issued.values()) one.order.cancel();
      issued.clear();
    },
  };
}
