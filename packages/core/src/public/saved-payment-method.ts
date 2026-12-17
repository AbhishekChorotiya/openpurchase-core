// Public types for a customer's saved payment methods.
import type { CardBrand } from "../domain/card/card-brand.js";

/** A backend `payment_method_type` value, such as `card`, `apple_pay` or `ideal`. */
export type PaymentMethodType = string;

/**
 * A masked payment method the customer saved earlier. Never contains the full card number.
 * @since 0.1.0
 * @example
 * ```ts
 * const card = session.savedPaymentMethods.find((method) => !method.card?.isExpired);
 * ```
 */
export interface SavedPaymentMethod {
  /** Opaque; valid only inside this session. Pass it as `confirm({ paymentMethod: { savedPaymentMethodId } })`. */
  readonly id: string;
  /** `card` for credit and debit cards, the only saved type so far. */
  readonly type: PaymentMethodType;
  /** Set for cards. */
  readonly card?: {
    /** Absent when the card's network is not one the SDK recognises. */
    readonly brand?: CardBrand;
    readonly last4: string;
    /** 1-12. */
    readonly expiryMonth: number;
    /** Four digits. */
    readonly expiryYear: number;
    /** True once the card's expiry month has passed; such a card cannot be used. */
    readonly isExpired: boolean;
    /** At most 128 characters. */
    readonly holderName?: string;
    /** At most 128 characters. */
    readonly nickname?: string;
  };
  /** True for the customer's default method. */
  readonly isDefault: boolean;
  /** ISO 8601. */
  readonly lastUsedAt?: string;
  /** True when the customer must enter the security code to pay with it. */
  readonly requiresCvc: boolean;
}
