// What differs per wallet, declared once (ADR-043): the confirm row, the price the sheet quotes, the contacts it can fill, the
// sheet's request, the token and the answer it gets when the payment ends. The shared flow reads this table and never names
// a wallet. An adapter reads its own wallet's entry and authorization out of the neutral unions and answers `undefined` for
// another wallet's, which the callers have already ruled out.
import type { SessionTokenEntry, SessionTokens } from "../../api/readers/session-tokens.js";
import {
  APPLE_PAY_ROW,
  GOOGLE_PAY_ROW,
  type WalletRow,
} from "../../api/requests/confirm/methods/wallet-registry.js";
import type { WalletToken } from "../../api/requests/confirm/confirm-request-input.js";
import type { OpErrorCode } from "../../errors/codes.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../lib/sensitive.js";
import type { ConfirmResult } from "../../public/payment-session.js";
import { type ApplePayAuthorization, appleContacts, appleToken } from "./apple-authorization.js";
import { type ApplePayCompletion, appleError, toAppleCompletion } from "./apple-completion.js";
import { type ApplePayRequest, appleSheetContacts, buildAppleRequest } from "./apple-request.js";
import type { ChargeQuote, ChargeTotal } from "./charge-total.js";
import { type GooglePayAuthorization, googleContacts } from "./google-authorization.js";
import { googleError, type GooglePayCompletion, toGoogleCompletion } from "./google-completion.js";
import {
  buildGoogleRequest,
  type CollectOptions,
  type Confirmation,
  type GooglePayRequest,
  googleEnvironment,
  type SheetLabels,
  sheetContacts,
} from "./google-request.js";
import type { ContactNeed, WalletContacts } from "./wallet-contacts.js";

type Messages = (code: OpErrorCode) => string;

// The wallet's authorization as the page sent it; the wallet name says which kind of sheet it answers.
export type WalletAuthorization =
  | { readonly wallet: "google_pay"; readonly authorization: Sensitive<GooglePayAuthorization> }
  | { readonly wallet: "apple_pay"; readonly authorization: Sensitive<ApplePayAuthorization> };

// What the page opens a sheet with. Google needs the environment of its script; Apple's session has none.
export type SheetPayload =
  | {
      readonly wallet: "google_pay";
      readonly environment: "TEST" | "PRODUCTION";
      readonly request: GooglePayRequest;
    }
  | { readonly wallet: "apple_pay"; readonly request: ApplePayRequest };

// What the sheet collects, from the flags and the form: not what the customer answered.
export interface AskedContacts {
  readonly email: boolean;
  readonly phone: boolean;
  readonly billingAddress: boolean;
  readonly shippingAddress: boolean;
}

export type WalletCompletion = GooglePayCompletion | ApplePayCompletion;

// An answer to the sheet and whether the sheet stays open after it, so the customer can try another card.
export interface SheetAnswer {
  readonly completion: WalletCompletion;
  readonly keepsSheet: boolean;
}

// Why an entry cannot run in this build.
export type GateReason = "merchant_id_missing" | "recurring_unsupported" | "incomplete";

// Everything one E3 entry decides about its sheet.
interface EntryPlan {
  /** What the entry quotes as the sheet's total. */
  readonly quote: ChargeQuote;
  /** Why the entry cannot run here, if it cannot. */
  gate(build: BuildInfo): GateReason | undefined;
  /** The sheet's request, and what it asks the customer for. */
  sheet(input: {
    readonly build: BuildInfo;
    readonly charge: ChargeTotal;
    readonly needs: ReadonlySet<ContactNeed>;
    readonly collect: CollectOptions;
    readonly labels: SheetLabels;
    readonly confirmation: Confirmation;
  }): { readonly payload: SheetPayload; readonly contacts: AskedContacts };
}

interface BuildInfo {
  readonly build: "production" | "test";
  readonly publishableKey: string;
}

export interface WalletAdapter {
  readonly row: WalletRow;
  /** The plan of this wallet's own entry. */
  plan(entry: SessionTokenEntry): EntryPlan | undefined;
  /** The authorization's contacts as the neutral shape, and its token without them. */
  open(input: WalletAuthorization):
    | {
        readonly contacts: Sensitive<WalletContacts>;
        readonly token: Sensitive<WalletToken>;
      }
    | undefined;
  /**
   * Whether the sheet closes when the customer approves (Google: the token is then free to wait for a manual confirm) or stays
   * open until the payment ends (Apple: its session must be completed within about 30 s). An open sheet gets one budget
   * from the authorization for everything after it; a closed one gets a separate hold and, after it, the deadline.
   */
  readonly closesAtApproval: boolean;
  /** A fresh merchant session of the issued connector out of a new E3 answer; only a wallet that validates the merchant has it. */
  readonly merchantSession?:
    | ((tokens: SessionTokens, connector: string) => Readonly<Record<string, unknown>> | undefined)
    | undefined;
  readonly answer: {
    ok(): SheetAnswer;
    error(code: OpErrorCode, messages: Messages): SheetAnswer;
    fromResult(result: ConfirmResult, messages: Messages): SheetAnswer;
    /** The payment goes on without the sheet (3DS). */
    onActionRequired(): SheetAnswer;
  };
}

