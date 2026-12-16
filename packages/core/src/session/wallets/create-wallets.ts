// The engine's wallet side (M3 step 2b): the lazy E3 slot, the sheet a wallet shows and the flow that pays with it.
// Pure decisions live in the files next to this one; this module only wires them to the session.
import type {
  SessionTokenUnavailableReason,
  SessionTokenWallet,
} from "../../api/readers/session-tokens.js";
import { toOpError } from "../../api/map-api-failure.js";
import { GOOGLE_PAY_ROW } from "../../api/requests/confirm/methods/wallet-registry.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import { type ConfirmDeps } from "../confirm.js";
import { mandateOf } from "../forms-engine.js";
import { safe } from "../../telemetry/safe-string.js";
import { type ChargeTotalFailure, chargeTotal } from "./charge-total.js";
import { contactNeeds } from "./google-authorization.js";
import {
  buildGoogleRequest,
  type CollectOptions,
  type Confirmation,
  type GooglePayRequest,
  googleEnvironment,
  type SheetLabels,
  sheetContacts,
} from "./google-request.js";
import type { SheetLock } from "./sheet-lock.js";
import { isSupportedWallet, selectEntry, type SupportedWallet } from "./select-entry.js";
import {
  type IssuedSheet,
  runWalletFlow,
  type WalletFlowInput,
  type WalletFlowOutcome,
  type WalletFlowPort,
} from "./run-wallet-flow.js";
import { createWalletHolds, type ResumeInput } from "./wallet-hold.js";
import { createWalletTokensSlot, type WalletTokensSlot } from "./wallet-tokens-slot.js";

// Why a wallet cannot be shown. A value, logged as an enum; never an error.
export type WalletUnavailableReason =
  | SessionTokenUnavailableReason
  | ChargeTotalFailure
  | "request_failed"
  | "no_entry"
  | "unsupported_wallet"
  // A required form field the sheet cannot fill (a customer field, a country code): asking after payment is too late.
  | "contact_not_collectable"
  // PRODUCTION needs the merchant's Google merchant id, which E3 may not carry.
  | "merchant_id_missing";

export interface SheetOptions {
  readonly collect?: CollectOptions;
  // Defaults to `auto`. `manual` closes the sheet at the customer's approval and holds the token for `resume`.
  readonly confirmation?: Confirmation;
  readonly labels: SheetLabels;
}

export interface WalletSheet {
  // Every call of `sheet` issues a new one; an authorization answers a sheet built for the current payment data.
  readonly id: string;
  readonly wallet: SupportedWallet;
  readonly environment: "TEST" | "PRODUCTION";
  readonly request: GooglePayRequest;
  // What the sheet collects, from the flags and the form: not what the customer answered.
  readonly contacts: {
    readonly email: boolean;
    readonly phone: boolean;
    readonly billingAddress: boolean;
    readonly shippingAddress: boolean;
  };
}

export type WalletSheetResult =
  // E3 and E5 are not answered yet; `subscribe` tells when they are.
  | { readonly status: "pending" }
  | { readonly status: "unavailable"; readonly reason: WalletUnavailableReason }
  | { readonly status: "ready"; readonly sheet: WalletSheet };

