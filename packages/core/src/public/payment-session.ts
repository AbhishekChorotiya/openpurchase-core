// Public types for a payment session.
import type { AvailablePaymentMethod, PaymentSummary } from "../domain/payment.js";
import type { PaymentStatus } from "../domain/payment-status.js";
import type { OpError } from "../errors/op-error.js";
import type { ElementsOptions } from "./appearance.js";
import type { CardFieldElement, Elements } from "./elements.js";
import type { FormErrors, FormSchema, FormValues, FetchFormSchemaOptions } from "./form-schema.js";
import type { PaymentMethodType, SavedPaymentMethod } from "./saved-payment-method.js";

/** Lifecycle state of a session. */
export type SessionState = "ready" | "busy" | "completed" | "expired" | "destroyed";

/**
 * The credential your server created for a payment: exactly one of the two keys. Both names are the payment
 * backend's own.
 * @since 0.1.0
 */
export type SessionCredential =
  | {
      /** The payment's `client_secret`. */
      readonly clientSecret: string;
    }
  | {
      /** SDK authorization token created by the merchant server. */
      readonly sdkAuthorization: string;
    };

/** Options of `op.initPaymentSession()`: one credential, and an optional `signal`. */
export type PaymentSessionOptions = SessionCredential & {
  /** Aborts loading; `initPaymentSession` then rejects with the abort reason. */
  readonly signal?: AbortSignal;
};

/**
 * Pays with a saved card instead of the mounted card fields.
 * @since 0.1.0
 */
export interface PaymentMethodInput {
  /** `SavedPaymentMethod.id` from this session. */
  readonly savedPaymentMethodId: string;
  /** The `cardCvc` element created with the saved card's `brand`. Required when the method's `requiresCvc` is true. */
  readonly cvc?: CardFieldElement;
}

/**
 * Pays with a payment method the customer has not saved, chosen by type.
 * @since 0.1.0
 */
export interface NewPaymentMethodInput {
  /** `AvailablePaymentMethod.type` of an enabled method the SDK supports, e.g. `ideal`. `card` pays with the mounted card fields. */
  readonly type: PaymentMethodType;
  /** Asks to save the method for later; applies only where the method offers it. Defaults to `false`. */
  readonly save?: boolean;
}

/** Options of `session.confirm()`. */
export interface ConfirmParams {
  /**
   * Pays with a saved card or with the method you name; without it, `confirm()` pays with what the mounted payment
   * element shows, or with the mounted card fields.
   */
  readonly paymentMethod?: PaymentMethodInput | NewPaymentMethodInput;
  /** Where the customer returns after a redirect; overrides the payment's own `returnUrl`. */
  readonly returnUrl?: string;
  /**
   * Values for the fields of `fetchFormSchema()`, by field id. Validated again; applies to a new and a saved card.
   * A new card is refused with `field_required` or `field_invalid` when a required field is missing or invalid.
   * @since 0.1.0
   */
  readonly fields?: FormValues;
  /** Stops waiting for the result. The payment may still go through; check it on your server. */
  readonly signal?: AbortSignal;
}

/**
 * Options of `session.handleNextAction()`.
 * @since 0.1.0
 */
export interface HandleNextActionOptions {
  /** Stops waiting for the result. The payment may still go through; check it on your server. */
  readonly signal?: AbortSignal;
}

/** Outcome of `session.confirm()`. `error` is set exactly when the payment did not go through. */
export type ConfirmResult =
  | {
      /** The payment went through, or is on its way. */
      readonly status: "succeeded" | "requires_capture" | "processing";
      /** The payment after the attempt. */
      readonly payment: PaymentSummary;
      /** Absent: the payment did not fail. */
      readonly error?: undefined;
    }
  | {
      /** The payment did not go through; `unknown` means the outcome could not be read. */
      readonly status: "failed" | "requires_payment_method" | "expired" | "unknown";
      /** The payment after the attempt. */
      readonly payment: PaymentSummary;
      /** Why the payment did not go through. */
      readonly error: OpError;
    };