const googlePay: WalletAdapter = {
  row: GOOGLE_PAY_ROW,
  plan(entry) {
    if (entry.wallet !== "google_pay") return undefined;
    const { sheet } = entry;
    return {
      quote: {
        totalPrice: sheet.transaction_info.total_price,
        currencyCode: sheet.transaction_info.currency_code,
      },
      gate(build) {
        // PRODUCTION needs the merchant's Google merchant id, which E3 may not carry.
        return googleEnvironment(build) === "PRODUCTION" && !sheet.merchant_info.merchant_id
          ? "merchant_id_missing"
          : undefined;
      },
      sheet({ build, charge, needs, collect, labels, confirmation }) {
        const contacts = sheetContacts(sheet, needs, collect);
        return {
          payload: {
            wallet: "google_pay",
            environment: googleEnvironment(build),
            request: buildGoogleRequest({ sheet, charge, contacts, labels, confirmation }),
          },
          contacts: {
            email: contacts.email,
            phone: contacts.billingPhone || contacts.shippingPhone,
            billingAddress: contacts.billing,
            shippingAddress: contacts.shipping,
          },
        };
      },
    };
  },
  open: (input) =>
    input.wallet === "google_pay"
      ? {
          contacts: googleContacts(input.authorization),
          // SECURITY: the token goes to the confirm body only; the contacts go through the form engine.
          token: markSensitive({
            wallet: "google_pay",
            data: revealSensitive(input.authorization).paymentMethodData,
          }),
        }
      : undefined,
  closesAtApproval: true,
  answer: {
    ok: () => ({ completion: { transactionState: "SUCCESS" }, keepsSheet: false }),
    error: (code, messages) => ({ completion: googleError(code, messages), keepsSheet: false }),
    fromResult(result, messages) {
      const completion = toGoogleCompletion(result, messages);
      // PAYMENT_DATA_INVALID keeps Google's sheet open.
      return {
        completion,
        keepsSheet:
          completion.transactionState === "ERROR" &&
          completion.error.reason === "PAYMENT_DATA_INVALID",
      };
    },
    onActionRequired: () => ({ completion: { transactionState: "SUCCESS" }, keepsSheet: false }),
  },
};

const applePay: WalletAdapter = {
  row: APPLE_PAY_ROW,
  plan(entry) {
    if (entry.wallet !== "apple_pay") return undefined;
    const wire = entry.paymentRequest;
    return {
      quote: { totalPrice: wire.total.amount, currencyCode: wire.currency_code },
      gate() {
        // A recurring request needs a newer session version and its own sheet items; it is not modelled, so it fails closed.
        if (
          wire.recurring_payment_request !== undefined &&
          wire.recurring_payment_request !== null
        ) {
          return "recurring_unsupported";
        }
        return wire.country_code === "" || !wire.supported_networks?.length
          ? "incomplete"
          : undefined;
      },
      sheet({ charge, needs, collect, labels }) {
        const contacts = appleSheetContacts(wire, needs, collect);
        return {
          payload: {
            wallet: "apple_pay",
            request: buildAppleRequest({ wire, charge, contacts, labels }),
          },
          contacts,
        };
      },
    };
  },
  open: (input) =>
    input.wallet === "apple_pay"
      ? {
          contacts: appleContacts(input.authorization),
          token: markSensitive({ wallet: "apple_pay", data: appleToken(input.authorization) }),
        }
      : undefined,
  // The sheet shows the real result: no early success tick before a charge (m3 step 3 decision 4).
  closesAtApproval: false,
  // E3 creates the session for the page's host at the click, so the entry of the click's own call is the one that counts.
  merchantSession: (tokens, connector) => {
    const entry = tokens.entries.find(
      (one) => one.wallet === "apple_pay" && one.connector === connector,
    );
    return entry?.wallet === "apple_pay" ? entry.merchantSession : undefined;
  },
  answer: {
    ok: () => ({ completion: { status: "success" }, keepsSheet: false }),
    // A decline closes the sheet: whether Apple's lets the customer retry is unverified (device test T7).
    error: (code, messages) => ({ completion: appleError(code, messages), keepsSheet: false }),
    fromResult: (result, messages) => ({
      completion: toAppleCompletion(result, messages),
      keepsSheet: false,
    }),
    // See `toAppleCompletion`: success, because the payment is still going on.
    onActionRequired: () => ({ completion: { status: "success" }, keepsSheet: false }),
  },
};

export const WALLET_ADAPTERS = {
  google_pay: googlePay,
  apple_pay: applePay,
} as const satisfies Record<string, WalletAdapter>;

// The wallets this SDK has a sheet runtime for.
export type SupportedWallet = keyof typeof WALLET_ADAPTERS;

export const isSupportedWallet = (wallet: string): wallet is SupportedWallet =>
  Object.hasOwn(WALLET_ADAPTERS, wallet);
