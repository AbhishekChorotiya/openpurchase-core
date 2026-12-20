// SessionSnapshot: the public state mirrored to the loader.
import type { ListedMethod } from "../../domain/payment.js";
import type { PaymentSessionSnapshot } from "../../public/payment-session.js";

// SECURITY: no credential, card data or server prefill, and saved methods are masked: this crosses to the host page.
// The public type with each listed method's `kind` added: the controller reads it, and the link to the host page strips it.
export type SessionSnapshot = Omit<PaymentSessionSnapshot, "paymentMethods"> & {
  readonly paymentMethods: readonly ListedMethod[];
};
