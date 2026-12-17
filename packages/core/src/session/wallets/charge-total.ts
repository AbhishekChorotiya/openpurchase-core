// The total a wallet sheet shows: what the backend will charge, read before the sheet opens. It never fails open: a
// surcharge, an unknown total or a currency the sheet cannot show makes the wallet unavailable (m3 decision 5).
import type { PaymentUpdate } from "../../api/readers/payment.js";
import { err, ok, type Result } from "../../lib/result.js";

export type ChargeTotalFailure =
  | "total_unknown"
  | "surcharge"
  | "total_inconsistent"
  | "currency_mismatch"
  // A sheet's total is a whole number or has two decimals; a three-decimal currency (KWD, BHD, ...) cannot be shown.
  | "currency_unsupported";

// What a wallet's E3 entry quotes as the sheet's total; each adapter reads it from its own entry.
export interface ChargeQuote {
  readonly totalPrice: string;
  readonly currencyCode: string;
}

export interface ChargeTotal {
  // Minor units: `amount` plus shipping and tax.
  readonly minor: number;
  readonly amount: number;
  readonly shipping: number;
  readonly tax: number;
  // Decimal digits of the currency's major unit.
  readonly exponent: 0 | 2;
}

const PRICE = /^(\d+)(?:\.(\d+))?$/;

// Minor units of `price` read with `exponent` decimals, or none when it does not have exactly that many.
export function parseMinor(price: string, exponent: number): number | undefined {
  const match = PRICE.exec(price);
  if (match === null || (match[2]?.length ?? 0) !== exponent) return undefined;
  const minor = Number(`${match[1]}${match[2] ?? ""}`);
  return Number.isSafeInteger(minor) ? minor : undefined;
}

// Major-unit string of a minor amount, by string arithmetic (no floats).
export function formatMajor(minor: number, exponent: 0 | 2): string {
  if (exponent === 0) return String(minor);
  const digits = String(minor).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

// The exponent is the one E3's own `total_price` was written with (the backend knows the currency; the SDK keeps no
// table). It is only trusted when that string reads back as the intent's amount: `6540.00` for JPY would be 100 times
// wrong and fails here instead of reaching the customer.
function exponentOf(price: string, intentAmount: number): 0 | 2 | ChargeTotalFailure {
  const decimals = PRICE.exec(price)?.[2]?.length ?? 0;
  if (decimals !== 0 && decimals !== 2) return "currency_unsupported";
  return parseMinor(price, decimals) === intentAmount ? decimals : "currency_mismatch";
}

// `intentAmount` is the payment's amount from the list (E1), `update` the payment read again with the client secret (E5).
export function chargeTotal(
  update: PaymentUpdate,
  quote: ChargeQuote,
  intentAmount: number,
): Result<ChargeTotal, ChargeTotalFailure> {
  const exponent = exponentOf(quote.totalPrice, intentAmount);
  if (typeof exponent === "string") return err(exponent);
  if (update.currency.toUpperCase() !== quote.currencyCode.toUpperCase()) {
    return err("currency_mismatch");
  }
  const { netAmount, amount, shippingCost = 0, orderTaxAmount = 0, surchargeAmount = 0 } = update;
  if (netAmount === undefined) return err("total_unknown");
  if (surchargeAmount > 0) return err("surcharge");
  if (amount + shippingCost + orderTaxAmount !== netAmount) return err("total_inconsistent");
  return ok({ minor: netAmount, amount, shipping: shippingCost, tax: orderTaxAmount, exponent });
}
