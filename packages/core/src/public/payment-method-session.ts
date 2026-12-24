// Public types for a payment-method session: the session that saves a customer's card and hands back a token.
import type { OpError } from "../errors/op-error.js";
import type { ElementsOptions } from "./appearance.js";
import type { TokenizationElements } from "./elements.js";
import type { SessionState } from "./payment-session.js";

/**
 * Options of `op.initPaymentMethodSession()`.
 * @since 0.1.0
 */
export interface PaymentMethodSessionOptions {
  /** The SDK authorization your server created for the payment-method session. It is the only credential this session takes. */
  readonly sdkAuthorization: string;
  /** Aborts loading; `initPaymentMethodSession` then rejects with the abort reason. */
  readonly signal?: AbortSignal;
}

/**
 * Options of `session.tokenize()`.
 * @since 0.1.0
 */
export interface TokenizeParams {
  /**
   * The customer's explicit consent to save the card, which you collected on your page. Without it the SDK sends no
   * acceptance and the backend keeps the method only for the session (`storage: 'volatile'`). The SDK never makes consent
   * up and shows no checkbox: the wording the customer agreed to is yours.
   */
  readonly consent?: "accepted";
  /** Stops waiting for the result. The card may still have been stored; check your server. */
  readonly signal?: AbortSignal;
}

/**
 * The card a token stands for. Only what a receipt shows; the number and the security code never come back.
 * @since 0.1.0
 */
export interface TokenizedCard {
  /** Absent when the backend names no network. */
  readonly brand?: string;
  /** The last four digits of the card number: show them so the customer knows which card was saved. */
  readonly last4: string;
  /** Two digits, as the backend returns them. */
  readonly expiryMonth: string;
  /** Four digits, as the backend returns them. */
  readonly expiryYear: string;
}

/**
 * The saved payment method. This is the one place the SDK hands the merchant page a token; it appears in no snapshot,
 * event, log or error.
 * @since 0.1.0
 */
export interface TokenizedPaymentMethod {
  /**
   * The session's payment-method token (`token_…`), to hand to your server. It is not a payment-method id: the backend
   * returns none, so read the saved method on your server with your API key. It is valid for the profile's fulfilment time.
   */
  readonly token: string;
  /** The kind of method; only `card` exists. */
  readonly type: "card";
  /** The card summary: brand, last four digits and expiry. */
  readonly card: TokenizedCard;
  /**
   * `persistent` when the backend keeps the method for the customer; `volatile` when it keeps it only for this session (no
   * `consent` was passed, the profile never persists, or the backend named a storage this SDK does not know).
   */
  readonly storage: "persistent" | "volatile";
}

/**
 * Outcome of `session.tokenize()`. `error` is set exactly when no token came back.
 * @since 0.1.0
 */
export type TokenizeResult =
  | { readonly paymentMethod: TokenizedPaymentMethod; readonly error?: undefined }
  | { readonly error: OpError; readonly paymentMethod?: undefined };

/**
 * What a payment-method session shows, as one value: no token and no card detail. The top level is frozen;
 * `getSnapshot()` returns the same object until something changes.
 * @since 0.1.0
 */
export interface PaymentMethodSessionSnapshot {
  /** Payment-method session id. */
  readonly id: string;
  /** Current lifecycle state. */
  readonly state: SessionState;
}

/** A session that saves one card: mount the card fields, call `tokenize()`, hand the token to your server. */
export interface PaymentMethodSession {
  /** Payment-method session id. */
  readonly id: string;
  /** Current lifecycle state. `completed` after the first successful `tokenize()` (this page only). */
  readonly state: SessionState;
  /**
   * Creates the card elements of this session (the combined card element or the split card fields). A bare call never
   * resets what an earlier `elements({ appearance })` set.
   */
  elements(options?: ElementsOptions): TokenizationElements;
  /**
   * Stores the card in the mounted card fields as a payment method and returns its token.
   * Expected failures (an invalid card, a network failure, an expired session) come back in `TokenizeResult.error`. The
   * security code is sent to the backend with the card (it is a required card field there).
   *
   * - `payment_outcome_unknown` (not retryable): the answer was lost and the method may have been stored; check your server
   *   before trying again, or a second method is stored.
   * - `next_action_unsupported`: the backend asked for a step the SDK does not run. **The method was stored all the same.**
   * - The first success completes the session on this page; a second call resolves `session_completed`. The backend does
   *   not enforce this: a reload or a second tab can store another method until the session expires.
   * @throws IntegrationError `unknown_payment_method` when no card element is mounted, `required_field_missing` when only
   * part of the split card fields is mounted, `flow_in_progress`, or `session_destroyed`
   */
  tokenize(params?: TokenizeParams): Promise<TokenizeResult>;
  /**
   * Reads the session from the server again. A failure keeps the session as it was.
   * @throws IntegrationError `flow_in_progress` while a `tokenize()` or another refresh is running, or `session_destroyed`
   */
  refresh(options?: { readonly signal?: AbortSignal }): Promise<{ readonly error?: OpError }>;
  /**
   * Calls `listener` after every new snapshot, once it is readable with `getSnapshot()`. Returns a function that removes
   * the listener.
   */
  subscribe(listener: () => void): () => void;
  /** The current snapshot. After `destroy()` it has `state: 'destroyed'`. */
  getSnapshot(): PaymentMethodSessionSnapshot;
  /** Fires once when the session expires. A session that is already expired at init emits nothing. */
  on(type: "expire", listener: () => void): () => void;
  /** Ends the session and removes every frame it created. Safe to call more than once. */
  destroy(): void;
}
