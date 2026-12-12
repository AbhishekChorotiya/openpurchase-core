// Public types for secure input elements (the card element and the split card fields) and their factory.
import type { OpErrorCode } from "../errors/index.js";
import type { ElementsOptions } from "./appearance.js";
import type { CardBrand } from "./card-brand.js";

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

/** Options of `elements.create('card')`. Adding options to the card element is not breaking. */
export type CardElementOptions = CardFieldOptions;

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
 * A secure input rendered in an SDK-origin iframe.
 * @since 0.1.0
 */
export interface SecureFieldElement<TChange> {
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
  /** Fires once the fields are interactive. Returns a function that removes the listener. */
  on(type: "ready", listener: () => void): () => void;
  /** Fires when the customer edits a field. Returns a function that removes the listener. */
  on(type: "change", listener: (event: TChange) => void): () => void;
}

/** One of the split card fields: `cardNumber`, `cardExpiry`, `cardCvc` or `cardholderName`. */
export type CardFieldElement = SecureFieldElement<CardFieldChangeEvent>;

/** The combined card number, expiry and security code field. */
export type CardElement = SecureFieldElement<CardElementChangeEvent>;

/** Element types a session can create. */
export type SecureFieldType = "card" | "cardNumber" | "cardExpiry" | "cardCvc" | "cardholderName";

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
  create(
    type: "cardNumber" | "cardExpiry" | "cardholderName",
    options?: CardFieldOptions,
  ): CardFieldElement;
  /**
   * Creates the security code field. With `brand` it belongs to a saved card (one per session) and
   * does not conflict with the new-card fields.
   * @throws IntegrationError `element_conflict` when it already has that field, or a second branded one
   * @since 0.1.0
   */
  create(type: "cardCvc", options?: CardCvcOptions): CardFieldElement;
}
