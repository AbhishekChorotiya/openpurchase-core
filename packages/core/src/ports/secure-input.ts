// The port through which the engine collects card data from secure input elements it cannot see.
import type { OpError } from "../errors/op-error.js";
import type { CARD_VALIDATION_CODES } from "../domain/card/validation-codes.js";
import type { Result } from "../lib/result.js";
import type { SecureFieldRef, Sensitive } from "../lib/brand.js";

export type CardPart = "cardNumber" | "cardExpiry" | "cardCvc" | "cardholderName";

// Problems a card field reports about its own value.
export type ValidationCode = (typeof CARD_VALIDATION_CODES)[number];

export interface CardParts {
  readonly cardNumber?: string;
  readonly cardExpiry?: { readonly month: string; readonly year: string };
  readonly cardCvc?: string;
  readonly cardholderName?: string;
}

// Ordered as the customer sees the fields: the first one is the error the merchant gets.
export type FieldErrors = readonly { readonly field: CardPart; readonly code: ValidationCode }[];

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
