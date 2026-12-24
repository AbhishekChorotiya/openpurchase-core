// The one table of the methods the SDK confirms: the card, the redirect methods and the wallets. A row is keyed by its
// `kind` and `(category, type)` (PayPal has a redirect row and a wallet row), and the payment list's reader sets each
// listed method's kind from it, so no module compares a method name to decide what a method is.
import type { MethodDimensions } from "../../forms/form-contracts.js";
import type { ListedKind } from "../../domain/payment.js";
import type {
  PaymentExperienceWire,
  PaymentMethodDataWire,
  PaymentMethodWire,
} from "../wire/payments.js";

/** The card: new or saved, credit and debit alike. It has no body skeleton or config dimensions of its own. */
export interface CardRow {
  readonly kind: "card";
  /** Backend `payment_method`. */
  readonly category: "card";
  /** The SDK's type name; the backend's `credit` and `debit` are folded into it. */
  readonly type: "card";
  readonly dimensions: undefined;
}

/** A method confirmed without a sheet: the body names it and the browser is redirected. */
export interface RedirectRow {
  readonly kind: "redirect";
  /** Backend `payment_method`. */
  readonly category: Exclude<PaymentMethodWire, "card">;
  /** Backend `payment_method_type`; also the SDK's type name. */
  readonly type: string;
  /** The key under `payment_method_data[category]` that holds the method's data (the spec's variant name). */
  readonly variant: string;
  /** The empty `payment_method_data` of the method: `{ [category]: { [variant]: {} } }`, typed against the wire so a wrong name does not compile. */
  readonly skeleton: Pick<PaymentMethodDataWire, Exclude<PaymentMethodWire, "card">>;
  /** The values the field config knows the method by; copied from the config's own dimension enums, never derived. */
  readonly dimensions: MethodDimensions;
  /** The `payment_experience` the SDK runs, on the wire. */
  readonly wireExperience: PaymentExperienceWire;
  /** Whether the body carries `payment_experience` (the methods the old SDK sent it for; widened only after a sandbox run). */
  readonly sendExperience: boolean;
}

export const CARD_ROW: CardRow = {
  kind: "card",
  category: "card",
  type: "card",
  dimensions: undefined,
};