export interface Wallets {
  // Starts E3 and E5 for these wallets on the first call (a card-only page never calls it).
  prepare(wallets: readonly SessionTokenWallet[]): void;
  // Called when E3 and E5 settle or restart; returns the unsubscribe.
  subscribe(listener: () => void): () => void;
  sheet(wallet: SessionTokenWallet, options: SheetOptions): Promise<WalletSheetResult>;
  // The host's button was clicked / its sheet closed without paying. An open sheet refuses a merchant `confirm()`.
  openSheet(wallet: SupportedWallet): void;
  closeSheet(wallet: SupportedWallet, reason: "cancelled" | "failed"): void;
  authorize(input: WalletFlowInput, port: WalletFlowPort): Promise<WalletFlowOutcome>;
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
  // Set only by the production build (doc 19); anything else shows Google's test sheet.
  readonly walletEnvironment: "production" | "test";
}): Wallets {
  const { confirm, lock } = deps;
  const { snapshot, forms, getList, logger, nextId } = confirm;
  const slot: WalletTokensSlot = createWalletTokensSlot({ gateway: confirm.gateway, logger });
  // By sheet id: every wallet host builds its own sheet. A refresh of the payment data forgets them all.
  const issued = new Map<string, IssuedSheet>();
  const holds = createWalletHolds();

  const unavailable = (wallet: string, reason: WalletUnavailableReason): WalletSheetResult => {
    logger.log("wallet.availability", {
      "openpurchase.wallet.type": safe(wallet),
      available: false,
      reason: safe(reason),
    });
    return { status: "unavailable", reason };
  };

  async function sheet(
    wallet: SessionTokenWallet,
    options: SheetOptions,
  ): Promise<WalletSheetResult> {
    const state = slot.state();
    if (state.status === "idle" || state.status === "pending") return { status: "pending" };
    if (state.status === "unavailable") return unavailable(wallet, "request_failed");
    if (!isSupportedWallet(wallet)) return unavailable(wallet, "unsupported_wallet");
    const selection = selectEntry(state.tokens, wallet);
    if (!("entry" in selection)) return unavailable(wallet, selection.reason);
    const { entry } = selection;
    logger.log("wallet.entry.selected", {
      "openpurchase.wallet.type": safe(wallet),
      candidates: selection.candidates,
    });
    const total = chargeTotal(
      state.payment,
      entry.sheet.transaction_info,
      snapshot.getState().payment.amount,
    );
    if (!total.ok) return unavailable(wallet, total.error);
    const environment = googleEnvironment({
      build: deps.walletEnvironment,
      publishableKey: deps.publishableKey,
    });
    if (environment === "PRODUCTION" && !entry.sheet.merchant_info.merchant_id) {
      return unavailable(wallet, "merchant_id_missing");
    }
    // The fields the form needs from the customer, so the sheet asks for them now and not after the payment.
    const list = getList();
    const compiled =
      list === undefined
        ? undefined
        : await forms.compile({
            paymentMethod: GOOGLE_PAY_ROW.type,
            category: GOOGLE_PAY_ROW.category,
            mandateType: mandateOf(list),
          });
    // E3 and E5 were requested again while the form compiled: this answer is for the old payment.
    if (slot.state() !== state) return { status: "pending" };
    const needs = contactNeeds(compiled?.missing ?? []);
    if (needs === undefined) return unavailable(wallet, "contact_not_collectable");
    const contacts = sheetContacts(entry.sheet, needs, options.collect ?? {});
    const id = nextId();
    const confirmation = options.confirmation ?? "auto";
    issued.set(id, {
      id,
      connector: entry.connector,
      sheet: entry.sheet,
      charge: total.value,
      confirmation,
      collect: options.collect ?? {},
    });
    logger.log("wallet.availability", {
      "openpurchase.wallet.type": safe(wallet),
      available: true,
    });
    return {
      status: "ready",
      sheet: {
        id,
        wallet,
        environment,
        request: buildGoogleRequest({
          sheet: entry.sheet,
          charge: total.value,
          contacts,
          labels: options.labels,
          confirmation,
        }),
        contacts: {
          email: contacts.email,
          phone: contacts.billingPhone || contacts.shippingPhone,
          billingAddress: contacts.billing,
          shippingAddress: contacts.shipping,
        },
      },
    };
  }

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
      lock.close();
      if (reason === "cancelled") {
        logger.log("wallet.sheet.cancelled", { "openpurchase.wallet.type": safe(wallet) });
      }
    },
    authorize: (input, port) =>
      runWalletFlow(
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
      ),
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
      issued.clear();
      slot.restart();
    },
    dispose() {
      holds.drop();
      lock.close();
      slot.dispose();
      issued.clear();
    },
  };
}
