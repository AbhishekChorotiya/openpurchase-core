// The input of the E4 confirm request builder.
import type { CardDetails } from "../../../domain/card/card-details.js";
import type { CardFunding } from "../../../domain/card/card-funding.js";
import type { FormWrite, PlannedFieldId } from "../../../forms/types.js";
import type { Sensitive } from "../../../lib/brand.js";
import type { BrowserInfo } from "../../../ports/device.js";
import type { MethodRow } from "../../methods/registry.js";
import type { WalletRow } from "../../methods/wallet-registry.js";

// What Google Pay hands over for the payment itself (its `paymentMethodData` without the contacts), as Google names it.
export interface GooglePayPaymentData {
  readonly type: string;
  readonly description: string;
  readonly info: {
    readonly cardNetwork: string;
    readonly cardDetails: string;
    readonly assuranceDetails?: {
      readonly cardHolderAuthenticated: boolean;
      readonly accountVerified: boolean;
    };
    readonly cardFundingSource?: "CREDIT" | "DEBIT" | "PREPAID" | "UNKNOWN";
  };
  readonly tokenizationData: { readonly type: string; readonly token: string };
}

// What Apple Pay hands over for the payment itself (its `ApplePayPayment.token` without the contacts), as Apple names it.
export interface ApplePayPaymentData {
  // The JSON text of the token's `paymentData`, exactly as the page serialized it.
  readonly paymentData: string;
  readonly paymentMethod: {
    readonly displayName: string;
    readonly network: string;
    readonly type: string;
  };
  readonly transactionIdentifier: string;
}

// What PayPal hands over for the payment: the id of the order the backend created for it.
export interface PaypalPaymentData {
  readonly orderId: string;
}

// The token of a wallet sheet, tagged by wallet: the wallet's row says how it is written into the body.
export type WalletToken =
  | { readonly wallet: "google_pay"; readonly data: GooglePayPaymentData }
  | { readonly wallet: "apple_pay"; readonly data: ApplePayPaymentData }
  | { readonly wallet: "paypal"; readonly data: PaypalPaymentData };

export type ConfirmMethodInput =
  | { readonly kind: "newCard"; readonly card: Sensitive<CardDetails> }
  | {
      readonly kind: "savedCard";
      // `SavedPaymentMethod.id`
      readonly paymentToken: string;
      // The saved card's funding; absent when the backend did not say.
      readonly paymentMethodType: CardFunding | undefined;
      // Present exactly when the saved card requires a security code.
      readonly cvc: Sensitive<string> | undefined;
    }
  // A redirect method of the registry: the body skeleton, type and experience come from its row.
  | { readonly kind: "method"; readonly row: MethodRow }
  // A wallet sheet's result. `connector` is the one the token was created for: only it can decrypt the token.
  | {
      readonly kind: "wallet";
      readonly row: WalletRow;
      readonly connector: string;
      readonly payment: Sensitive<WalletToken>;
    };

// The row of a method that has one: a redirect method or a wallet.
export function rowOf(method: ConfirmMethodInput): MethodRow | WalletRow | undefined {
  return method.kind === "method" || method.kind === "wallet" ? method.row : undefined;
}

// What the intent says about mandates and the customer (E1 `intent_data`).
export interface ConfirmIntentInput {
  // The intent sets up a mandate (`setup_mandate`, `new_mandate` or a mandate payment): the reader decides.
  readonly hasMandate: boolean;
  readonly hasMandatePayment: boolean;
  readonly isGuest: boolean;
  // The intent already carries a customer email: the form must not write root `email` (default false).
  readonly hasEmail?: boolean;
}

export interface ConfirmRequestInput {
  readonly method: ConfirmMethodInput;
  readonly returnUrl: string | undefined;
  readonly browserInfo: BrowserInfo;
  readonly intent: ConfirmIntentInput;
  // Writes from the form engine (sensitive values); absent when nothing was collected.
  readonly form?: readonly FormWrite[];
  // The sheet's contacts the merchant's `collect` asked for, by form field id (sensitive values); a target the form
  // already writes is left to the form.
  readonly collected?: Sensitive<Readonly<Record<PlannedFieldId, string>>>;
  // The "save my card" tick; the method's `saveSupport` comes from the payment methods list.
  readonly saveConsent: {
    readonly isChecked: boolean;
    readonly saveSupport: "yes" | "some-connectors" | "no";
  };
}
