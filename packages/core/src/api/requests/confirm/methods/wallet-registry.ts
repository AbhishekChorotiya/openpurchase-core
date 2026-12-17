// The wallets the SDK confirms from a sheet, keyed like the method rows. Kept apart from `METHOD_ROWS`: that table is the list
// of methods the payment frame confirms without a sheet, so a row here never shows as a form-less tab there.
import type { MethodDimensions } from "../../../../forms/types.js";
import type { PaymentExperienceWire } from "../../../wire/payments.js";

export interface WalletRow {
  /** Backend `payment_method`. */
  readonly category: "wallet";
  /** Backend `payment_method_type`; also the SDK's type name. */
  readonly type: "google_pay" | "apple_pay";
  /** The key under `payment_method_data.wallet` that holds the token. */
  readonly variant: "google_pay" | "apple_pay";
  /** The values the field config knows the wallet by. */
  readonly dimensions: MethodDimensions;
  /** What the field config's `payment_experience` rules match; the body never carries it. */
  readonly wireExperience: PaymentExperienceWire;
}

export const GOOGLE_PAY_ROW: WalletRow = {
  category: "wallet",
  type: "google_pay",
  variant: "google_pay",
  dimensions: { paymentMethod: "Wallet", paymentMethodType: "GooglePay" },
  wireExperience: "invoke_sdk_client",
};

// E1 lists Apple Pay as `invoke_sdk_client`, like Google Pay.
export const APPLE_PAY_ROW: WalletRow = {
  category: "wallet",
  type: "apple_pay",
  variant: "apple_pay",
  dimensions: { paymentMethod: "Wallet", paymentMethodType: "ApplePay" },
  wireExperience: "invoke_sdk_client",
};

const WALLET_ROWS: readonly WalletRow[] = [GOOGLE_PAY_ROW, APPLE_PAY_ROW];

/** The row of a `(category, type)` pair, or none. */
export function findWalletRow(category: string, type: string): WalletRow | undefined {
  return WALLET_ROWS.find((row) => row.category === category && row.type === type);
}
