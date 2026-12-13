// SessionSnapshot: the public state mirrored to the loader.
import type { PaymentSessionSnapshot } from "../public/payment-session.js";

// SECURITY: no credential, card data or server prefill, and saved methods are masked: this crosses to the host page.
// One definition with the public type, so the two cannot drift.
export type SessionSnapshot = PaymentSessionSnapshot;
