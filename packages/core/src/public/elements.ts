// Public types for card elements (the card element and the split card fields) and their factory.
import type { OpErrorCode } from "../errors/codes.js";
import type { ElementsOptions } from "./appearance.js";
import type { CardBrand } from "../domain/card/card-brand.js";
import type { ConfirmResult } from "./payment-session.js";
import type { FieldId, FormValues } from "./form-schema.js";
import type { PaymentMethodType } from "./saved-payment-method.js";

/** Anything that can be mounted into: an `HTMLElement` is assignable. Keeps core free of the DOM lib. */
export interface MountTarget {
  /** DOM `Node.nodeType`; an element node is `1`. */
  readonly nodeType: number;
}

/**
 * Options shared by every card field.
 * @since 0.1.0
 */
export interface CardFieldOptions {
  /** Text shown while the field is empty. */
  readonly placeholder?: string;
  /** Shows the field but ignores input. */
  readonly disabled?: boolean;
  /** Moves focus to the next field when this one is complete. Defaults to `true`. */
  readonly autoAdvance?: boolean;
}

/**
 * Options of `elements.create('cardNumber')`.
 * @since 0.1.0
 */
export interface CardNumberOptions extends CardFieldOptions {
  /** Shows the card brand icon inside the field. Defaults to `true`. */
  readonly showBrandIcon?: boolean;
}

/** Options of `elements.create('card')`. Adding options to the card element is not breaking. */
export interface CardElementOptions extends CardFieldOptions {
  /** Shows the card brand icon inside the field. Defaults to `true`. */
  readonly showBrandIcon?: boolean;
}

/**
 * Options of `elements.create('cardCvc')`.
 * @since 0.1.0
 */
export interface CardCvcOptions extends CardFieldOptions {
  /** Makes this a saved-card security code field that expects this brand's code length. */
  readonly brand?: CardBrand;
}

/**
 * Payload of a card field's `change` event. Never contains card values or the BIN.
 * @since 0.1.0
 */
export interface CardFieldChangeEvent {
  /** True when the field's value is valid (every field, for the combined card element). */
  readonly complete: boolean;
  /** True when the field is empty (every field, for the combined card element). */
  readonly empty: boolean;
  /** Detected card network, once enough digits are typed. Only `card` and `cardNumber` set it. */
  readonly brand?: CardBrand;
  /** First visible validation problem, if any. */
  readonly error?: { readonly code: OpErrorCode; readonly message: string };
}

/** Payload of the card element's `change` event. */
export type CardElementChangeEvent = CardFieldChangeEvent;

/**
 * What `update()` accepts for options type `T`: every creation option except the create-only keys `TCreateOnly`,
 * each optional. A key set to `undefined` goes back to its default.
 */
export type ElementUpdateOptions<T, TCreateOnly extends keyof T = never> = {
  readonly [K in Exclude<keyof T, TCreateOnly>]?: T[K] | undefined;
};

/**
 * Options of `update()` on the split card fields without `showBrandIcon`.
 * @since 0.1.0
 */
export type CardFieldUpdateOptions = ElementUpdateOptions<CardFieldOptions>;

/**
 * Options of `update()` on the `cardNumber` field.
 * @since 0.1.0
 */
export type CardNumberUpdateOptions = ElementUpdateOptions<CardNumberOptions>;

/**
 * Options of `update()` on the combined card element.
 * @since 0.1.0
 */
export type CardElementUpdateOptions = ElementUpdateOptions<CardElementOptions>;

/**
 * A field rendered in an SDK-origin iframe.
 * @since 0.1.0
 */
