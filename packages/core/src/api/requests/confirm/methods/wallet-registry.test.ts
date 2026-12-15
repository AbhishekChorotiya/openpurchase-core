// Tests for the wallet rows: they name a real wire variant and never collide with the redirect methods.
import { describe, expect, it } from "vitest";

import type { PaymentsConfirmRequestWire } from "../../../wire/payments.js";
import { METHOD_ROWS } from "./registry.js";
import { findWalletRow, GOOGLE_PAY_ROW } from "./wallet-registry.js";

type WalletData = NonNullable<
  NonNullable<PaymentsConfirmRequestWire["payment_method_data"]>["wallet"]
>;
type WalletVariant = WalletData extends infer Variant
  ? Variant extends unknown
    ? keyof Variant
    : never
  : never;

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
