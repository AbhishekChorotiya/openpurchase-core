// Public types for secure input elements (the card element and the split card fields) and their factory.
import type { OpErrorCode } from "../errors/codes.js";
import type { ElementsOptions } from "./appearance.js";
import type { CardBrand } from "./card-brand.js";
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
 * What `update()` accepts for options type `T`: every creation option except `brand`, each optional.
 * A key set to `undefined` goes back to its default.
 */
export type ElementUpdateOptions<T> = {
  readonly [K in Exclude<keyof T, "brand">]?: T[K] | undefined;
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
 * A secure input rendered in an SDK-origin iframe.
 * @since 0.1.0
 */
export interface SecureFieldElement<TChange, TUpdate = CardFieldUpdateOptions> {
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
   * Initial values by field id (the ids of `getFormSchema`), for the fields the element shows. They go to the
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
    readonly code: "field_required" | "field_invalid";
    readonly field: FieldId;
    readonly message: string;
  };
}

/**
 * Options of `update()` on the address element: every creation option except `mode`, each optional.
 * @since 0.1.0
 */
export type AddressElementUpdateOptions = ElementUpdateOptions<Omit<AddressElementOptions, "mode">>;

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
   * Initial values by field id (the ids of `getFormSchema`), for the fields the element shows. They go to the
   * element only; ids of fields it does not show are ignored.
   */
  readonly defaultValues?: FormValues;
  /** Shows the element but ignores input. */
  readonly readOnly?: boolean;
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
    readonly type: PaymentMethodType;
    /** `SavedPaymentMethod.id`, when the customer chose a saved card. */
    readonly savedPaymentMethodId?: string;
  } | null;
  /** True when the customer ticked "save for later". */
  readonly saveRequested: boolean;
  /** First visible validation problem, if any: a generic localized text, never a value. `field` is absent when no method is selected. */
  readonly error?: {
    readonly code: "field_required" | "field_invalid";
    readonly field?: FieldId;
    readonly message: string;
  };
}

/**
 * Options of `update()` on the payment element: every creation option except `layout`, each optional.
 * @since 0.1.0
 */
export type PaymentElementUpdateOptions = ElementUpdateOptions<
  Omit<PaymentElementOptions, "layout">
>;

/** One of the split card fields: `cardNumber`, `cardExpiry`, `cardCvc` or `cardholderName`. */
export type CardFieldElement = SecureFieldElement<CardFieldChangeEvent>;

/** The `cardNumber` field. */
export type CardNumberElement = SecureFieldElement<CardFieldChangeEvent, CardNumberUpdateOptions>;

/** The combined card number, expiry and security code field. */
export type CardElement = SecureFieldElement<CardElementChangeEvent, CardElementUpdateOptions>;

/** The billing address element, rendered by the SDK in its own iframe. */
export type AddressElement = SecureFieldElement<
  AddressElementChangeEvent,
  AddressElementUpdateOptions
>;

/** The payment element: the payment's methods, saved cards and each method's fields, rendered by the SDK in its own iframe. */
export interface PaymentElement extends SecureFieldElement<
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
}

/** Wallets the express checkout element can offer. */
export type WalletType = "google_pay" | "apple_pay" | "paypal";

/**
 * Options of `elements.create('expressCheckout')`.
 * @since 0.1.0
 */
export interface ExpressCheckoutElementOptions {
  /** `'hide'` removes a wallet's button. A wallet that is not listed is shown when it is available. */
  readonly wallets?: Partial<Record<WalletType, "show" | "hide">>;
  /** Shows these wallets first, in this order. */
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
}

/**
 * Payload of the express checkout element's `ready` event.
 * @since 0.1.0
 */
export interface ExpressCheckoutReadyEvent {
  /** The wallets that can pay here and now, in display order. Empty when none can. */
  readonly wallets: readonly WalletType[];
}

/**
 * Options of `update()` on the express checkout element, each optional.
 * @since 0.1.0
 */
export type ExpressCheckoutUpdateOptions = ElementUpdateOptions<ExpressCheckoutElementOptions>;

/**
 * Wallet buttons rendered on your page inside a closed shadow root. The wallet scripts run in your page's realm, so
 * your Content Security Policy must allow them; see the integration guide.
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
  update(options: ExpressCheckoutUpdateOptions): void;
  /** Moves focus to the first wallet button. */
  focus(): void;
  /** Removes focus from the element. */
  blur(): void;
  /** Fires once the wallets are known, with the ones that can pay. Returns a function that removes the listener. */
  on(type: "ready", listener: (event: ExpressCheckoutReadyEvent) => void): () => void;
}

/** Card element types a session can create. */
export type SecureFieldType = "card" | "cardNumber" | "cardExpiry" | "cardCvc" | "cardholderName";

/** Every element type a session can create. */
export type ElementType = SecureFieldType | "address" | "payment" | "expressCheckout";

/** Creates the secure input elements of one session. */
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
  create(type: "expressCheckout", options?: ExpressCheckoutElementOptions): ExpressCheckoutElement;
}