export interface OpElement<TChange, TUpdate> {
  /**
   * Shows the element inside `target`.
   * @param target - a CSS selector or an element
   * @throws IntegrationError `mount_target_not_found` or `element_destroyed`
   */
  mount(target: string | MountTarget): void;
  /** Removes the element from the page and clears what the customer typed. `mount()` shows it again, empty. */
  unmount(): void;
  /** Removes the element for good, so the session can create another. */
  destroy(): void;
  /**
   * Changes the options without recreating the element, so what the customer typed stays. An omitted key stays
   * as it is, a key set to `undefined` goes back to its default, and `{}` does nothing. `brand` cannot change:
   * create the element again. Before `mount()` it sets the options of the next mount. The combined `card`
   * element ignores `placeholder` and `autoAdvance`, as it does at creation. `placeholder: ''` hides the default
   * placeholder. Setting `disabled` keeps the typed value.
   * @since 0.1.0
   * @throws IntegrationError `invalid_option` for an unknown key, a wrong type, `brand` or an option this element
   * type does not have, `element_destroyed` after `destroy()`
   * @example
   * ```ts
   * element.update({ placeholder: 'Card number', disabled: false });
   * ```
   */
  update(options: TUpdate): void;
  /**
   * Moves focus into the field. Does nothing while the element is disabled or not yet interactive.
   * @since 0.1.0
   */
  focus(): void;
  /**
   * Removes focus from the field.
   * @since 0.1.0
   */
  blur(): void;
  /**
   * Empties the field and its validation error. Calling it during `confirm()` is your responsibility.
   * @since 0.1.0
   */
  clear(): void;
  /** Fires once the fields are interactive. Returns a function that removes the listener. */
  on(type: "ready", listener: () => void): () => void;
  /** Fires when the customer edits a field. Returns a function that removes the listener. */
  on(type: "change", listener: (event: TChange) => void): () => void;
}

/**
 * Options of `elements.create('address')`.
 * @since 0.1.0
 */
export interface AddressElementOptions {
  /** Which address the element collects. Only `'billing'` exists yet; shipping arrives later. */
  readonly mode: "billing";
  /**
   * Initial values by field id (the ids of `fetchFormSchema`), for the fields the element shows. They go to the
   * element only; ids of fields it does not show are ignored.
   */
  readonly defaultValues?: FormValues;
  /** Shows the fields but ignores input. */
  readonly disabled?: boolean;
}

/**
 * Payload of the address element's `change` event. It never contains the address: values leave the element only
 * through `confirm()`, so a script on the merchant page cannot read them.
 * @since 0.1.0
 */
export interface AddressElementChangeEvent {
  /** True when every shown required field is valid. */
  readonly complete: boolean;
  /** True when every shown field is blank. */
  readonly empty: boolean;
  /** First visible validation problem, if any: the field id and a generic localized text, never a value. */
  readonly error?: {
    /** `field_required` for a blank required field, `field_invalid` for a value that fails a rule. */
    readonly code: "field_required" | "field_invalid";
    /** The field that failed. */
    readonly field: FieldId;
    /** Localized, generic text. */
    readonly message: string;
  };
}

/**
 * Options of `update()` on the address element: every creation option except `mode`, each optional.
 * @since 0.1.0
 */
export type AddressElementUpdateOptions = ElementUpdateOptions<AddressElementOptions, "mode">;

/**
 * Options of `elements.create('payment')`.
 * @since 0.1.0
 */
export interface PaymentElementOptions {
  /** How the methods are arranged. Defaults to `'tabs'`. It cannot change after creation: create the element again. */
  readonly layout?: "tabs" | "accordion" | "list";
  /** Shows these types first, in this order. A type that is not enabled for the payment or not supported is ignored. */
  readonly order?: readonly PaymentMethodType[];
  /** Shows only these types. It narrows what the payment enables and never adds a type. */
  readonly include?: readonly PaymentMethodType[];
  /** Hides these types. */
  readonly exclude?: readonly PaymentMethodType[];
  /** `'hide'` shows new payment methods only. Defaults to `'show'`. */
  readonly savedPaymentMethods?: "show" | "hide";
  /** `'hidden'` removes the "save for later" checkbox, so nothing is saved by a tick. Defaults to `'auto'`. */
  readonly saveConsent?: "auto" | "hidden";
  /**
   * `'merchant-displayed'` removes the mandate terms from the element because your page shows them; the SDK then
   * sends the customer's acceptance as if it had shown them, so only use it when you do. Defaults to `'auto'`.
   */
  readonly terms?: "auto" | "merchant-displayed";
  /**
   * Initial values by field id (the ids of `fetchFormSchema`), for the fields the element shows. They go to the
   * element only; ids of fields it does not show are ignored.
   */
  readonly defaultValues?: FormValues;
  /** Shows the element but ignores input. It does not affect the wallet strip. */
  readonly readOnly?: boolean;
  /**
   * The wallet strip above the methods: the options of `expressCheckout` (`buttons`, `collect`, `order`, `confirmation`
   * and `wallets`). The strip appears only when the payment offers a wallet and not every wallet is hidden. A wallet is
   * hidden by this element's own `exclude` (or by `include` leaving it out) or by `wallets: { paypal: 'hide' }`; as in the
   * express element, every wallet that can pay is shown otherwise, Apple Pay included. Hiding PayPal also keeps its row of
   * the methods visible. A wallet this element and an `expressCheckout` element both show is offered twice: hide it in one
   * of them. `update()` merges the keys you give into the current ones, one level deep; `confirmation` is fixed at
   * creation, and `update()` rejects it. With `confirmation: 'manual'` the `walletapprove` event fires and waits for its
   * `confirm()`; with `'auto'` (the default), gate your own Pay button on `walletclick`, `walletcancel` and
   * `confirmresult` so a card payment cannot start while a sheet is open.
   */
  readonly wallets?: WalletOptions;
}

