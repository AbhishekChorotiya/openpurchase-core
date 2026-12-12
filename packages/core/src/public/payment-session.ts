// Public types for a payment session.
import type { AvailablePaymentMethod, PaymentSummary } from "../domain/index.js";
import type { OpError } from "../errors/index.js";
import type { Elements } from "./elements.js";

/** Lifecycle state of a session. */
export type SessionState = "ready" | "busy" | "completed" | "expired" | "destroyed";

/** Options of `op.initPaymentSession()`. */
export interface PaymentSessionOptions {
  /** The payment's `client_secret`. Pass exactly one of `clientSecret` and `sdkAuthorization`. */
  readonly clientSecret?: string;
  /** SDK authorization token created by the merchant server. */
  readonly sdkAuthorization?: string;
  /** Aborts loading; `initPaymentSession` then rejects with the abort reason. */
  readonly signal?: AbortSignal;
}

/** Options of `session.confirm()`. */
export interface ConfirmParams {
  /** Where the customer returns after a redirect; overrides the payment's own `returnUrl`. */
  readonly returnUrl?: string;
  /** Stops waiting for the result. The payment may still go through; check it on your server. */
  readonly signal?: AbortSignal;
}

/** Outcome of `session.confirm()`. `error` is set exactly when the payment did not go through. */
export type ConfirmResult =
  | {
      readonly status: "succeeded" | "requires_capture" | "processing";
      readonly payment: PaymentSummary;
      readonly error?: undefined;
    }
  | {
      readonly status: "failed" | "requires_payment_method" | "expired" | "unknown";
      readonly payment: PaymentSummary;
      readonly error: OpError;
    };

/** One payment, with or without UI. Property reads are synchronous snapshots. */
export interface PaymentSession {
  /** Payment id. */
  readonly id: string;
  /** Current lifecycle state. */
  readonly state: SessionState;
  /** Read-only payment data from the server. */
  readonly payment: PaymentSummary;
  /** Payment methods enabled for this payment. */
  readonly paymentMethods: readonly AvailablePaymentMethod[];
  /** Creates the secure input elements (the card element) for this session. */
  elements(): Elements;
  /**
   * Pays with the card the customer entered in the mounted card element.
   * Expected failures (invalid card, decline) come back in `ConfirmResult.error`.
   * @throws IntegrationError `unknown_payment_method` when no card element is mounted, or `flow_in_progress`
   */
  confirm(params?: ConfirmParams): Promise<ConfirmResult>;
  /** Ends the session and removes every frame it created. Safe to call more than once. */
  destroy(): void;
}
