// The sheet a wallet shows: the wallet's E3 entry, the charge, the fields the form needs, and the sheet the page opens.
import type {
  SessionTokenUnavailableReason,
  SessionTokenWallet,
} from "../../../api/readers/session-tokens/session-token-entry.js";
import type { PaymentUpdate } from "../../../api/readers/payment.js";
import { safe } from "../../../telemetry/safe-string.js";
import type { ConfirmDependencies } from "../../confirm/confirm.js";
import { mandateOf } from "../../form-bridge/forms-engine.js";
import { type ChargeTotalFailure, chargeTotal } from "../sheet/charge-total.js";
import { selectEntry } from "../adapters/select-entry.js";
import type {
  AskedContacts,
  CollectOptions,
  Confirmation,
  SheetLabels,
} from "../sheet/sheet-options.js";
import {
  type GateReason,
  type SheetPayload,
  WALLET_ADAPTERS,
  type WalletAdapter,
} from "../adapters/wallet-adapters.js";
import { contactNeeds } from "../sheet/wallet-contacts.js";
import type { WalletSheets } from "./wallet-sheets.js";
import type { WalletTokensSlot } from "./wallet-tokens-slot.js";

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

export type WalletSheetResult =
  // E3 and E5 are not answered yet; `subscribe` tells when they are.
  | { readonly status: "pending" }
  | { readonly status: "unavailable"; readonly reason: WalletUnavailableReason }
  | { readonly status: "ready"; readonly sheet: WalletSheet };

export function createSheetBuilder({
  confirm,
  slot,
  sheets,
  publishableKey,
  walletEnvironment,
}: {
  readonly confirm: ConfirmDependencies;
  readonly slot: WalletTokensSlot;
  /** Every wallet host builds its own sheet; a sheet issued here is added to it, bound to the link that asked. */
  readonly sheets: WalletSheets;
  readonly publishableKey: string;
  readonly walletEnvironment: "production" | "test";
}): (
  wallet: SessionTokenWallet,
  options: SheetOptions,
  owner: string,
) => Promise<WalletSheetResult> {
  const { snapshot, forms, getList, logger, nextId } = confirm;
  const unavailable = (wallet: string, reason: WalletUnavailableReason): WalletSheetResult => {
    logger.log("wallet.availability", {
      "openpurchase.wallet.type": safe(wallet),
      available: false,
      reason: safe(reason),
    });
    return { status: "unavailable", reason };
  };
  return async (wallet, options, owner) => {
    const state = slot.state();
    const found = findEntryPlan(state, wallet);
    if (found.status === "pending") return { status: "pending" };
    if (found.status === "unavailable") return unavailable(wallet, found.reason);
    const { plan, payment } = found;
    const adapter = WALLET_ADAPTERS[wallet];
    logger.log("wallet.entry.selected", {
      "openpurchase.wallet.type": safe(wallet),
      candidates: found.candidates,
    });
    const { quote } = plan;
    const total = chargeTotal(payment, quote, snapshot.getState().payment.amount);
    if (!total.ok) return unavailable(wallet, total.error);
    const build = { build: walletEnvironment, publishableKey };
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
            kind: adapter.row.kind,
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
      currency: payment.currency,
      needs,
      collect,
      labels: options.labels,
      confirmation,
    });
    const id = nextId();
    const isIssued = sheets.issue(
      {
        id,
        wallet,
        connector: found.connector,
        quote,
        charge: total.value,
        confirmation,
        collect,
        isValidationFailed: false,
      },
      owner,
    );
    // The link closed or the session ended while the sheet was built: nobody is left to show it.
    if (!isIssued) return { status: "pending" };
    logger.log("wallet.availability", {
      "openpurchase.wallet.type": safe(wallet),
      available: true,
    });
    return { status: "ready", sheet: { ...built.payload, id, contacts: built.contacts } };
  };
}

// What E3 and E5 say about one wallet: not answered yet, no sheet and why, or the plan of its own entry with the payment to
// charge.
type EntryAnswer =
  | { readonly status: "pending" }
  | { readonly status: "unavailable"; readonly reason: WalletUnavailableReason }
  | {
      readonly status: "planned";
      readonly plan: NonNullable<ReturnType<WalletAdapter["plan"]>>;
      readonly connector: string;
      // How many entries the wallet could have run with.
      readonly candidates: number;
      readonly payment: PaymentUpdate;
    };

function findEntryPlan(
  state: ReturnType<WalletTokensSlot["state"]>,
  wallet: SessionTokenWallet,
): EntryAnswer {
  if (state.status === "idle" || state.status === "pending") return { status: "pending" };
  if (state.status === "unavailable") return { status: "unavailable", reason: "request_failed" };
  // Only this wallet's own E3 call decides: another wallet's answer or failure never changes it.
  if (state.waiting.includes(wallet)) return { status: "pending" };
  if (state.failed.includes(wallet)) return { status: "unavailable", reason: "request_failed" };
  const adapter = WALLET_ADAPTERS[wallet];
  const selection = selectEntry(state.tokens, wallet, adapter.entryFlow);
  if (!("entry" in selection)) return { status: "unavailable", reason: selection.reason };
  const plan = adapter.plan(selection.entry);
  if (plan === undefined) return { status: "unavailable", reason: "no_entry" };
  return {
    status: "planned",
    plan,
    connector: selection.entry.connector,
    candidates: selection.candidates,
    payment: state.payment,
  };
}
