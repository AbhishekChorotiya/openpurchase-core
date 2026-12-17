// Tests for the wallet rows: they name a real wire variant and never collide with the redirect methods.
import { describe, expect, it } from "vitest";

import type { PaymentsConfirmRequestWire } from "../../../wire/payments.js";
import { METHOD_ROWS } from "./registry.js";
import { APPLE_PAY_ROW, findWalletRow, GOOGLE_PAY_ROW } from "./wallet-registry.js";

type WalletData = NonNullable<
  NonNullable<PaymentsConfirmRequestWire["payment_method_data"]>["wallet"]
>;
type WalletVariant = WalletData extends infer Variant
  ? Variant extends unknown
    ? keyof Variant
    : never
  : never;

describe("APPLE_PAY_ROW", () => {
  it("names a variant of the wire's wallet data", () => {
    const variant: WalletVariant = APPLE_PAY_ROW.variant;
    expect(variant).toBe("apple_pay");
  });

  it("is found by its category and type, as the config knows it", () => {
    expect(findWalletRow("wallet", "apple_pay")).toBe(APPLE_PAY_ROW);
    expect(APPLE_PAY_ROW.dimensions).toEqual({
      paymentMethod: "Wallet",
      paymentMethodType: "ApplePay",
    });
    expect(APPLE_PAY_ROW.wireExperience).toBe("invoke_sdk_client");
  });

  it("is not a redirect method", () => {
    expect(METHOD_ROWS.some((row) => row.type === APPLE_PAY_ROW.type)).toBe(false);
  });
});

describe("GOOGLE_PAY_ROW", () => {
  it("names a variant of the wire's wallet data", () => {
    const variant: WalletVariant = GOOGLE_PAY_ROW.variant;
    expect(variant).toBe("google_pay");
  });

  it("is found by its category and type, and by nothing else", () => {
    expect(findWalletRow("wallet", "google_pay")).toBe(GOOGLE_PAY_ROW);
    expect(findWalletRow("wallet", "paypal")).toBeUndefined();
    expect(findWalletRow("card", "google_pay")).toBeUndefined();
  });

  it("is not a redirect method, so the payment frame never lists it as a form-less tab", () => {
    expect(METHOD_ROWS.some((row) => row.type === GOOGLE_PAY_ROW.type)).toBe(false);
  });
});