/**
 * Payload of the payment element's `change` event. It never contains values, the BIN or the last four digits:
 * values leave the element only through `confirm()`.
 * @since 0.1.0
 */
export interface PaymentElementChangeEvent {
  /** True when a method is selected and everything it needs is valid. */
  readonly complete: boolean;
  /** True when the selected method holds no input. */
  readonly empty: boolean;
  /** The selection; `null` when nothing is selected (after `collapse()`). */
  readonly selected: {
    /** The selected method. */
    readonly type: PaymentMethodType;
    /** `SavedPaymentMethod.id`, when the customer chose a saved card. */
    readonly savedPaymentMethodId?: string;
  } | null;
  /** True when the customer ticked "save for later". */
  readonly saveRequested: boolean;
  /** First visible validation problem, if any: a generic localized text, never a value. `field` is absent when no method is selected. */
  readonly error?: {
    /** `field_required` for a blank required field, `field_invalid` for a value that fails a rule. */
    readonly code: "field_required" | "field_invalid";
    /** The field that failed. */
    readonly field?: FieldId;
    /** Localized, generic text. */
    readonly message: string;
  };
}

/**
 * Options of `update()` on the payment element: every creation option except `layout`, each optional; `wallets` takes the express options without `confirmation`.
 * @since 0.1.0
 */
export type PaymentElementUpdateOptions = Omit<
  ElementUpdateOptions<PaymentElementOptions, "layout">,
  "wallets"
> & { readonly wallets?: WalletUpdateOptions | undefined };

/** One of the split card fields: `cardNumber`, `cardExpiry`, `cardCvc` or `cardholderName`. */
export type CardFieldElement = OpElement<CardFieldChangeEvent, CardFieldUpdateOptions>;

/** The `cardNumber` field. */
export type CardNumberElement = OpElement<CardFieldChangeEvent, CardNumberUpdateOptions>;

/** The combined card number, expiry and security code field. */
export type CardElement = OpElement<CardElementChangeEvent, CardElementUpdateOptions>;

/** The billing address element, rendered by the SDK in its own iframe. */
export type AddressElement = OpElement<AddressElementChangeEvent, AddressElementUpdateOptions>;

/** The payment element: the payment's methods, saved cards and each method's fields, rendered by the SDK in its own iframe. */
export interface PaymentElement extends OpElement<
  PaymentElementChangeEvent,
  PaymentElementUpdateOptions