export const REDIRECT_ROWS: readonly RedirectRow[] = [
  {
    kind: "redirect",
    category: "bank_redirect",
    type: "ideal",
    variant: "ideal",
    skeleton: { bank_redirect: { ideal: {} } },
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Ideal" },
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    kind: "redirect",
    category: "bank_redirect",
    type: "eps",
    variant: "eps",
    skeleton: { bank_redirect: { eps: {} } },
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Eps" },
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    kind: "redirect",
    category: "bank_redirect",
    type: "przelewy24",
    variant: "przelewy24",
    skeleton: { bank_redirect: { przelewy24: {} } },
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Przelewy24" },
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    kind: "redirect",
    category: "pay_later",
    type: "klarna",
    variant: "klarna_redirect",
    skeleton: { pay_later: { klarna_redirect: {} } },
    dimensions: { paymentMethod: "PayLater", paymentMethodType: "Klarna" },
    wireExperience: "redirect_to_url",
    sendExperience: true,
  },
  {
    kind: "redirect",
    category: "pay_later",
    type: "afterpay_clearpay",
    variant: "afterpay_clearpay_redirect",
    skeleton: { pay_later: { afterpay_clearpay_redirect: {} } },
    dimensions: { paymentMethod: "PayLater", paymentMethodType: "AfterpayClearpay" },
    wireExperience: "redirect_to_url",
    sendExperience: true,
  },
  {
    kind: "redirect",
    category: "wallet",
    type: "paypal",
    variant: "paypal_redirect",
    skeleton: { wallet: { paypal_redirect: {} } },
    dimensions: { paymentMethod: "Wallet", paymentMethodType: "Paypal" },
    wireExperience: "redirect_to_url",
    sendExperience: true,
  },
  {
    kind: "redirect",
    category: "wallet",
    type: "ali_pay",
    variant: "ali_pay_redirect",
    skeleton: { wallet: { ali_pay_redirect: {} } },
    // The config's type enum has `AliPayHk` and no `AliPay`: the method has no type context, only its category's.
    dimensions: { paymentMethod: "Wallet", paymentMethodType: undefined },
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    kind: "redirect",
    category: "card_redirect",
    type: "knet",
    variant: "knet",
    skeleton: { card_redirect: { knet: {} } },
    dimensions: { paymentMethod: "CardRedirect", paymentMethodType: "Knet" },
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    kind: "redirect",
    category: "card_redirect",
    type: "benefit",
    variant: "benefit",
    skeleton: { card_redirect: { benefit: {} } },
    dimensions: { paymentMethod: "CardRedirect", paymentMethodType: "Benefit" },
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
];

/** A wallet confirmed from a sheet that runs `invoke_sdk_client`: the sheet's token goes into the body. */
export interface WalletRow {
  readonly kind: "wallet";
  /** Backend `payment_method`. */
  readonly category: "wallet";
  /** Backend `payment_method_type`; also the SDK's type name. */
  readonly type: "google_pay" | "apple_pay" | "paypal";
  /** The key under `payment_method_data.wallet` that holds the token. */
  readonly variant: "google_pay" | "apple_pay" | "paypal_sdk";
  /** The values the field config knows the wallet by. */
  readonly dimensions: MethodDimensions;
  /** What the field config's `payment_experience` rules match. */
  readonly wireExperience: PaymentExperienceWire;
  /** Whether the body carries `payment_experience` (the wallets the old SDK sent it for). */
  readonly sendExperience: boolean;
}

export const GOOGLE_PAY_ROW: WalletRow = {
  kind: "wallet",
  category: "wallet",
  type: "google_pay",
  variant: "google_pay",
  dimensions: { paymentMethod: "Wallet", paymentMethodType: "GooglePay" },
  wireExperience: "invoke_sdk_client",
  sendExperience: false,
};

// E1 lists Apple Pay as `invoke_sdk_client`, like Google Pay.
export const APPLE_PAY_ROW: WalletRow = {
  kind: "wallet",
  category: "wallet",
  type: "apple_pay",
  variant: "apple_pay",
  dimensions: { paymentMethod: "Wallet", paymentMethodType: "ApplePay" },
  wireExperience: "invoke_sdk_client",
  sendExperience: false,
};

// The PayPal button (SDK order id), not the redirect row of `REDIRECT_ROWS`: same `(category, type)`, another experience.
// The backend reads the order id from `payment_method_data.wallet.paypal_sdk.token` and the old SDK sent the experience.
export const PAYPAL_ROW: WalletRow = {
  kind: "wallet",
  category: "wallet",
  type: "paypal",
  variant: "paypal_sdk",
  dimensions: { paymentMethod: "Wallet", paymentMethodType: "Paypal" },
  wireExperience: "invoke_sdk_client",
  sendExperience: true,
};

const WALLET_ROWS: readonly WalletRow[] = [GOOGLE_PAY_ROW, APPLE_PAY_ROW, PAYPAL_ROW];

const sameKey = (category: string, type: string) => (row: { category: string; type: string }) =>
  row.category === category && row.type === type;

/** The redirect row of a `(category, type)` pair, or none: a type alone is ambiguous across categories. */
export const findRedirectRow = (category: string, type: string): RedirectRow | undefined =>
  REDIRECT_ROWS.find(sameKey(category, type));

/** The wallet row of a `(category, type)` pair, or none. */
export const findWalletRow = (category: string, type: string): WalletRow | undefined =>
  WALLET_ROWS.find(sameKey(category, type));

/**
 * What the payment list's method is. The card is decided by its category alone (the backend's `credit` and `debit` fold
 * into it); the others by the exact `(category, type)`. PayPal lists as a redirect: its wallet row is reached only by the
 * wallet button.
 */
export function listedKind(category: string, type: string): ListedKind {
  if (category === CARD_ROW.category) return CARD_ROW.kind;
  if (findRedirectRow(category, type) !== undefined) return "redirect";
  return findWalletRow(category, type) === undefined ? "unsupported" : "wallet";
}
