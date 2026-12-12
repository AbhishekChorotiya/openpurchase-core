// SessionSnapshot: the public state mirrored to the loader.
import type { AvailablePaymentMethod, PaymentSummary } from "../domain/index.js";
import type { SavedPaymentMethod, SessionState } from "../public/index.js";

// SECURITY: no credential, card data or server prefill, and saved methods are masked: this crosses to the host page.
export interface SessionSnapshot {
  readonly id: string;
  readonly state: SessionState;
  readonly payment: PaymentSummary;
  readonly paymentMethods: readonly AvailablePaymentMethod[];
  readonly savedPaymentMethods: readonly SavedPaymentMethod[];
}