/**
 * What `paymentmethodschange` delivers: the lists after a refresh.
 * @since 0.1.0
 */
export interface PaymentMethodsChangeEvent {
  /** The methods enabled for this payment. */
  readonly paymentMethods: readonly AvailablePaymentMethod[];
  /** The customer's saved methods, masked. */
  readonly savedPaymentMethods: readonly SavedPaymentMethod[];
}

/**
 * What the `error` event delivers: a failure that no call of yours returns, as a value.
 * @since 0.1.0
 */
export interface PaymentSessionErrorEvent {
  /** Its `message` is the SDK's own text for the code, never a customer value or a wallet's text. */
  readonly error: OpError;
}

/**
 * What `statuschange` delivers.
 * @since 0.1.0
 */
export interface PaymentStatusChangeEvent {
  /** The new status. */
  readonly status: PaymentStatus;
  /** The status before the change. */
  readonly previous: PaymentStatus;
}

/**
 * Everything a session shows, as one value. The top level is frozen (the lists and `payment` are not deep-frozen).
 * `getSnapshot()` returns a new object after each snapshot (also on a refresh with equal content) and the same
 * object otherwise.
 * @since 0.1.0
 */
export interface PaymentSessionSnapshot {
  /** Payment id. */
  readonly id: string;
  /** Lifecycle state. */
  readonly state: SessionState;
  /** Read-only payment data from the server. */
  readonly payment: PaymentSummary;
  /** The methods enabled for this payment. */
  readonly paymentMethods: readonly AvailablePaymentMethod[];
  /** The customer's saved methods, masked. */
  readonly savedPaymentMethods: readonly SavedPaymentMethod[];
}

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
  /** The customer's saved payment methods, masked. Empty for a guest or a customer without any. */
  readonly savedPaymentMethods: readonly SavedPaymentMethod[];
  /**
   * The UI factory of this session: `create()` makes the payment, express checkout, address, card and split card
   * field elements, all bound to this session and sharing one appearance and locale.
   * Every call returns the same instance. With `options` it applies them like `elements.update(options)`;
   * without, it leaves the current appearance and locale alone.
   * @throws IntegrationError `invalid_option` when the options are malformed or too large
   */
  elements(options?: ElementsOptions): Elements;
  /**
   * Pays with the method the customer chose in the payment element, the card entered in the mounted card fields,
   * a saved card, or the method `params.paymentMethod` names.
   * Expected failures (invalid card, decline) come back in `ConfirmResult.error`.
   * @throws IntegrationError `unknown_payment_method` when no card or payment element is mounted, the saved id is
   * unknown or the type is not an enabled method the SDK supports, `return_url_required` when a redirect method has
   * no return URL, `required_field_missing` when a card field or a required security code field is missing, or `flow_in_progress`
   */
  confirm(params?: ConfirmParams): Promise<ConfirmResult>;
  /**
   * Continues a payment your server already confirmed and that needs the customer (3DS, a redirect), with the
   * engine of `confirm()`; it shares one flight with `confirm()`. A redirect leaves the page: the promise then never
   * settles, so read the result on your return page with `retrievePayment()`. The return URL is the one your server
   * set on the payment; an unusable one is only dropped from the redirect-mode return, never an error.
   * A payment that is no longer pending resolves its result (`succeeded`, `processing`, `failed`); one that has
   * no method yet resolves `requires_payment_method` with `next_action_not_pending`.
   * Opening the session for a payment in `requires_customer_action` is unverified against the sandbox.
   * @throws IntegrationError `flow_in_progress` when a confirm, a refresh or a wallet sheet has not ended,
   * `session_destroyed` after `destroy()`
   * @since 0.1.0
   */
  handleNextAction(options?: HandleNextActionOptions): Promise<ConfirmResult>;
  /**
   * The fields to render for a payment method of `paymentMethods` (the card or any other listed method), without any UI. Waits for the field configuration (at most 11 s).
   * Call it again after `refresh()`, after `paymentmethodschange` and when the field in `dependsOnCountry` changes;
   * discard a reply that is not the latest request. Returns no fields for an expired or completed session.
   * @since 0.1.0
   * @throws IntegrationError `unknown_payment_method` when the type is not in `paymentMethods`, `session_destroyed`,
   * or `invalid_option` when the options are malformed
   * @example
   * ```ts
   * const schema = await session.fetchFormSchema('card');
   * for (const field of schema.fields) render(field);
   * ```
   */
  fetchFormSchema(
    paymentMethodType: PaymentMethodType,
    options?: FetchFormSchemaOptions,
  ): Promise<FormSchema>;
  /**
   * Checks `values` against the fields of `fetchFormSchema()` and returns every error by field id; empty means valid.
   * Does not check the card fields, so no errors does not mean `confirm()` succeeds. With
   * `savedPaymentMethodId` the errors are advisory.
   * @since 0.1.0
   * @throws IntegrationError `unknown_payment_method`, `session_destroyed` or `invalid_option`
   * @example
   * ```ts
   * const errors = await session.validateForm('card', { email: input.value });
   * ```
   */
  validateForm(
    paymentMethodType: PaymentMethodType,
    values: FormValues,
    options?: Pick<FetchFormSchemaOptions, "savedPaymentMethodId">,
  ): Promise<FormErrors>;
  /**
   * Fetches the payment's methods again, after the merchant changed the payment on its server.
   * A failure keeps the lists you already have.
   * @since 0.1.0
   * Refused, and nothing changes, while a confirm, another refresh or an express wallet sheet is running: an open sheet, an
   * approved payment or a manual-confirmation hold. Wait for it to end (or for the customer to close the sheet) and call again.
   * @throws IntegrationError `flow_in_progress` while a confirm, another refresh or an express wallet sheet or hold is running
   * @example
   * ```ts
   * const { error } = await session.refresh();
   * ```
   */
  refresh(options?: { readonly signal?: AbortSignal }): Promise<{ readonly error?: OpError }>;
  /**
   * Calls `listener` after every new snapshot, once the snapshot is readable with `getSnapshot()`. Shaped for
   * `useSyncExternalStore`: it never calls the listener during `subscribe` and passes no arguments. Works unbound.
   * Returns a function that removes the listener.
   * @since 0.1.0
   */
  subscribe(listener: () => void): () => void;
  /**
   * The current snapshot. After `destroy()` it has `state: 'destroyed'`.
   * @since 0.1.0
   */
  getSnapshot(): PaymentSessionSnapshot;
  /**
   * Fires after a refresh changed the available or saved payment methods. Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(
    type: "paymentmethodschange",
    listener: (change: PaymentMethodsChangeEvent) => void,
  ): () => void;
  /**
   * Fires when a snapshot changed the payment's status. It does not fire at init.
   * Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "statuschange", listener: (change: PaymentStatusChangeEvent) => void): () => void;
  /**
   * Fires once when the session expires. A session that is already expired at init emits nothing.
   * Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "expire", listener: () => void): () => void;
  /**
   * Fires with the result of a payment that no `confirm()` call of yours carries, such as an express wallet payment
   * with `confirmation: 'auto'`; it is the same `ConfirmResult` `confirm()` returns. It does not fire for a payment
   * you confirmed, including a manual wallet payment you finished with the express `approve` event's `confirm()`: that
   * call's promise carries the result. Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "confirmresult", listener: (result: ConfirmResult) => void): () => void;
  /**
   * Fires when something fails in the background and no call of yours can report it, such as a wallet that could not
   * start or a payment that was refused before it began. Carries a code and the SDK's text, never a customer value.
   * Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "error", listener: (event: PaymentSessionErrorEvent) => void): () => void;
  /** Ends the session and removes every frame it created. Safe to call more than once. */
  destroy(): void;
}
