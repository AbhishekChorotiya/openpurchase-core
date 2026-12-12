// Public types for secure input elements (the card element) and their factory.
import type { OpErrorCode } from "../errors/index.js";
import type { CardBrand } from "./card-brand.js";

/** Anything that can be mounted into: an `HTMLElement` is assignable. Keeps core free of the DOM lib. */
export interface MountTarget {
  /** DOM `Node.nodeType`; an element node is `1`. */
  readonly nodeType: number;
}

/** Options of `elements.create('card')`. None yet; reserved so adding some is not breaking. */
export type CardElementOptions = Readonly<Record<string, never>>;

/** Payload of the card element's `change` event. Never contains card values or the BIN. */
export interface CardElementChangeEvent {
  /** True when number, expiry and security code are all valid. */
  readonly complete: boolean;
  /** True when every field is empty. */
  readonly empty: boolean;
  /** Detected card network, once enough digits are typed. */
  readonly brand?: CardBrand;
  /** First visible validation problem, if any. */
  readonly error?: { readonly code: OpErrorCode; readonly message: string };
}

/** The combined card number, expiry and security code field, rendered in an SDK-origin iframe. */
export interface CardElement {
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
  on(type: "change", listener: (event: CardElementChangeEvent) => void): () => void;
}

/** Creates the secure input elements of one session. */
export interface Elements {
  /**
   * Creates the card element. A session has one card element at a time.
   * @throws IntegrationError `element_conflict` when one already exists
   */
  create(type: "card", options?: CardElementOptions): CardElement;
}
