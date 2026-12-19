// The port through which the engine collects card data from secure input elements it cannot see.
import type { OpError } from "../errors/op-error.js";
import type { OpErrorCode } from "../errors/codes.js";
import type { Result } from "../lib/result.js";
import type { Sensitive } from "../lib/sensitive.js";

export type CardPart = "cardNumber" | "cardExpiry" | "cardCvc" | "cardholderName";

// Problems a card field reports about its own value.
export type ValidationCode = Extract<
  OpErrorCode,
  | "card_number_incomplete"
  | "card_number_invalid"
  | "card_brand_unsupported"
  | "expiry_incomplete"
  | "expiry_invalid"
  | "expiry_in_past"
  | "cvc_incomplete"
  | "cvc_invalid"
  | "cvc_required"
  | "field_required"
  | "field_invalid"
>;

export interface CardParts {
  readonly cardNumber?: string;
  readonly cardExpiry?: { readonly month: string; readonly year: string };
  readonly cardCvc?: string;
  readonly cardholderName?: string;
}

// Ordered as the customer sees the fields: the first one is the error the merchant gets.
export type FieldErrors = readonly { readonly field: CardPart; readonly code: ValidationCode }[];

declare const secureFieldRefBrand: unique symbol;

// Names one mounted element for the provider. The platform layer creates it from whatever identifies
// the element there (a frame id on web), so core never sees that identifier.
export type SecureFieldRef = string & { readonly [secureFieldRefBrand]: true };

// The brand has no runtime shape: the implementation signature returns the plain `string` the brand is built on.
export function toSecureFieldRef(value: string): SecureFieldRef;
export function toSecureFieldRef(value: string): string {
  return value;
}

export interface CollectRequest {
  readonly flowId: string;
  // Every one must be answered, or the collect fails.
  readonly required: readonly CardPart[];
  // Answered when the element is mounted, left out otherwise.
  readonly optional: readonly CardPart[];
  // Takes the part from this element instead of the new-card one (a saved card's security code).
  readonly bindings?: { readonly cardCvc?: SecureFieldRef };
}

// SECURITY: the values never leave `Sensitive`; they are revealed only by the confirm request builder.
export interface SecureInputProvider {
  // Throws IntegrationError `unknown_payment_method` when no element is mounted and `required_field_missing`
  // when only part of the set is. An `OpError` result (rather than field errors) means the elements did not answer.
  collect(request: CollectRequest): Promise<Result<Sensitive<CardParts>, FieldErrors | OpError>>;
}
