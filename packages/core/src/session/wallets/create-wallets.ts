// The engine's wallet side (M3 step 2b): the lazy E3 slot, the sheet a wallet shows and the flow that pays with it.
// Pure decisions live in the files next to this one; this module only wires them to the session.
import type {
  SessionTokenUnavailableReason,
  SessionTokenWallet,
} from "../../api/readers/session-tokens.js";
import { toOpError } from "../../api/map-api-failure.js";
import { timeoutSignal } from "../../lib/async.js";
import type { OpError } from "../../errors/op-error.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import { type ConfirmDeps } from "../confirm.js";
import { mandateOf } from "../forms-engine.js";
import { safe } from "../../telemetry/safe-string.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { ApiFailure } from "../../api/map-api-failure.js";
import { markSensitive, type Sensitive } from "../../lib/sensitive.js";
import { type ChargeTotalFailure, chargeTotal } from "./charge-total.js";
import type { CollectOptions, Confirmation, SheetLabels } from "./google-request.js";
import type { SheetLock } from "./sheet-lock.js";
import { selectEntry } from "./select-entry.js";
import {
  type IssuedSheet,
  RECHECK_TIMEOUT_MS,
  runWalletFlow,
  type WalletFlowInput,
  type WalletFlowOutcome,
  type WalletFlowPort,
} from "./run-wallet-flow.js";
import {
  type AskedContacts,
  type GateReason,
  type SheetPayload,
  WALLET_ADAPTERS,
} from "./wallet-adapters.js";
import { contactNeeds } from "./wallet-contacts.js";
import { createWalletHolds, type ResumeInput } from "./wallet-hold.js";
import { createWalletOrder } from "./wallet-order.js";
import { createWalletTokensSlot, type WalletTokensSlot } from "./wallet-tokens-slot.js";

// Why a wallet cannot be shown. A value, logged as an enum; never an error.
export type WalletUnavailableReason =
  | SessionTokenUnavailableReason
  | ChargeTotalFailure
  | "request_failed"
  | "no_entry"
  // A required form field the sheet cannot fill (a customer field, a country code): asking after payment is too late.
  | "contact_not_collectable"
  | GateReason;

export interface SheetOptions {
  readonly collect?: CollectOptions;
  // Defaults to `auto`. `manual` closes the sheet at the customer's approval and holds the token for `resume`.
  readonly confirmation?: Confirmation;
  readonly labels: SheetLabels;
}

// What the page opens a wallet's sheet with, by wallet (`wallet` is the tag).
export type WalletSheet = SheetPayload & {
  // Every call of `sheet` issues a new one; an authorization answers a sheet built for the current payment data.
  readonly id: string;
  // What the sheet collects, from the flags and the form: not what the customer answered.
  readonly contacts: AskedContacts;
};

// The merchant session of a sheet for `completeMerchantValidation`, or why there is none. A refusal is a value.
export type MerchantSessionResult =
  | { readonly kind: "session"; readonly merchantSession: Readonly<Record<string, unknown>> }
  | { readonly kind: "refused"; readonly error: OpError };

export type WalletSheetResult =
  // E3 and E5 are not answered yet; `subscribe` tells when they are.
  | { readonly status: "pending" }
  | { readonly status: "unavailable"; readonly reason: WalletUnavailableReason }
  | { readonly status: "ready"; readonly sheet: WalletSheet };

// The order a wallet's button asked for, or why there is none. A refusal is a value. SECURITY: the id goes to the wallet's
// own page (W) and nowhere else: not to the merchant page, an event or a log.
type OrderResult =
  | { readonly kind: "order"; readonly orderId: Sensitive<string> }
  | { readonly kind: "refused"; readonly error: OpError };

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

