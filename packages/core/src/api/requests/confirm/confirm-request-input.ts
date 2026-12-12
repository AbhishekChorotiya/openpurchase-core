// The input of the E4 confirm request builder.
import type { CardDetails } from "../../../domain/index.js";
import type { Sensitive } from "../../../lib/index.js";
import type { BrowserInfo } from "../../../ports/index.js";

export type ConfirmMethodInput =
  | { readonly kind: "newCard"; readonly card: Sensitive<CardDetails> }
  | {
      readonly kind: "savedCard";
      // `SavedPaymentMethod.id`
      readonly paymentToken: string;
      // The saved wire type (`credit` or `debit`); absent when the backend did not say.
      readonly paymentMethodType: string | undefined;
      // Present exactly when the saved card requires a security code.
      readonly cvc: Sensitive<string> | undefined;
    };

// What the intent says about mandates and the customer (E1 `intent_data`).
export interface ConfirmIntentInput {
  readonly paymentType: string | undefined;
  readonly hasMandatePayment: boolean;
  readonly isGuest: boolean;
}

export interface ConfirmRequestInput {
  readonly method: ConfirmMethodInput;
  readonly returnUrl: string | undefined;
  readonly browserInfo: BrowserInfo;
  readonly intent: ConfirmIntentInput;
  // The "save my card" tick; the method's `saveSupport` comes from the payment methods list.
  readonly saveConsent: {
    readonly isChecked: boolean;
    readonly saveSupport: "yes" | "some-connectors" | "no";
  };
}
