import { describe, expect, it } from "vitest";

import type { PaymentsConfirmRequestWire } from "../../../wire/payments.js";
import { METHOD_ROWS, type MethodRow } from "./registry.js";

type Data = NonNullable<PaymentsConfirmRequestWire["payment_method_data"]>;
type VariantKeys<C extends MethodRow["category"]> =
  NonNullable<Data[C]> extends infer Variant
    ? Variant extends unknown
      ? keyof Variant
      : never
    : never;

// Every variant the wire types name, by category: a row whose `variant` is not here, or a wire variant no row uses, fails.
const WIRE_VARIANTS = {
  bank_redirect: ["ideal", "eps", "przelewy24"],
  pay_later: ["klarna_redirect", "afterpay_clearpay_redirect"],
  wallet: ["paypal_redirect", "ali_pay_redirect"],
  card_redirect: ["knet", "benefit"],
} as const satisfies { [C in MethodRow["category"]]: readonly VariantKeys<C>[] };

describe("METHOD_ROWS", () => {
  it("has the nine P0 methods, each once, keyed by category and type", () => {
    const keys = METHOD_ROWS.map(({ category, type }) => `${category}/${type}`);
    expect(keys).toEqual([
      "bank_redirect/ideal",
      "bank_redirect/eps",
      "bank_redirect/przelewy24",
      "pay_later/klarna",
      "pay_later/afterpay_clearpay",
      "wallet/paypal",
      "wallet/ali_pay",
      "card_redirect/knet",
      "card_redirect/benefit",
    ]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("names a variant of its own category's wire type, and every wire variant is used once", () => {
    for (const row of METHOD_ROWS) {
      const variants: readonly string[] = WIRE_VARIANTS[row.category];
      expect(variants).toContain(row.variant);
    }
    const used = METHOD_ROWS.map(({ category, variant }) => `${category}/${variant}`);
    const wire = Object.entries(WIRE_VARIANTS).flatMap(([category, variants]) =>
      variants.map((variant) => `${category}/${variant}`),
    );
    expect([...used].sort()).toEqual([...wire].sort());
  });

  it("has a skeleton that is its category and variant, empty", () => {
    for (const row of METHOD_ROWS) {
      expect(row.skeleton).toEqual({ [row.category]: { [row.variant]: {} } });
    }
  });

  it("runs only the redirect experience, sent for the methods the old SDK sent it for", () => {
    for (const row of METHOD_ROWS) {
      expect([row.experience, row.wireExperience]).toEqual(["redirect", "redirect_to_url"]);
    }
    expect(
      METHOD_ROWS.filter(({ sendExperience }) => sendExperience).map(({ type }) => type),
    ).toEqual(["klarna", "afterpay_clearpay", "paypal"]);
  });

  it("carries the config dimension values, and none for the type of ali_pay", () => {
    for (const { dimensions } of METHOD_ROWS) {
      expect(dimensions.paymentMethod).toMatch(/^[A-Z][A-Za-z]+$/);
      expect(dimensions.paymentMethodType ?? "AliPay").toMatch(/^[A-Z][A-Za-z0-9]+$/);
    }
    expect(METHOD_ROWS.find(({ type }) => type === "ali_pay")?.dimensions).toEqual({
      paymentMethod: "Wallet",
      paymentMethodType: undefined,
    });
  });
});