// The merchant validation is one E3 call, answered while Apple's sheet is open (it waits about 30 s).
export const MERCHANT_SESSION_TIMEOUT_MS = 15_000;
// The order is E5 and E9 under one deadline, below the page's own request backstop (25 s). Shorter once the sandbox run
// shows how long PayPal's loading page waits for the order.
export const ORDER_TIMEOUT_MS = 20_000;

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
    // Only this wallet's own E3 call decides: another wallet's answer or failure never changes it.
    if (state.waiting.includes(wallet)) return { status: "pending" };
    if (state.failed.includes(wallet)) return unavailable(wallet, "request_failed");
    const adapter = WALLET_ADAPTERS[wallet];
    const selection = selectEntry(state.tokens, wallet, adapter.entryAction);
    if (!("entry" in selection)) return unavailable(wallet, selection.reason);
    const plan = adapter.plan(selection.entry);
    if (plan === undefined) return unavailable(wallet, "no_entry");
    logger.log("wallet.entry.selected", {
      "openpurchase.wallet.type": safe(wallet),
      candidates: selection.candidates,
    });
    const { quote } = plan;
    const total = chargeTotal(state.payment, quote, snapshot.getState().payment.amount);
    if (!total.ok) return unavailable(wallet, total.error);
    const build = { build: deps.walletEnvironment, publishableKey: deps.publishableKey };
    const refusal = plan.gate(build);
    if (refusal !== undefined) return unavailable(wallet, refusal);
    // The fields the form needs from the customer, so the sheet asks for them now and not after the payment.
    const list = getList();
    const compiled =
      list === undefined
        ? undefined
        : await forms.compile({
            paymentMethod: adapter.row.type,
            category: adapter.row.category,
            experience: adapter.row.wireExperience,
            mandateType: mandateOf(list),
          });
    // E3 and E5 were requested again while the form compiled: this answer is for the old payment.
    if (slot.state() !== state) return { status: "pending" };
    const needs = contactNeeds(compiled?.missing ?? []);
    if (needs === undefined) return unavailable(wallet, "contact_not_collectable");
    const collect = options.collect ?? {};
    // A wallet that hands back no contacts cannot satisfy `collect` or a required contact field: fail closed, now.
    if (!adapter.canFillContacts && (needs.size > 0 || Object.values(collect).includes(true))) {
      return unavailable(wallet, "contact_not_collectable");
    }
    const confirmation = options.confirmation ?? "auto";
    const built = plan.sheet({
      build,
      charge: total.value,
      currency: state.payment.currency,
      needs,
      collect,
      labels: options.labels,
      confirmation,
    });
    const id = nextId();
    issued.set(id, {
      id,
      wallet,
      connector: selection.entry.connector,
      quote,
      charge: total.value,
      confirmation,
      collect,
      order: createWalletOrder(),
      isValidationFailed: false,
    });
    logger.log("wallet.availability", {
      "openpurchase.wallet.type": safe(wallet),
      available: true,
    });
    return { status: "ready", sheet: { ...built.payload, id, contacts: built.contacts } };
  }

  async function merchantSession(
    sheetId: string,
    signal: AbortSignal,
  ): Promise<MerchantSessionResult> {
    const refused = (code: OpErrorCode, isRetryable = true): MerchantSessionResult => ({
      kind: "refused",
      error: toOpError(code, confirm.messages, { isRetryable }),
    });
    const { state } = snapshot.getState();
    if (state === "expired" || state === "completed" || state === "destroyed") {
      return refused("wallet_unavailable", false);
    }
    // An unknown id, or a sheet from before the payment data was refreshed.
    const mine = issued.get(sheetId);
    if (mine === undefined) return refused("wallet_amount_mismatch");
    const pick = WALLET_ADAPTERS[mine.wallet].merchantSession;
    if (pick === undefined) return refused("wallet_unavailable", false);
    const deadline = timeoutSignal(MERCHANT_SESSION_TIMEOUT_MS, { clock: confirm.clock, signal });
    let session: Readonly<Record<string, unknown>> | undefined;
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
      mine.isValidationFailed = true;
      return refused("wallet_setup_failed");
    }
    return { kind: "session", merchantSession: session };
  }

  // The order of one click: E5 against the issued charge, then E9, under one deadline. Every refusal is a value; the wallet's
  // own page learns only that there is no order, the merchant gets the error (the controller reports it).
  async function createOrder(sheetId: string, signal: AbortSignal): Promise<OrderResult> {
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
