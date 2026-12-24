// Tests for the charge total: the money rules of the wallet sheet.
import { describe, expect, it } from "vitest";

import type { PaymentUpdate } from "../../../api/readers/payment.js";
import { type ChargeTotal, chargeTotal, priceOf } from "./charge-total.js";
import { googleEntry, INTENT_AMOUNT, paymentUpdate } from "./wallet-entries.fixtures.js";

const transaction = (over: { currencyCode?: string; totalPrice?: string } = {}) => {
  const { totalPrice, currencyCode } = googleEntry().sheet;
  return { totalPrice, currencyCode, ...over };
};

const formatMajor = (minor: number, exponent: 0 | 2) =>
  priceOf({ minor, amount: minor, shipping: 0, tax: 0, exponent }, minor);

describe("formatMajor", () => {
  it.each([
    [6540, 2, "65.40"],
    [5, 2, "0.05"],
    [0, 2, "0.00"],
    [100, 2, "1.00"],
    [6540, 0, "6540"],
    [0, 0, "0"],
  ] as const)("writes %i with %i decimals as %s", (minor, exponent, expected) => {
    expect(formatMajor(minor, exponent)).toBe(expected);
  });
});

describe("the quoted price", () => {
  // The minor units charged, or why not, for a quote of `price` on an intent of `amount`.
  const outcome = (price: string, amount: number) => {
    const update = paymentUpdate({ amount, netAmount: amount });
    const total = chargeTotal(update, transaction({ totalPrice: price }), amount);
    return total.ok ? total.value.minor : total.error;
  };

  it("reads the string back only with exactly the decimals asked", () => {
    expect(outcome("65.40", 6540)).toBe(6540);
    expect(outcome("6540", 6540)).toBe(6540);
    expect(outcome("6540.00", 6540)).toBe("currency_mismatch");
    expect(outcome("65.4", 6540)).toBe("currency_unsupported");
    expect(outcome("-1.00", -100)).toBe("currency_mismatch");
    expect(outcome("99999999999999999.00", 1e19)).toBe("currency_mismatch");
  });
});

describe("chargeTotal", () => {
  it("is the intent amount when nothing is added", () => {
    expect(chargeTotal(paymentUpdate(), transaction(), INTENT_AMOUNT)).toEqual({
      ok: true,
      value: { minor: 6540, amount: 6540, shipping: 0, tax: 0, exponent: 2 },
    });
  });

  it("adds shipping and order tax", () => {
    const update = paymentUpdate({ shippingCost: 500, orderTaxAmount: 120, netAmount: 7160 });
    expect(chargeTotal(update, transaction(), INTENT_AMOUNT)).toMatchObject({
      ok: true,
      value: { minor: 7160, shipping: 500, tax: 120 },
    });
  });

  it("derives zero decimals from E3's own string", () => {
    const update = paymentUpdate({ amount: 6540, netAmount: 6540, currency: "JPY" });
    const jpy = transaction({ currencyCode: "JPY", totalPrice: "6540" });
    expect(chargeTotal(update, jpy, 6540)).toMatchObject({ ok: true, value: { exponent: 0 } });
  });

  it("is unavailable for a three-decimal currency, which Google cannot show", () => {
    const update = paymentUpdate({ amount: 6540, netAmount: 6540, currency: "KWD" });
    const kwd = transaction({ currencyCode: "KWD", totalPrice: "6.540" });
    expect(chargeTotal(update, kwd, 6540)).toEqual({ ok: false, error: "currency_unsupported" });
  });

  it("fails closed when E3's string does not read back as the intent amount", () => {
    // "6540.00" for a zero-decimal currency would be 100 times wrong.
    const jpy = transaction({ currencyCode: "JPY", totalPrice: "6540.00" });
    expect(chargeTotal(paymentUpdate({ currency: "JPY" }), jpy, 6540)).toEqual({
      ok: false,
      error: "currency_mismatch",
    });
    expect(chargeTotal(paymentUpdate(), transaction(), 1000)).toEqual({
      ok: false,
      error: "currency_mismatch",
    });
    expect(chargeTotal(paymentUpdate({ currency: "EUR" }), transaction(), INTENT_AMOUNT)).toEqual({
      ok: false,
      error: "currency_mismatch",
    });
  });

  it("is unavailable when the total is unknown", () => {
    const update: PaymentUpdate = {
      status: "requires_confirmation",
      amount: 6540,
      currency: "USD",
    };
    expect(chargeTotal(update, transaction(), INTENT_AMOUNT)).toEqual({
      ok: false,
      error: "total_unknown",
    });
  });

  it.each([
    {
      name: "a surcharge applies",
      over: { surchargeAmount: 100, netAmount: 6640 },
      reason: "surcharge",
    },
    {
      name: "the parts do not add up",
      over: { shippingCost: 500, netAmount: 6540 },
      reason: "total_inconsistent",
    },
  ] as const)("is unavailable when $name", ({ over, reason }) => {
    const update = paymentUpdate(over);
    expect(chargeTotal(update, transaction(), INTENT_AMOUNT)).toEqual({ ok: false, error: reason });
  });

  it("accepts a surcharge of zero", () => {
    expect(
      chargeTotal(paymentUpdate({ surchargeAmount: 0 }), transaction(), INTENT_AMOUNT).ok,
    ).toBe(true);
  });
});

