// Tests for what the PayPal page is told when the payment ends.
import { describe, expect, it } from "vitest";

import type { ConfirmResult } from "../../../public/payment-session.js";
import { toPaypalCompletion } from "./paypal-completion.js";

const PAYMENT = {
  id: "pay_1",
  status: "succeeded",
  amount: 100,
  currency: "USD",
  kind: "payment",
} as const;

describe("toPaypalCompletion", () => {
  it("is ok for a result without an error", () => {
    const result: ConfirmResult = { status: "succeeded", payment: PAYMENT };
    expect(toPaypalCompletion(result)).toEqual({ isOk: true });
  });

  it("is not ok when the result carries an error", () => {
    const result: ConfirmResult = {
      status: "requires_payment_method",
      payment: PAYMENT,
      error: { type: "api_error", code: "payment_failed", message: "x", isRetryable: false },
    };
    expect(toPaypalCompletion(result)).toEqual({ isOk: false });
  });
});
