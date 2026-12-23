// The engine's wallet side (M3 step 2b): the lazy E3 slot, the sheet a wallet shows and the flow that pays with it.
// Pure decisions live in the files next to this one (`wallet-sheet.ts`, `wallet-merchant-session.ts`, `wallet-create-order.ts`,
// `run-wallet-flow.ts`); this module only wires them to the session.
import type { SessionTokenWallet } from "../../../api/readers/session-tokens/session-token-entry.js";
import { toOpError } from "../../../api/failures/map-api-failure.js";
import type { ConfirmResult } from "../../../public/payment-session.js";
import type { ConfirmDependencies } from "../../confirm/confirm.js";
import { safe } from "../../../telemetry/safe-string.js";
import type { ReadableStore } from "../../state/snapshot-store.js";
import type { StartKind, StartRefusal } from "../../state/start-gate.js";
import {
  runWalletFlow,
  type WalletFlowInput,
  type WalletFlowOutcome,
  type WalletFlowPort,
} from "./run-wallet-flow.js";
import { createOrderRequest, type OrderResult } from "./wallet-create-order.js";
import type { ResumeInput } from "../sheet/sheet-machine.js";
import type { WalletSheets } from "./wallet-sheets.js";
import { createMerchantSession, type MerchantSessionResult } from "./wallet-merchant-session.js";
import { createSheetBuilder, type SheetOptions, type WalletSheetResult } from "./wallet-sheet.js";
import { createWalletTokensSlot, type WalletTokensSlot } from "./wallet-tokens-slot.js";

export interface Wallets {
  // Starts E3 and E5 for these wallets on the first call (a card-only page never calls it).
  prepare(wallets: readonly SessionTokenWallet[]): void;
  // Called when E3 and E5 settle or restart; returns the unsubscribe.
  subscribe(listener: () => void): () => void;
  // The sheet is bound to `owner`, the link (one per page instance) that asked: every later call names both, and a sheet of
  // another owner is an unknown sheet.
  sheet(
    wallet: SessionTokenWallet,
    options: SheetOptions,
    owner: string,
  ): Promise<WalletSheetResult>;
  // The host's button was clicked. An open sheet keeps a merchant `confirm()`, a refresh and another wallet's sheet out. A click the
  // session cannot take (busy, ended, another sheet) is only logged (`wallet.sheet.refused`): the vendor sheet is already
  // open on the page, and the authorization meets the same gate.
  openSheet(sheetId: string, owner: string): void;
  // The sheet closed without paying (or the page failed). Ends this sheet's open state and pending order, nothing else; an
  // approved or held authorization is not ended by it, except one whose own sheet is still open (Apple).
  closeSheet(sheetId: string, owner: string, reason: "cancelled" | "failed"): void;
  // The owner's link closed: its sheets are cancelled and forgotten, and a hold of its ends.
  release(owner: string): void;
  // The customer approved. Single flight: refused (as a value) while another sheet, a flow or a refresh is in the way.
  authorize(input: WalletFlowInput, port: WalletFlowPort): Promise<WalletFlowOutcome>;
  // A wallet that validates the merchant (Apple Pay) asks for a fresh session while its sheet opens: one E3 call for this
  // sheet's wallet, never retried, under one deadline. `signal` is the page's link: it aborts the call when the link closes.
  merchantSession(
    sheetId: string,
    owner: string,
    signal: AbortSignal,
  ): Promise<MerchantSessionResult>;
  // The wallet's button was clicked and needs an order for its popup (E9). Occupies the sheet; one order at a time per
  // sheet, a few in all (`MAX_ORDERS_PER_SHEET`). Before E9 the payment is read again (E5) and compared to the issued
  // charge, so the popup never opens for a stale amount. `signal` is the page's link: it aborts the call when the link
  // closes, as does `closeSheet`; a reply that arrives after an abort is ignored.
  createOrder(sheetId: string, owner: string, signal: AbortSignal): Promise<OrderResult>;
  // The merchant's explicit confirm of the held authorization `holdId` (from `port.held`). A value in every case:
  // without that live hold (expired, session destroyed, already resumed) it is `requires_payment_method` with a
  // retryable error.
  resume(holdId: string, input: ResumeInput): Promise<ConfirmResult>;
  // The session's payment list was refreshed: E3 and E5 are read again, only if a wallet asked.
  restart(): void;
  // True while no wallet button can start a payment: the session is busy, refreshing or ended, or a sheet is occupied.
  readonly busy: ReadableStore<boolean>;
  // Whether a start of this kind would be refused now (the controller asks before it collects card fields for a confirm).
  startRefusal(kind: StartKind): StartRefusal | undefined;
  dispose(): void;
}

export function createWallets(dependencies: {
  readonly confirm: ConfirmDependencies;
  readonly sheets: WalletSheets;
  readonly publishableKey: string;
  // Set only by the production build (doc 19); anything else shows the wallets' test sheets.
  readonly walletEnvironment: "production" | "test";
}): Wallets {
  const { confirm, sheets } = dependencies;
  const { snapshot, logger } = confirm;
  const slot: WalletTokensSlot = createWalletTokensSlot({ gateway: confirm.gateway, logger });
  const sheet = createSheetBuilder({
    confirm,
    slot,
    sheets,
    publishableKey: dependencies.publishableKey,
    walletEnvironment: dependencies.walletEnvironment,
  });
  const merchantSession = createMerchantSession({ confirm, sheets });
  const createOrder = createOrderRequest({ confirm, sheets });

  return {
    prepare(wallets) {
      // Nothing is requested for a session that has ended.
      const { state } = snapshot.getState();
      if (state === "expired" || state === "completed" || state === "destroyed") return;
      slot.prepare(wallets);
    },
    subscribe: (listener) => slot.subscribe(listener),
    sheet,
    openSheet(sheetId, owner) {
      const mine = sheets.find(sheetId, owner)?.sheet;
      if (mine === undefined) return;
      logger.log("wallet.sheet.opened", { "openpurchase.wallet.type": safe(mine.wallet) });
      // A click the session cannot take (busy, ended, another sheet) changes nothing; the authorization meets the same gate.
      if (confirm.gate.check("click", sheetId) === undefined)
        sheets.dispatch(sheetId, { type: "click" });
    },
    closeSheet(sheetId, owner, reason) {
      const mine = sheets.find(sheetId, owner)?.sheet;
      if (mine === undefined) return;
      // The popup is gone: a pending order is aborted (its late reply is ignored) and an issued one is spent.
      const refused = sheets.dispatch(sheetId, { type: "cancel" });
      // A cancel during a hold is not the customer's cancel (a second click's popup); it is not logged, as before.
      if (refused !== "held" && reason === "cancelled") {
        logger.log("wallet.sheet.cancelled", { "openpurchase.wallet.type": safe(mine.wallet) });
      }
    },
    release: (owner) => {
      sheets.release(owner);
    },
    authorize: (input, port) => runWalletFlow({ confirm, sheets }, input, port),
    merchantSession,
    createOrder,
    async resume(holdId, input) {
      return (
        (await sheets.resume(holdId, input)) ?? {
          status: "requires_payment_method",
          payment: snapshot.getState().payment,
          error: toOpError("wallet_cancelled", confirm.messages, { isRetryable: true }),
        }
      );
    },
    restart() {
      sheets.invalidate();
      slot.restart();
    },
    busy: confirm.gate.busy,
    startRefusal: (kind) => confirm.gate.check(kind),
    dispose() {
      sheets.dispose();
      slot.dispose();
    },
  };
}