describe("chargeTotal without a quoted price", () => {
  it("compares the amounts and the currency only, and has no exponent", () => {
    const update = paymentUpdate({ shippingCost: 500, netAmount: 7040 });
    expect(chargeTotal(update, { currencyCode: "usd" }, INTENT_AMOUNT)).toEqual({
      ok: true,
      value: { minor: 7040, amount: 6540, shipping: 500, tax: 0 },
    });
    expect(chargeTotal(paymentUpdate(), {}, INTENT_AMOUNT).ok).toBe(true);
  });

  it("still refuses another currency, a surcharge, a missing total and parts that do not add up", () => {
    const quote = { currencyCode: "USD" };
    const refusal = (over: Partial<PaymentUpdate>) => {
      const total = chargeTotal(paymentUpdate(over), quote, INTENT_AMOUNT);
      return total.ok ? undefined : total.error;
    };
    expect(refusal({ currency: "EUR" })).toBe("currency_mismatch");
    expect(refusal({ surchargeAmount: 100, netAmount: 6640 })).toBe("surcharge");
    expect(refusal({ shippingCost: 500 })).toBe("total_inconsistent");
    const noTotal: PaymentUpdate = {
      status: "requires_confirmation",
      amount: 6540,
      currency: "USD",
    };
    expect(chargeTotal(noTotal, quote, INTENT_AMOUNT)).toEqual({
      ok: false,
      error: "total_unknown",
    });
  });

  it("refuses tax only for a wallet whose order cannot carry it", () => {
    const taxed = paymentUpdate({ orderTaxAmount: 120, netAmount: 6660 });
    expect(chargeTotal(taxed, { refusesTax: true }, INTENT_AMOUNT)).toEqual({
      ok: false,
      error: "tax_unsupported",
    });
    expect(chargeTotal(taxed, {}, INTENT_AMOUNT)).toMatchObject({ ok: true, value: { tax: 120 } });
    expect(chargeTotal(paymentUpdate(), { refusesTax: true }, INTENT_AMOUNT).ok).toBe(true);
  });
});

describe("priceOf", () => {
  it("writes a price with the charge's exponent, and refuses to guess one", () => {
    const unpriced: ChargeTotal = { minor: 6540, amount: 6540, shipping: 0, tax: 0 };
    expect(priceOf({ ...unpriced, exponent: 2 }, 6540)).toBe("65.40");
    expect(() => priceOf(unpriced, 6540)).toThrow("quoted price");
  });
});