> {
  /**
   * Closes the open method and clears the selection (`change.selected` becomes `null`), so a `confirm()` resolves
   * `requires_payment_method` until the customer chooses again. Does nothing with the `'tabs'` layout, which always
   * has a selection.
   * @since 0.1.0
   */
  collapse(): void;
  /** Fires once the fields are interactive. Returns a function that removes the listener. */
  on(type: "ready", listener: () => void): () => void;
  /** Fires when the customer edits a field. Returns a function that removes the listener. */
  on(type: "change", listener: (event: PaymentElementChangeEvent) => void): () => void;
  /**
   * Fires when the customer clicks a wallet button of the strip. Does not wait for you. Returns a function that
   * removes the listener.
   * @since 0.1.0
   */
  on(type: "walletclick", listener: (event: WalletClickEvent) => void): () => void;
  /**
   * Fires when a wallet sheet closed without a payment, or a manual approval expired (`reason: 'expired'`).
   * Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "walletcancel", listener: (event: WalletCancelEvent) => void): () => void;
  /**
   * With `wallets: { confirmation: 'manual' }`, fires when the customer approved a wallet sheet and the payment waits for
   * the event's `confirm()` (within 60 seconds). Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "walletapprove", listener: (event: WalletApproveEvent) => void): () => void;
  /**
   * The strip's `ready`: fires once per mount (and again if the strip's frame reloads), after every wallet answered or
   * ran out of its 5 second limit, with the wallets that can pay. It does not fire when no strip is shown. Returns a
   * function that removes the listener.
   * @since 0.1.0
   */
  on(type: "walletsready", listener: (event: WalletReadyEvent) => void): () => void;
}

/** Wallets the express checkout element can offer. */
export type WalletType = "google_pay" | "apple_pay" | "paypal";

/**
 * Options of `elements.create('expressCheckout')`, and of the payment element's `wallets`.
 * @since 0.1.0
 */
export interface WalletOptions {
  /** `'hide'` removes a wallet's button. A wallet that is not listed is shown when it is available. */
  readonly wallets?: Partial<Record<WalletType, "show" | "hide">>;
  /** Shows these wallets first, in this order: the buttons and the wallets of `ready`. Wallets it does not list follow. */
  readonly order?: readonly WalletType[];
  /** How the wallet buttons look. */
  readonly buttons?: {
    /** Button height in pixels, 40 to 55. */
    readonly height?: number;
    /** Label of the button. Defaults to `'plain'`. */
    readonly type?: "plain" | "buy" | "pay" | "checkout";
    /** Defaults to `'auto'`, which follows the page's color scheme. */
    readonly theme?: "auto" | "dark" | "light";
  };
  /**
   * What the wallet sheet collects from the customer and sends with the payment, never to your page. Each key asks
   * the sheet for that value and writes it into the confirm request: `email` as the customer's email,
   * `billingAddress` and `shippingAddress` as the payment's billing and shipping address, with the name. A value
   * your payment already has is not overwritten. Nothing here replaces the fields a connector requires, and no phone
   * number is collected. `update()` changes it for the next sheet.
   */
  readonly collect?: {
    /** Ask the sheet for the customer's email. */
    readonly email?: boolean;
    /** Ask the sheet for the billing address, with the name. */
    readonly billingAddress?: boolean;
    /** Ask the sheet for the shipping address, with the name. */
    readonly shippingAddress?: boolean;
  };
  /**
   * `'auto'` (the default) pays when the customer approves in the wallet sheet. `'manual'` closes the sheet at the
   * approval and fires the `approve` event; you then call that event's `confirm()` within 60 seconds to charge it, or
   * nothing is charged and `cancel` fires with `reason: 'expired'`. A manual
   * payment shows a decline in your page, not in the wallet sheet. Fixed at creation: `update()` does not accept it.
   */
  readonly confirmation?: "auto" | "manual";
}

/**
 * Payload of the express checkout element's `ready` event.
 * @since 0.1.0
 */
export interface WalletReadyEvent {
  /** The wallets that can pay here and now, in the `order` you gave. Empty when none can. */
  readonly wallets: readonly WalletType[];
}

/**
 * Payload of the express checkout element's `click` event. A notification: it cannot change or block the sheet.
 * @since 0.1.0
 */
export interface WalletClickEvent {
  /** The wallet whose button was clicked. */
  readonly wallet: WalletType;
}

/**
 * Payload of the express checkout element's `cancel` event.
 * @since 0.1.0
 */
