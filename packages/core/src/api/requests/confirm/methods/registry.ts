// The one table of the non-card methods the SDK confirms, keyed by `(category, type)`: what the request builder,
// the form engine and the mock backend's oracle read, so no module guesses a wire name from another one's shape.
import type { MethodDimensions } from "../../../../forms/types.js";
import type { PaymentExperience } from "../../../../domain/payment.js";
import type {
  PaymentExperienceWire,
  PaymentMethodDataWire,
  PaymentMethodWire,
} from "../../../wire/payments.js";

export interface MethodRow {
  /** Backend `payment_method`. */
  readonly category: Exclude<PaymentMethodWire, "card">;
  /** Backend `payment_method_type`; also the SDK's type name. */
  readonly type: string;
  /** The key under `payment_method_data[category]` that holds the method's data (the spec's variant name). */
  readonly variant: string;
  /** The empty `payment_method_data` of the method: `{ [category]: { [variant]: {} } }`, typed against the wire so a wrong name does not compile. */
  readonly skeleton: Pick<PaymentMethodDataWire, Exclude<PaymentMethodWire, "card">>;
  /** The values the field config knows the method by; copied from the config's own dimension enums, never derived. */
  readonly dimensions: MethodDimensions;
  /** How the payment list names the experience the SDK runs, and the same experience on the wire. */
  readonly experience: PaymentExperience;
  readonly wireExperience: PaymentExperienceWire;
  /** Whether the body carries `payment_experience` (the methods the old SDK sent it for; widened only after a sandbox run). */
  readonly sendExperience: boolean;
}

export const METHOD_ROWS: readonly MethodRow[] = [
  {
    category: "bank_redirect",
    type: "ideal",
    variant: "ideal",
    skeleton: { bank_redirect: { ideal: {} } },
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Ideal" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    category: "bank_redirect",
    type: "eps",
    variant: "eps",
    skeleton: { bank_redirect: { eps: {} } },
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Eps" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    category: "bank_redirect",
    type: "przelewy24",
    variant: "przelewy24",
    skeleton: { bank_redirect: { przelewy24: {} } },
    dimensions: { paymentMethod: "BankRedirect", paymentMethodType: "Przelewy24" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    category: "pay_later",
    type: "klarna",
    variant: "klarna_redirect",
    skeleton: { pay_later: { klarna_redirect: {} } },
    dimensions: { paymentMethod: "PayLater", paymentMethodType: "Klarna" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: true,
  },
  {
    category: "pay_later",
    type: "afterpay_clearpay",
    variant: "afterpay_clearpay_redirect",
    skeleton: { pay_later: { afterpay_clearpay_redirect: {} } },
    dimensions: { paymentMethod: "PayLater", paymentMethodType: "AfterpayClearpay" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: true,
  },
  {
    category: "wallet",
    type: "paypal",
    variant: "paypal_redirect",
    skeleton: { wallet: { paypal_redirect: {} } },
    dimensions: { paymentMethod: "Wallet", paymentMethodType: "Paypal" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: true,
  },
  {
    category: "wallet",
    type: "ali_pay",
    variant: "ali_pay_redirect",
    skeleton: { wallet: { ali_pay_redirect: {} } },
    // The config's type enum has `AliPayHk` and no `AliPay`: the method has no type context, only its category's.
    dimensions: { paymentMethod: "Wallet", paymentMethodType: undefined },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    category: "card_redirect",
    type: "knet",
    variant: "knet",
    skeleton: { card_redirect: { knet: {} } },
    dimensions: { paymentMethod: "CardRedirect", paymentMethodType: "Knet" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
  {
    category: "card_redirect",
    type: "benefit",
    variant: "benefit",
    skeleton: { card_redirect: { benefit: {} } },
    dimensions: { paymentMethod: "CardRedirect", paymentMethodType: "Benefit" },
    experience: "redirect",
    wireExperience: "redirect_to_url",
    sendExperience: false,
  },
];

/** The row of a `(category, type)` pair, or none: a type alone is ambiguous across categories. */
export function findMethodRow(category: string, type: string): MethodRow | undefined {
  return METHOD_ROWS.find((row) => row.category === category && row.type === type);
}
