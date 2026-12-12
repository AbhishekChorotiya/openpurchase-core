// Public barrel for the domain folder.
export {
  type BrandMatch,
  CARD_BRAND_SPECS,
  type CardBrandSpec,
  type CardDetails,
  type CardNumberOptions,
  detectBrand,
  getCardBrandSpec,
  maskCardNumber,
  maskExpiry,
  type MaskResult,
  passesLuhn,
  validateCardNumber,
  validateCvc,
  validateExpiry,
  type ValidCardNumber,
  type ValidExpiry,
} from "./card/index.js";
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