export interface WalletCancelEvent {
  /** The wallet whose sheet closed without a payment. */
  readonly wallet: WalletType;
  /** `'expired'`: with `confirmation: 'manual'`, you did not confirm within 60 seconds and nothing was charged. Absent when the customer closed the sheet. */
  readonly reason?: "expired";
}

/**
 * Payload of the express checkout element's `approve` event (`confirmation: 'manual'` only). It carries no customer
 * value: the wallet's token and contacts stay in the SDK until you confirm.
 * @since 0.1.0
 */
export interface WalletApproveEvent {
  /** The wallet that was approved. */
  readonly wallet: WalletType;
  /** What the sheet asked the customer for: not whether the customer has the value, and never the value. */
  readonly requested: {
    /** The sheet asked for an email. */
    readonly email: boolean;
    /** The sheet asked for a billing address. */
    readonly billingAddress: boolean;
    /** The sheet asked for a shipping address. */
    readonly shippingAddress: boolean;
  };
  /**
   * Charges exactly this approval, like finishing a browser `PaymentResponse`. Never throws: when the approval is no
   * longer held (60 seconds passed, the element or session was destroyed, or you already called it) it resolves
   * `requires_payment_method` with a retryable error. While it is held, a plain `session.confirm()` is refused with
   * `flow_in_progress`, so a card click never becomes a wallet charge.
   */
  confirm(): Promise<ConfirmResult>;
}

/**
 * Options of `update()` on the express checkout element, each optional. `confirmation` is fixed at creation.
 * @since 0.1.0
 */
export type WalletUpdateOptions = ElementUpdateOptions<WalletOptions, "confirmation">;

/**
 * Wallet buttons in an iframe the SDK renders on your page. The wallet's script and the customer's wallet data live
 * on the SDK's wallet origin and never reach your page; your Content Security Policy needs only the SDK origin.
 * @since 0.1.0
 */
export interface ExpressCheckoutElement {
  /**
   * Shows the element inside `target`.
   * @param target - a CSS selector or an element
   * @throws IntegrationError `mount_target_not_found` or `element_destroyed`
   */
  mount(target: string | MountTarget): void;
  /** Removes the element from the page. `mount()` shows it again. */
  unmount(): void;
  /** Removes the element for good, so the session can create another. */
  destroy(): void;
  /**
   * Changes the options without recreating the element. An omitted key stays as it is, a key set to `undefined`
   * goes back to its default, and `{}` does nothing.
   * @throws IntegrationError `invalid_option` for an unknown key or a wrong type, `element_destroyed` after `destroy()`
   */
  update(options: WalletUpdateOptions): void;
  /** Moves focus to the first wallet button. */
  focus(): void;
  /** Removes focus from the element. */
  blur(): void;
  /**
   * Fires once per mount (and again if the frame reloads), after every wallet answered or ran out of its 5 second limit,
   * with the ones that can pay; later changes of availability do not fire it again. Returns a function that removes the
   * listener.
   * A listener that throws does not stop the others or the payment.
   */
  on(type: "ready", listener: (event: WalletReadyEvent) => void): () => void;
  /**
   * Fires when the customer clicks a wallet button. Does not wait for you, and does not promise an order relative to
   * `approve`. Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "click", listener: (event: WalletClickEvent) => void): () => void;
  /**
   * Fires when a sheet closed without a payment: the customer closed it, the wallet failed, or a manual confirmation
   * expired (`reason: 'expired'`). Returns a function that removes the listener.
   * @since 0.1.0
   */
  on(type: "cancel", listener: (event: WalletCancelEvent) => void): () => void;
  /**
   * With `confirmation: 'manual'`, fires when the customer approved the sheet and the payment waits for you. Call the
   * event's `confirm()` within 60 seconds; `session.confirm()` is refused with `flow_in_progress` meanwhile. The
   * event's `confirm()` is not `session.confirm()` and not the `confirmresult` event. Returns a
   * function that removes the listener.
   * @since 0.1.0
   */
  on(type: "approve", listener: (event: WalletApproveEvent) => void): () => void;
}

/** Card element types a session can create. */
export type CardFieldType = "card" | "cardNumber" | "cardExpiry" | "cardCvc" | "cardholderName";

/** Every element type a session can create. */
export type ElementType = CardFieldType | "address" | "payment" | "expressCheckout";

