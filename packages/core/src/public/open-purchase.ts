// Public types for the OpenPurchase() entry point.
import type { OpError } from "../errors/op-error.js";
import type {
  PaymentMethodSession,
  PaymentMethodSessionOptions,
} from "./payment-method-session.js";
import type { ConfirmResult, PaymentSession, PaymentSessionOptions } from "./payment-session.js";

/** Page-level options: the same for every payment on the page. */
export interface OpOptions {
  /** Default UI language (BCP 47), or `'auto'` to follow the browser. */
  readonly locale?: string;
  /** API origin; must be one of the SDK build's origins. Defaults from the key's environment. */
  readonly apiBaseUrl?: string;
}

/**
 * Outcome of `op.retrievePayment()`: the payment's current status, or an `error` when it could not be read.
 * @since 0.1.0
 */
export type RetrievePaymentResult =
  | ConfirmResult
  | {
      readonly error: OpError;
      readonly status?: undefined;
      readonly payment?: undefined;
    };

/** Entry point of the SDK, created by `OpenPurchase(publishableKey, options)`. */
export interface OpenPurchase {
  /** Version of the loaded `openpurchase.js`. */
  readonly version: string;
  /**
   * Starts a session for one payment.
   * @throws IntegrationError (rejects) for a malformed or mismatched credential
   */
  initPaymentSession(options: PaymentSessionOptions): Promise<PaymentSession>;
  /**
   * Starts a session that saves one card and returns its token (`tokenize()`), with no payment.
   * @since 0.1.0
   * @throws IntegrationError (rejects) for a malformed or mismatched credential
   */
  initPaymentMethodSession(options: PaymentMethodSessionOptions): Promise<PaymentMethodSession>;
  /**
   * Reads a payment's outcome without a session or any UI, for example after the customer returns from a redirect.
   * @since 0.1.0
   * @throws IntegrationError (rejects) for a malformed or mismatched credential
   * @example
   * ```ts
   * const result = await op.retrievePayment({ clientSecret });
   * ```
   */
  retrievePayment(
    options: { readonly clientSecret: string } | { readonly sdkAuthorization: string },
  ): Promise<RetrievePaymentResult>;
}

/**
 * `window.OpenPurchase`. Synchronous and cheap: validates its input and starts connecting.
 * @throws IntegrationError `invalid_publishable_key`, `invalid_option` or `insecure_context`
 */
export type OpFactory = (publishableKey: string, options?: OpOptions) => OpenPurchase;
