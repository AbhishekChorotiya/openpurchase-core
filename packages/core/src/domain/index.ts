// Public barrel for the domain folder.
export { type BrandMatch, detectBrand } from "./card/detect-brand.js";
export {
  brandFromNetworkName,
  CARD_BRAND_SPECS,
  type CardBrandSpec,
  getCardBrandSpec,
} from "./card/brands.js";
export { type CardDetails } from "./card/card-details.js";
export {
  type CardNumberOptions,
  passesLuhn,
  validateCardNumber,
  type ValidCardNumber,
} from "./card/card-number.js";
export { isExpiryPast, validateExpiry, type ValidExpiry } from "./card/card-expiry.js";
export { maskCardNumber } from "./card/mask-card-number.js";
export { maskExpiry } from "./card/mask-expiry.js";
export { type MaskResult } from "./card/input-mask.js";
export { validateCardholderName } from "./card/cardholder-name.js";
export { validateCvc } from "./card/card-cvc.js";
export { CARD_VALIDATION_CODES } from "./card/validation-codes.js";
export {
  acceptanceToSend,
  consentFor,
  type AcceptanceToSend,
  type Consent,
  type ConsentFor,
  type ConsentInput,
  type ConsentMethod,
} from "./consent.js";
export {
  classifyPaymentStatus,
  isTerminalPaymentStatus,
  PAYMENT_STATUSES,
  type PaymentStatus,
} from "./payment-status.js";
export type {
  AvailablePaymentMethod,
  PaymentExperience,
  PaymentKind,
  PaymentSummary,
} from "./payment.js";