/**
 * Creates the card elements of a payment-method session: the combined card element or the split card fields. There is
 * no payment, express checkout or address element, and no saved-card security code field (`brand`).
 * @since 0.1.0
 */
export interface TokenizationElements {
  /**
   * Changes how the session's elements look or which language they use; see `Elements.update`.
   * @throws IntegrationError `invalid_option` when the options are malformed or too large
   */
  update(options: ElementsOptions): void;
  /**
   * Creates the combined card element.
   * @throws IntegrationError `element_conflict` when the session already has a card element or a split card field
   */
  create(type: "card", options?: CardElementOptions): CardElement;
  /**
   * Creates one split card field. A session has at most one of each type.
   * @throws IntegrationError `element_conflict` when it already has that field or a combined card element
   */
  create(type: "cardNumber", options?: CardNumberOptions): CardNumberElement;
  /**
   * Creates one split card field. A session has at most one of each type.
   * @throws IntegrationError `element_conflict` when it already has that field or a combined card element
   */
  create(
    type: "cardExpiry" | "cardCvc" | "cardholderName",
    options?: CardFieldOptions,
  ): CardFieldElement;
}

/** Creates the card elements of one session. */
export interface Elements {
  /**
   * Changes how the session's elements look or which language they use. An omitted key stays as it is,
   * a given key replaces its previous value, and `{}` resets that key. It reaches mounted elements,
   * elements created later and the verification overlay.
   * @since 0.1.0
   * @throws IntegrationError `invalid_option` when the options are malformed or too large
   */
  update(options: ElementsOptions): void;
  /**
   * Creates the combined card element.
   * @throws IntegrationError `element_conflict` when the session already has a card element or a split card field
   */
  create(type: "card", options?: CardElementOptions): CardElement;
  /**
   * Creates one split card field. A session has at most one of each type.
   * @throws IntegrationError `element_conflict` when it already has that field or a combined card element
   * @since 0.1.0
   * @example
   * ```ts
   * session.elements().create('cardNumber').mount('#card-number');
   * ```
   */
  create(type: "cardNumber", options?: CardNumberOptions): CardNumberElement;
  /**
   * Creates one split card field. A session has at most one of each type.
   * @throws IntegrationError `element_conflict` when it already has that field or a combined card element
   * @since 0.1.0
   */
  create(type: "cardExpiry" | "cardholderName", options?: CardFieldOptions): CardFieldElement;
  /**
   * Creates the security code field. With `brand` it belongs to a saved card (one per session) and
   * does not conflict with the new-card fields.
   * @throws IntegrationError `element_conflict` when it already has that field, or a second branded one
   * @since 0.1.0
   */
  create(type: "cardCvc", options?: CardCvcOptions): CardFieldElement;
  /**
   * Creates the billing address element: the fields the payment needs, shown by the SDK. A session has at most
   * one. The address never reaches your page; `confirm()` sends it.
   * @throws IntegrationError `element_conflict` when the session already has an address element, `invalid_option`
   * for a missing `mode`, an unknown key or an oversized `defaultValues`
   * @since 0.1.0
   */
  create(type: "address", options: AddressElementOptions): AddressElement;
  /**
   * Creates the payment element: the payment's methods, the customer's saved cards and each method's fields, shown by
   * the SDK. A session has at most one, and it cannot be combined with the card elements. It can be combined with
   * the address element and a saved card's security code element.
   * @throws IntegrationError `element_conflict` when the session already has a payment element or a card element,
   * `invalid_option` for an unknown key or a value of the wrong kind
   * @since 0.1.0
   */
  create(type: "payment", options?: PaymentElementOptions): PaymentElement;
  /**
   * Creates the express checkout element: one-tap wallet buttons (Google Pay) that confirm the payment themselves.
   * A session has at most one, and it can be combined with every other element.
   * @throws IntegrationError `element_conflict` when the session already has an express checkout element,
   * `invalid_option` for an unknown key or a value of the wrong kind
   * @since 0.1.0
   */
  create(type: "expressCheckout", options?: WalletOptions): ExpressCheckoutElement;
}
